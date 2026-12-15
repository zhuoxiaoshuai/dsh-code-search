import type { Context } from '@deepseek-ai/cordis'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import z from '@deepseek-ai/schemastery'
import { SearchNode, searchTimeoutMs, syncTimeoutMs, toolTimeoutMs } from './core.ts'
import { ExecutionBudget, withBudget, budgetedTimeout } from './budget.ts'
import { clearNodeAddress, loadNodeAddress, saveNodeAddress } from './node-address.ts'
import { dispatchAlias } from './alias.ts'
import { LocalGitCache } from './local-git.ts'
import { CatalogCache } from './catalog-cache.ts'
import { Resolver } from './resolver.ts'
import { CodeTool, CODE_DESCRIPTION, CODE_PARAMETERS } from './code-tool.ts'
import { report } from './diagnostics.ts'
import { errorPayloadOf } from './error-payload.ts'
import { Metrics } from './metrics.ts'
import { optionalTaskId } from './task-id.ts'
import { canonicalizeNodeUrl } from './gateway-url.ts'
import { codeCallView, codeMeta, codeResultView } from './presentation.ts'
import { effectWorksetDeclaration } from 'dsh-plugin-kit/host'

declare const __PLUGIN_VERSION__: string
const PLUGIN_VERSION = typeof __PLUGIN_VERSION__ === 'string' && __PLUGIN_VERSION__ ? __PLUGIN_VERSION__ : 'dev'

export const name = 'code-search'
// `approval`：更换搜索节点等于决定「代码发往哪个服务器」，必须走宿主人工审批。
export const inject = ['tools', 'approval']
export const Config = z.object({nodeUrl: z.string().default(''), tlsVerify: z.boolean().default(false), asyncIndexing: z.boolean().default(true)})

/** 节点地址来源：回答「现在连的是谁配的」，排查时比地址本身更有用。 */
type NodeSource = 'saved' | 'config' | 'none'

/** 会话工作目录只用于本地 git 加速；拿不到就不走本地分支。 */
function cwdOf(execution: ToolRunContext): string | undefined {
  return execution.agent?.session.header.cwd
}

/** 会话编号用于复用已确认目标和暂存的搜索词。 */
function sessionKeyOf(execution: ToolRunContext): string | undefined {
  return execution.agent?.session.id
}

interface ApprovalLike {
  request(req: { agent?: unknown; toolName: string; reason: string; signal?: AbortSignal }): Promise<string>
}

/**
 * 换节点必须人工批准；没有审批方时失败关闭（宁可换不了地址，也不能静默把源码发走）。
 * 地址不变才算「未发生」，所以调用方在拒绝时保持原值。
 */
async function approveNodeChange(
  ctx: Context,
  execution: ToolRunContext,
  target: string,
  previous: string,
  tls: string,
): Promise<string> {
  const approval = (ctx as { approval?: ApprovalLike }).approval
  if (execution.signal?.aborted) return 'cancelled'
  if (!approval) return 'unavailable'
  return approval.request({
    agent: execution.agent,
    toolName: 'code_server',
    reason: [
      'AI 请求更换代码搜索节点。',
      `当前：${previous || '（尚未配置）'}`,
      `改为：${target}`,
      '此后检索的仓库与读出的源码内容都会发往新地址。',
      `传输校验：${tls === 'verify' ? '校验证书' : '不校验证书'}；明文 http 地址的源码在网络上不加密。`,
    ].join('\n'),
    signal: execution.signal,
  })
}

export function apply(ctx: Context, config: {nodeUrl?: string; tlsVerify?: boolean; asyncIndexing?: boolean}): void {
  const log = (line: string) => {
    const level = JSON.parse(line).level
    const method = level === 'ERROR' ? 'error' : level === 'WARN' ? 'warn' : 'info'
    ctx.logger[method](line)
  }
  const configured = config.nodeUrl || ''
  const tlsVerify = config.tlsVerify === true
  const saved = loadNodeAddress()
  let source: NodeSource = saved?.nodeUrl ? 'saved' : configured ? 'config' : 'none'
  const url = saved?.nodeUrl || configured || ''
  let node: SearchNode
  try {
    node = new SearchNode(url, tlsVerify)
    node.setLogger(log)
  } catch (e) {
    // 地址配置有问题时降级为未配置节点，由工具返回可读错误，不能阻断宿主启动。
    report(log, e, 'initialize', 'config')
    node = new SearchNode('', tlsVerify)
    node.setLogger(log)
    source = 'none'
  }
  // 不卡 node 基线：低版本只提示，不阻断注册；真正不支持时按原始错误上报。
  const nodeMajor = Number(process.versions.node.split('.')[0])
  if (nodeMajor < 22) {
    log(JSON.stringify({
      time: new Date().toISOString(),
      level: 'WARN',
      component: 'dsh-code-search',
      event: 'low-node-runtime',
      version: process.versions.node,
      why: '实测基线为 Node 22.23.2；更低版本不保证可用，出错时按原始堆栈上报，不做二次包装。',
    }))
  }
  if (node.endpoint() && !tlsVerify) {
    // 默认不校验证书是为兼容自签名节点；把风险显式写进日志，避免「隐式不安全」。
    log(JSON.stringify({
      time: new Date().toISOString(),
      level: 'WARN',
      component: 'dsh-code-search',
      event: 'insecure-transport',
      nodeUrl: node.endpoint(),
      why: '节点证书未校验；需要校验时在配置里设置 tlsVerify: true。',
    }))
  }
  // 生产装配才给 /repos、/branches 挂短缓存：同一对话里重复定位不再重打节点。
  const catalog = new CatalogCache()
  const resolver = new Resolver(
    (path, input, signal) => node.call(path, input, budgetedTimeout(searchTimeoutMs), undefined, signal),
    undefined,
    catalog,
  )
  // 一个插件实例一份缓存：同一会话目录的分支信息在 TTL 内复用，避免每次 code 调用重付 git 进程。
  const localGitCache = new LocalGitCache()
  const metrics = new Metrics()
  const codeTool = new CodeTool(
    resolver,
    (path, input, timeoutMs, signal) => node.call(path, input, budgetedTimeout(timeoutMs ?? searchTimeoutMs), undefined, signal),
    () => node.endpoint(),
    metrics,
    {
      asyncIndexing: config.asyncIndexing !== false,
      // 后台同步不被 await，不能用执行预算截断它自己的 90 秒。
      backgroundCall: (path, input, timeoutMs, signal) => node.call(path, input, timeoutMs ?? syncTimeoutMs, undefined, signal),
      // 外露失败在这里记一次带 causes 的日志；节点层只抛不报。
      onFailure: (e, operation) => { report(log, e, operation, 'code') },
    },
  )
  const safeError = (e: unknown, operation = 'request', gateway = false) => {
    // 报告只在这里做一次：metrics 与回包共用同一个 Diagnostic（同一 requestId），
    // 不再像 0.7.3 那样先 report 取 reason、再由 safeError 内部 report 一遍。
    const d = report(log, e, operation)
    const nodeUrl = node.endpoint()
    return {d, payload: errorPayloadOf(d, {nodeUrl, gateway})}
  }
  ctx.tools.register(defineTool({
    name: 'code',
    description: CODE_DESCRIPTION,
    parameters: CODE_PARAMETERS,
    // 协作式预算：宿主可按需中止，超时不计入失败预算；比内层节点预算多 10 秒收尾。
    timeoutMs: toolTimeoutMs,
    output: {schema: {type: 'string'}, render: (_a: unknown, v: string) => [{type: 'text', text: v}], presentationMeta: codeMeta},
    presentCall: codeCallView,
    presentResult: codeResultView,
    isConcurrencySafe: () => true,
    async execute(args, execution: ToolRunContext) {
      let taskId: string | undefined
      try { taskId = optionalTaskId(args.taskId) }
      catch {
        metrics.record('invalid')
        return JSON.stringify({
          status: 'invalid',
          field: 'taskId',
          next: 'taskId 只传上一次 code 返回的编号；不传会自动生成。',
        })
      }
      try {
        const cwd = cwdOf(execution)
        // 一次调用内可能串行发起多次节点请求（keyword + 全量兜底），预算必须按调用共享。
        return await withBudget(new ExecutionBudget(), () => codeTool.execute(args, {
          sessionKey: sessionKeyOf(execution) || 'default',
          signal: execution.signal,
          ...(taskId ? {taskId} : {}),
          ...(cwd ? {localGit: (signal?: AbortSignal) => localGitCache.read(cwd, signal)} : {}),
        }))
      } catch (e) {
        // codeTool 内部已计数；这里只兜住它之外抛出的异常（例如取消信号透传）。
        const failure = safeError(e, 'code', true)
        metrics.record(failure.payload.status, failure.d.reason)
        return JSON.stringify(failure.payload)
      }
    },
  }))
  ctx.tools.register(defineTool({
    name: 'code_server',
    description: '当前代码搜索节点地址。用户问连的是哪个地址或端口时调用，不要猜。不传参数只返回当前 nodeUrl；只有用户明确给出地址时才传入，之后定位、检索和打开都走新地址，重启后保留。更换地址需要用户批准。传 reset:true 清除已保存地址。传 stats:true 查看本进程调用计数。节点自签名证书默认不校验，配置 tlsVerify:true 才校验。',
    parameters: {nodeUrl: {type: 'string'}, reset: {type: 'boolean'}, stats: {type: 'boolean'}},
    // 协作式预算：只做本地读写与审批，不需要长预算。
    timeoutMs: 10_000,
    output: {schema: {type: 'string'}, render: (_a: unknown, v: string) => [{type: 'text', text: v}], presentationMeta: codeMeta},
    presentCall: codeCallView,
    presentResult: codeResultView,
    // 按参数判定：不传 nodeUrl / reset 只是回显当前地址（纯读）；改地址或清除才可能变更（走审批并落盘），不得并入并行组。
    isConcurrencySafe: (args: unknown) => {
      const value = args as {nodeUrl?: unknown; reset?: unknown} | undefined
      const target = typeof value?.nodeUrl === 'string' ? value.nodeUrl.trim() : ''
      return target === '' && value?.reset !== true
    },
    async execute(args: Record<string, unknown>, execution: ToolRunContext) {
      try {
        const nextUrl = typeof args.nodeUrl === 'string' ? args.nodeUrl.trim() : ''
        const wantsReset = args.reset === true
        const report_ = () => JSON.stringify({
          nodeUrl: node.endpoint(),
          source: node.endpoint() ? source : 'none',
          tlsVerify: node.tlsMode(),
          ...(args.stats === true ? {stats: {...metrics.snapshot(), catalog: catalog.stats()}} : {}),
          pluginVersion: PLUGIN_VERSION,
        })
        // 先取快照再计数，否则 stats 里会带上「查看统计」这一次调用。
        const ok = () => {
          const out = report_()
          metrics.record('ok')
          return out
        }
        if (!nextUrl && !wantsReset) return ok()
        // 先规范化（非法地址当场拒绝，不打扰用户），再审批，最后才落盘。
        const canonical = nextUrl ? canonicalizeNodeUrl(nextUrl) : ''
        const previous = node.endpoint()
        if (!wantsReset && canonical === previous) return ok()
        if (wantsReset && !previous) return ok()
        const verdict = await approveNodeChange(ctx, execution, wantsReset ? '（清除已保存地址）' : canonical, previous, node.tlsMode())
        if (verdict !== 'allowed-once') {
          metrics.record('denied')
          return JSON.stringify({
            status: 'denied',
            nodeUrl: previous,
            source: previous ? source : 'none',
            reason: verdict === 'unavailable'
              ? '宿主没有可用的审批方，地址未更改。'
              : verdict === 'cancelled' ? '审批已取消，地址未更改。' : '用户未批准更换节点，地址未更改。',
            next: '地址保持原值。需要更换时请用户手动确认后再调用。',
            pluginVersion: PLUGIN_VERSION,
          })
        }
        if (wantsReset) {
          clearNodeAddress()
          if (configured) {
            node.setUrl(configured)
            source = 'config'
          } else {
            node.clear()
            source = 'none'
          }
          // 地址变了，旧节点签发的缓存、ticket、待确认卡片与 ref 全部作废，要求重新定位。
          codeTool.resetNodeState()
          return ok()
        }
        saveNodeAddress({nodeUrl: canonical})
        node.setUrl(canonical)
        source = 'saved'
        codeTool.resetNodeState()
        return ok()
      } catch (e) {
        const failure = safeError(e, 'code_server')
        metrics.record('error', failure.d.reason)
        return JSON.stringify(failure.payload)
      }
    },
  }))
  ctx.tools.register(defineTool({
    name: 'code_alias',
    description: '【辅助】口语别名：不传参数列出全部；只传 name 查询，未命中返回 found:false，此时改用 code 传 repo 定位。只在用户要求记住口语时记录，传 name 和 code 返回的 repo.repoId、repo.gitUrl，分支别名再传 branch（短名会补 refs/heads/）。同名指向其他目标时返回 conflict 且不覆盖，确认后加 replace:true；删除传 name 和 remove:true。文件里有无法识别的条目时照常列出可用别名并回 skipped，此时写操作会被拒绝，先修好文件再改。',
    parameters: {name:{type:'string'}, repoId:{type:'string'}, gitUrl:{type:'string'}, branch:{type:'string'}, replace:{type:'boolean'}, remove:{type:'boolean'}},
    timeoutMs: 10_000,
    output: {schema:{type:'string'}, render:(_a: unknown, v: string) => [{type:'text', text:v}], presentationMeta: codeMeta},
    presentCall: codeCallView,
    presentResult: codeResultView,
    async execute(args: Record<string, unknown>) {
      try {
        const out = JSON.stringify(dispatchAlias(args ?? {}))
        metrics.record('ok')
        return out
      } catch (e) {
        const failure = safeError(e, 'code_alias')
        metrics.record('error', failure.d.reason)
        return JSON.stringify(failure.payload)
      }
    },
  }))
  effectWorksetDeclaration(ctx, {
    plugin: 'dsh-code-search',
    group: '代码与执行',
    label: '代码检索',
    category: '代码检索',
    order: 40,
    tools: ['code'],
    fields: [
      {
        key: 'repo',
        label: '默认仓库',
        type: 'text',
        description: '可填仓库名或 code_alias 里记住的别名。',
        maxLength: 200,
        arg: 'repo',
        tools: ['code'],
        order: 1,
      },
      {
        key: 'branch',
        label: '默认分支',
        type: 'text',
        description: '只填分支名；留空由插件按仓库解析。',
        maxLength: 200,
        arg: 'branch',
        tools: ['code'],
        order: 2,
      },
      {
        key: 'query',
        label: '默认检索式',
        type: 'text',
        description: '支持 sym:/file:/正则；留空用自然语言。',
        maxLength: 500,
        arg: 'query',
        tools: ['code'],
        order: 3,
      },
      {
        key: 'pageSize',
        label: '候选数量',
        type: 'number',
        description: '仓库候选默认 10，分支候选默认 5。',
        min: 1,
        max: 50,
        arg: 'pageSize',
        tools: ['code'],
        order: 4,
      },
    ],
  }, 'code-search: workset entry')
}

import type { Context } from '@deepseek-ai/cordis'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import z from '@deepseek-ai/schemastery'
import { SearchNode, searchTimeoutMs, syncTimeoutMs, toolTimeoutMs } from './core.ts'
import { ExecutionBudget, withBudget, budgetedTimeout } from './budget.ts'
import { clearNodeAddress, loadNodeAddress, saveNodeAddress } from './node-address.ts'
import { dispatchAlias } from './alias.ts'
import { CatalogCache } from './catalog-cache.ts'
import { Resolver } from './resolver.ts'
import { CodeTool, CODE_DESCRIPTION, CODE_PARAMETERS } from './code-tool.ts'
import { report } from './diagnostics.ts'
import { readRepoList } from './protocol.ts'
import { errorPayloadOf } from './error-payload.ts'
import { Metrics } from './metrics.ts'
import { optionalTaskId } from './task-id.ts'
import { canonicalizeNodeUrl } from './gateway-url.ts'
import { codeCallView, codeMeta, codeResultView } from './presentation.ts'
import { effectWorksetDeclaration, type WorksetFieldLike } from 'dsh-plugin-kit/host'
import { ProjectTree } from './workset-field.ts'
import { registerToolBridge } from './tool-bridge.ts'
import { installPluginChat } from './chat-kit/host/index.ts'
import { CODE_HELP_DESCRIPTION, CODE_HELP_PARAMETERS, dispatchCodeHelp } from './help.ts'

declare const __PLUGIN_VERSION__: string
const PLUGIN_VERSION = typeof __PLUGIN_VERSION__ === 'string' && __PLUGIN_VERSION__ ? __PLUGIN_VERSION__ : 'dev'

export const name = 'code-search'
// `approval`：更换搜索节点等于决定「代码发往哪个服务器」，必须走宿主人工审批。
// `webServer`：插件内嵌聊天的会话与助手记忆路由直接挂到宿主 HTTP 服务。
export const inject = ['tools', 'approval', 'webServer']
/** 插件助手的工具白名单：仅代码检索插件自己的工具（含只读帮助工具）。 */
export const CODE_SEARCH_AI_TOOL_NAMES = ['code', 'code_server', 'code_alias', 'code_help'] as const
export const Config = z.object({nodeUrl: z.string().default(''), tlsVerify: z.boolean().default(false), asyncIndexing: z.boolean().default(true)})

/** 节点地址来源：回答「现在连的是谁配的」，排查时比地址本身更有用。 */
type NodeSource = 'saved' | 'config' | 'none'

/**
 * 地址校验必须真的打一次节点。/repos 是只读、所有节点都有的列表接口，
 * 失败原因也最好解释；keyword 让新节点只回少量结果，老节点忽略它也仍能证明连通。
 */
const PROBE_PATH = '/repos'
const PROBE_KEYWORD = 'dsh-code-search'
const PROBE_TIMEOUT_MS = 5_000

/** 会话编号用于复用已确认目标和暂存的搜索词。 */
function sessionKeyOf(execution: ToolRunContext): string | undefined {
  return execution.agent?.session.id
}

interface ApprovalLike {
  request(req: { agent: unknown; toolName: string; reason: string; signal?: AbortSignal }): Promise<string>
}

/** 审批结论只有「允许一次」能落盘；outside-turn 表示这次调用根本没有回合可挂审批。 */
type NodeVerdict = 'allowed-once' | 'denied' | 'cancelled' | 'unavailable' | 'outside-turn'

/**
 * 换节点必须人工批准；没有审批方时失败关闭（宁可换不了地址，也不能静默把源码发走）。
 * 地址不变才算「未发生」，所以调用方在拒绝时保持原值。
 *
 * 宿主审批要求「处于未结束的对话回合内」，且没有 agent 的调用无处路由（dsh-tools 的
 * serviceAsk 对无 agent 直接判 APPROVAL_UNAVAILABLE）。页面桥正是这种调用：它必须由
 * 页面自己二次确认，绝不能把 approval.request 的异常冒到 execute 里变成 UNKNOWN。
 */
async function approveNodeChange(
  ctx: Context,
  execution: ToolRunContext,
  target: string,
  previous: string,
  tls: string,
  log: (line: string) => void,
): Promise<NodeVerdict> {
  const approval = (ctx as { approval?: ApprovalLike }).approval
  if (execution.signal?.aborted) return 'cancelled'
  if (!approval) return 'unavailable'
  if (!execution.agent) return 'outside-turn'
  try {
    const outcome = await approval.request({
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
    return outcome === 'allowed-once' || outcome === 'denied' || outcome === 'cancelled' ? outcome : 'unavailable'
  } catch (e) {
    // 0.3 起回合外调用会直接抛；失败关闭，并把原因留在日志里（否则只能看到一个 requestId）。
    const message = e instanceof Error ? `${e.name}: ${e.message}` : String(e)
    const outsideTurn = /open turn/i.test(message)
    log(JSON.stringify({
      time: new Date().toISOString(),
      level: 'WARN',
      component: 'dsh-code-search',
      event: 'node-approval-failed',
      reason: outsideTurn ? 'OUTSIDE_TURN' : 'UNAVAILABLE',
      why: message,
    }))
    return outsideTurn ? 'outside-turn' : 'unavailable'
  }
}

/** 明文告警只针对远端：本机节点（127.0.0.1 / localhost / ::1）不刷日志。 */
function isPlaintextRemote(endpoint: string): boolean {
  let url: URL
  try { url = new URL(endpoint) } catch { return false }
  if (url.protocol !== 'http:') return false
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host === '::1' || host === '0.0.0.0') return false
  return !host.startsWith('127.')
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
  if (source === 'config' && node.endpoint()) {
    // 配置里的地址在启动时就直接生效，没有经过 code_server 那条人工审批。
    log(JSON.stringify({
      time: new Date().toISOString(),
      level: 'WARN',
      component: 'dsh-code-search',
      event: 'node-configured',
      nodeUrl: node.endpoint(),
      why: '地址来自配置（patch/Config），启动即生效且未经人工审批；此后检索的仓库名与读出的源码都会发往该地址。',
    }))
  }
  if (node.endpoint() && isPlaintextRemote(node.endpoint())) {
    log(JSON.stringify({
      time: new Date().toISOString(),
      level: 'WARN',
      component: 'dsh-code-search',
      event: 'plaintext-transport',
      nodeUrl: node.endpoint(),
      why: '非环回地址使用明文 http：仓库名与源码在网络上不加密，建议改用 https 或仅用于本机节点。',
    }))
  }
  // 生产装配才给 /repos、/branches 挂短缓存：同一对话里重复定位不再重打节点。
  const catalog = new CatalogCache()
  const resolver = new Resolver(
    (path, input, signal) => node.call(path, input, budgetedTimeout(searchTimeoutMs), undefined, signal),
    undefined,
    catalog,
  )
  const metrics = new Metrics()
  const codeTool = new CodeTool(
    resolver,
    (path, input, timeoutMs, signal) => node.call(path, input, budgetedTimeout(timeoutMs ?? searchTimeoutMs), undefined, signal),
    () => node.endpoint(),
    metrics,
    {
      asyncIndexing: config.asyncIndexing !== false,
      // 后台同步不被 await，不能用执行预算截断它自己的 180 秒。
      backgroundCall: (path, input, timeoutMs, signal) => node.call(path, input, timeoutMs ?? syncTimeoutMs, undefined, signal),
      // 外露失败在这里记一次带 causes 的日志；节点层只抛不报。
      onFailure: (e, operation) => { report(log, e, operation, 'code') },
    },
  )
  // 工作集字段的取数：独立预算（8 秒），不占 code 的执行预算，也不复用 catalog 缓存，
  // 这样用户点「刷新」看到的一定是节点当前的分支与下载状态。
  const projectTree = new ProjectTree((path, input, timeoutMs) => node.call(path, input, timeoutMs))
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
        // 一次调用内可能串行发起多次节点请求（keyword + 全量兜底），预算必须按调用共享。
        return await withBudget(new ExecutionBudget(), () => codeTool.execute(args, {
          sessionKey: sessionKeyOf(execution) || 'default',
          signal: execution.signal,
          ...(taskId ? {taskId} : {}),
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
    description: '当前代码搜索节点地址，并真的向节点发一次 /repos 校验连通性（回包 reachable / probe.ms 是这次校验的结论，不是配置回显）。用户问连的是哪个地址、节点通不通时调用，不要猜。只有用户明确给出地址时才传入 nodeUrl，之后定位、检索和打开都走新地址，重启后保留。更换地址需要用户批准；页面桥调用要带 confirmed:true（页面里点过「确认修改」）才会写入。传 reset:true 清除已保存地址。传 stats:true 查看本进程调用计数。节点自签名证书默认不校验，配置 tlsVerify:true 才校验。',
    parameters: {nodeUrl: {type: 'string'}, reset: {type: 'boolean'}, stats: {type: 'boolean'}, confirmed: {type: 'boolean'}},
    // 协作式预算：本地读写 + 一次 5 秒的连通校验；审批本身可能等用户，留足余量。
    timeoutMs: 15_000,
    output: {schema: {type: 'string'}, render: (_a: unknown, v: string) => [{type: 'text', text: v}], presentationMeta: codeMeta},
    presentCall: codeCallView,
    presentResult: codeResultView,
    // 按参数判定：不传 nodeUrl / reset 只发一次只读 /repos 校验连通（不改任何状态）；改地址或清除才可能变更（走审批并落盘），不得并入并行组。
    isConcurrencySafe: (args: unknown) => {
      const value = args as {nodeUrl?: unknown; reset?: unknown} | undefined
      const target = typeof value?.nodeUrl === 'string' ? value.nodeUrl.trim() : ''
      return target === '' && value?.reset !== true
    },
    async execute(args: Record<string, unknown>, execution: ToolRunContext) {
      try {
        const nextUrl = typeof args.nodeUrl === 'string' ? args.nodeUrl.trim() : ''
        const wantsReset = args.reset === true
        /**
         * 只回显配置会把「配了个死地址」当成成功（页面显示成功、ms=1、其实一个包都没发）。
         * 所以每次读都真的把地址发给节点一次：reachable 才是结论，probe.ms 是这次往返耗时。
         */
        const probe = async () => {
          if (!node.endpoint()) {
            return {
              reachable: false,
              why: '还没有配置节点地址。',
              next: '在页面里填写节点地址后点「保存地址」，或让 AI 调用 code_server 传入 nodeUrl。',
            }
          }
          const started = Date.now()
          try {
            const data = await node.call(PROBE_PATH, {keyword: PROBE_KEYWORD}, PROBE_TIMEOUT_MS, undefined, execution.signal)
            const repos = readRepoList(data)
            return {reachable: true, probe: {path: PROBE_PATH, ms: Date.now() - started, repos: repos ? repos.length : 0}}
          } catch (e) {
            const failure = safeError(e, 'code_server')
            // 校验失败不占顶层 status：那是「这次调用」的结论（denied / error），
            // 写入成功但节点连不上必须分开说，否则又会被读成「地址没改成」。
            return {
              reachable: false,
              why: failure.payload.why,
              next: failure.payload.next,
              requestId: failure.payload.requestId,
              probe: {path: PROBE_PATH, ms: Date.now() - started, status: failure.payload.status},
            }
          }
        }
        // 先取快照再计数，否则 stats 里会带上「查看统计」这一次调用。
        const ok = async (extra: Record<string, unknown> = {}) => {
          const outcome = await probe()
          const out = JSON.stringify({
            nodeUrl: node.endpoint(),
            source: node.endpoint() ? source : 'none',
            tlsVerify: node.tlsMode(),
            ...outcome,
            ...extra,
            ...(args.stats === true ? {stats: {...metrics.snapshot(), catalog: catalog.stats()}} : {}),
            pluginVersion: PLUGIN_VERSION,
          })
          // 校验失败要进计数：把「地址配着但连不上」记成 ok，等于在统计里再掩盖一次。
          const probeStatus = (outcome as {probe?: {status?: unknown}}).probe?.status
          metrics.record(typeof probeStatus === 'string' ? probeStatus : 'ok')
          return out
        }
        if (!nextUrl && !wantsReset) return await ok()
        // 先规范化（非法地址当场拒绝，不打扰用户），再审批，最后才落盘。
        const canonical = nextUrl ? canonicalizeNodeUrl(nextUrl) : ''
        const previous = node.endpoint()
        if (!wantsReset && canonical === previous) return await ok()
        if (wantsReset && !previous) return await ok()
        // 页面桥的调用没有 agent（宿主审批无处路由，approval.request 会直接抛）：
        // 改地址由页面自己二次确认后带 confirmed:true 落盘，模型调用仍然必须过审批。
        const pageCall = execution.agent === undefined
        if (pageCall && args.confirmed !== true) {
          metrics.record('denied')
          return JSON.stringify({
            status: 'denied',
            nodeUrl: previous,
            source: previous ? source : 'none',
            reason: '这次改地址没有经过页面确认，地址未更改。',
            next: '在页面里输入地址后点「保存地址」，再点「确认修改」；对话里请让 AI 调用 code_server。',
            pluginVersion: PLUGIN_VERSION,
          })
        }
        if (pageCall) {
          log(JSON.stringify({
            time: new Date().toISOString(),
            level: 'WARN',
            component: 'dsh-code-search',
            event: 'node-changed-in-page',
            nodeUrl: wantsReset ? '' : canonical,
            tlsVerify: node.tlsMode(),
            why: '用户在页面里二次确认后修改了节点地址；此后检索的仓库与读出的源码都会发往该地址。',
          }))
        } else {
          const verdict = await approveNodeChange(ctx, execution, wantsReset ? '（清除已保存地址）' : canonical, previous, node.tlsMode(), log)
          if (verdict !== 'allowed-once') {
            metrics.record('denied')
            return JSON.stringify({
              status: 'denied',
              nodeUrl: previous,
              source: previous ? source : 'none',
              reason: verdict === 'outside-turn'
                ? '这次调用不在对话回合内，宿主无法弹出审批，地址未更改。'
                : verdict === 'unavailable'
                  ? '宿主没有可用的审批方，地址未更改。'
                  : verdict === 'cancelled' ? '审批已取消，地址未更改。' : '用户未批准更换节点，地址未更改。',
              next: verdict === 'outside-turn'
                ? '地址保持原值。页面里请点「确认修改」由页面确认后写入；对话里请让 AI 重新发起修改。'
                : '地址保持原值。需要更换时请用户手动确认后再调用。',
              pluginVersion: PLUGIN_VERSION,
            })
          }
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
          return await ok({saved: true})
        }
        saveNodeAddress({nodeUrl: canonical})
        node.setUrl(canonical)
        source = 'saved'
        return await ok({saved: true})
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
  // 只读帮助工具：回答「插件是什么、怎么操作、遇到问题怎么排查」，不访问节点、不发请求。
  // 内容与 docs/操作手册.md 同步维护；不做模型侧系统提示词注入，能力说明只由这里给出。
  ctx.tools.register(defineTool({
    name: 'code_help',
    description: CODE_HELP_DESCRIPTION,
    parameters: CODE_HELP_PARAMETERS,
    timeoutMs: 10_000,
    output: {schema: {type: 'string'}, render: (_a: unknown, v: string) => [{type: 'text', text: v}]},
    isConcurrencySafe: () => true,
    async execute(args: Record<string, unknown>) {
      return JSON.stringify(dispatchCodeHelp(args ?? {}, [...CODE_SEARCH_AI_TOOL_NAMES, 'code_search_memory']))
    },
  }))
  // 插件内嵌聊天框：公共装配层按插件标识与工具白名单自动注册 preset、会话路由和助手记忆。
  installPluginChat(ctx, {
    id: 'code-search',
    title: '代码检索助手',
    description: '查看代码搜索节点与仓库候选、确认分支、检索并打开源码，面向代码检索工作的助手。',
    personaPrefix: '你是代码检索插件内置的代码检索助手。',
    labels: { assistant: '代码检索助手', tool: '代码检索工具' },
    allowedTools: CODE_SEARCH_AI_TOOL_NAMES,
    memory: {},
  })
  // 页面桥依赖 connection / webServer 子服务；headless / CLI 无这些服务时不挂桥。
  const injectable = ctx as Context & {
    inject?(services: string[], callback: (ctx: Context) => void): void
  }
  if (typeof injectable.inject === 'function') {
    injectable.inject(['connection', 'webServer'], scoped => {
      registerToolBridge(scoped)
    })
  }
  // 字段声明里的 options 是函数：工作集打开字段时走 /plugins/workset/field-options 实时取数。
  // kit 0.3.2 的 WorksetFieldLike 还没有 tree / 动态 options 类型，这里按工作集当前契约
  // （dsh-workset 0.1.67）做结构兼容；运行时声明原样透传。
  const fields = [
    {
      key: 'projects',
      label: '项目与分支',
      type: 'tree-multi-select',
      description: '第一层是节点上的项目，第二层是分支；「已下载」表示该分支已在检索节点本地镜像里，「未下载」表示节点还没拉到这个分支，首次检索会先触发同步。它不代表索引已经建好。传给 code 的 branch 只取「·」前的分支名。',
      options: () => projectTree.load(),
      expose: 'prompt',
      tools: ['code'],
      order: 1,
    },
  ] as unknown as readonly WorksetFieldLike[]
  effectWorksetDeclaration(ctx, {
    plugin: 'dsh-code-search',
    group: '代码与执行',
    label: '代码检索',
    category: '代码检索',
    order: 40,
    // 工具名是记录页与预设目录把调用归到「代码检索」的依据：四个插件工具都要登记，
    // 缺一个就会被自动发现按命名空间拆成另一组。助手记忆工具 code_search_memory 由
    // 公共装配层注册，不属于插件工具面，不列入。
    tools: [...CODE_SEARCH_AI_TOOL_NAMES],
    fields,
  }, 'code-search: workset entry')
}

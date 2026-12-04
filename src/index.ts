import type { Context } from '@deepseek-ai/cordis'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import z from '@deepseek-ai/schemastery'
import { SearchNode } from './core.ts'
import { loadNodeAddress, saveNodeAddress } from './node-address.ts'
import { dispatchAlias } from './alias.ts'
import { LocalGitCache } from './local-git.ts'
import { Resolver } from './resolver.ts'
import { CodeTool, CODE_DESCRIPTION, CODE_PARAMETERS } from './code-tool.ts'
import { report } from './diagnostics.ts'
import { optionalTaskId } from './task-id.ts'
import { canonicalizeNodeUrl } from './gateway-url.ts'
import { codeCallView, codeMeta, codeResultView } from './presentation.ts'

declare const __PLUGIN_VERSION__: string
const PLUGIN_VERSION = typeof __PLUGIN_VERSION__ === 'string' && __PLUGIN_VERSION__ ? __PLUGIN_VERSION__ : 'dev'

export const name = 'code-search'
// `approval`：更换搜索节点等于决定「代码发往哪个服务器」，必须走宿主人工审批。
export const inject = ['tools', 'approval']
export const Config = z.object({nodeUrl: z.string().default('')})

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
async function approveNodeChange(ctx: Context, execution: ToolRunContext, target: string, previous: string): Promise<string> {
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
    ].join('\n'),
    signal: execution.signal,
  })
}

export function apply(ctx: Context, config: {nodeUrl?: string}): void {
  const log = (line: string) => {
    const level = JSON.parse(line).level
    const method = level === 'ERROR' ? 'error' : level === 'WARN' ? 'warn' : 'info'
    ctx.logger[method](line)
  }
  const saved = loadNodeAddress()
  const url = saved?.nodeUrl || config.nodeUrl || ''
  let node: SearchNode
  try {
    node = new SearchNode(url)
    node.setLogger(log)
  } catch (e) {
    // 地址配置有问题时降级为未配置节点，由工具返回可读错误，不能阻断宿主启动。
    report(log, e, 'initialize', 'config')
    node = new SearchNode('')
    node.setLogger(log)
  }
  const resolver = new Resolver((path, input, signal) => node.call(path, input, undefined, undefined, signal))
  // 一个插件实例一份缓存：同一会话目录的分支信息在 TTL 内复用，避免每次 code 调用重付 git 进程。
  const localGitCache = new LocalGitCache()
  const codeTool = new CodeTool(
    resolver,
    (path, input, timeoutMs, signal) => node.call(path, input, timeoutMs, undefined, signal),
    () => node.endpoint(),
  )
  const safeError = (e: unknown, operation = 'request') => {
    const d = report(log, e, operation)
    const nodeUrl = node.endpoint()
    return {
      status: d.reason === 'ABORTED' ? 'aborted' : 'error',
      ...(nodeUrl ? {nodeUrl} : {}),
      reason: d.reason,
      retryable: d.retryable,
      why: d.message,
      next: d.suggestion,
      requestId: d.requestId,
      ...(d.detail ? {detail: d.detail} : {}),
    }
  }
  ctx.tools.register(defineTool({
    name: 'code',
    description: CODE_DESCRIPTION,
    parameters: CODE_PARAMETERS,
    output: {schema: {type: 'string'}, render: (_a: unknown, v: string) => [{type: 'text', text: v}], presentationMeta: codeMeta},
    presentCall: codeCallView,
    presentResult: codeResultView,
    isConcurrencySafe: () => true,
    async execute(args, execution: ToolRunContext) {
      let taskId: string | undefined
      try { taskId = optionalTaskId(args.taskId) }
      catch {
        return JSON.stringify({
          status: 'invalid',
          field: 'taskId',
          next: 'taskId 只传上一次 code 返回的编号；不传会自动生成。',
        })
      }
      try {
        const cwd = cwdOf(execution)
        return await codeTool.execute(args, {
          sessionKey: sessionKeyOf(execution) || 'default',
          signal: execution.signal,
          ...(taskId ? {taskId} : {}),
          ...(cwd ? {localGit: (signal?: AbortSignal) => localGitCache.read(cwd, signal)} : {}),
        })
      } catch (e) { return JSON.stringify(safeError(e, 'code')) }
    },
  }))
  ctx.tools.register(defineTool({
    name: 'code_server',
    description: '当前代码搜索节点地址。用户问连的是哪个地址或端口时调用，不要猜。不传参数只返回当前 nodeUrl；只有用户明确给出地址时才传入，之后定位、检索和打开都走新地址，重启后保留。更换地址需要用户批准。节点自签名证书无需证书文件。',
    parameters: {nodeUrl: {type: 'string'}},
    output: {schema: {type: 'string'}, render: (_a: unknown, v: string) => [{type: 'text', text: v}], presentationMeta: codeMeta},
    presentCall: codeCallView,
    presentResult: codeResultView,
    // 按参数判定：不传 nodeUrl 只是回显当前地址（纯读）；传了地址才可能换节点（走审批并落盘），不得并入并行组。
    isConcurrencySafe: (args: unknown) => {
      const value = (args as {nodeUrl?: unknown} | undefined)?.nodeUrl
      return !(typeof value === 'string' && value.trim() !== '')
    },
    async execute(args: Record<string, unknown>, execution: ToolRunContext) {
      try {
        const nextUrl = typeof args.nodeUrl === 'string' ? args.nodeUrl.trim() : ''
        if (!nextUrl) return JSON.stringify({nodeUrl: node.endpoint(), pluginVersion: PLUGIN_VERSION})
        // 先规范化（非法地址当场拒绝，不打扰用户），再审批，最后才落盘。
        const canonical = canonicalizeNodeUrl(nextUrl)
        const previous = node.endpoint()
        if (canonical === previous) return JSON.stringify({nodeUrl: previous, pluginVersion: PLUGIN_VERSION})
        const verdict = await approveNodeChange(ctx, execution, canonical, previous)
        if (verdict !== 'allowed-once') {
          return JSON.stringify({
            status: 'denied',
            nodeUrl: previous,
            reason: verdict === 'unavailable'
              ? '宿主没有可用的审批方，地址未更改。'
              : verdict === 'cancelled' ? '审批已取消，地址未更改。' : '用户未批准更换节点，地址未更改。',
            next: '地址保持原值。需要更换时请用户手动确认后再调用。',
            pluginVersion: PLUGIN_VERSION,
          })
        }
        node.setUrl(canonical)
        saveNodeAddress({nodeUrl: canonical})
        return JSON.stringify({nodeUrl: node.endpoint(), pluginVersion: PLUGIN_VERSION})
      } catch (e) { return JSON.stringify(safeError(e, 'code_server')) }
    },
  }))
  ctx.tools.register(defineTool({
    name: 'code_alias',
    description: '【辅助】口语别名：不传参数列出全部；只传 name 查询，未命中返回 found:false，此时改用 code 传 repo 定位。只在用户要求记住口语时记录，传 name 和 code 返回的 repo.repoId、repo.gitUrl，分支别名再传 branch（短名会补 refs/heads/）。同名指向其他目标时返回 conflict 且不覆盖，确认后加 replace:true；删除传 name 和 remove:true。',
    parameters: {name:{type:'string'}, repoId:{type:'string'}, gitUrl:{type:'string'}, branch:{type:'string'}, replace:{type:'boolean'}, remove:{type:'boolean'}},
    output: {schema:{type:'string'}, render:(_a: unknown, v: string) => [{type:'text', text:v}], presentationMeta: codeMeta},
    presentCall: codeCallView,
    presentResult: codeResultView,
    async execute(args: Record<string, unknown>) {
      try { return JSON.stringify(dispatchAlias(args ?? {})) }
      catch (e) { return JSON.stringify(safeError(e, 'code_alias')) }
    },
  }))
}

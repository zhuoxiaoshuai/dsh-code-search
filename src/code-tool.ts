import type { ParameterSchemaSpec } from '@deepseek-ai/dsh-tools'
import { describe, throwIfAborted } from './diagnostics.ts'
import { errorPayloadOf } from './error-payload.ts'
import { PREVIEW_LIMIT, SESSION_ENTRY_LIMIT, SESSION_LIMIT } from './limits.ts'
import type { LocalGit } from './local-git.ts'
import type { Metrics } from './metrics.ts'
import { repoDisplayName, shortBranch } from './resolve.ts'
import { ResultStore, type ResultRecord } from './result-store.ts'
import type { Resolver } from './resolver.ts'
import { SearchPageStore } from './search-page.ts'
import { generatedTaskId } from './task-id.ts'
import { putCapped } from './ttl-map.ts'
import { text } from './values.ts'
import { SEARCH_LIMIT, SearchFlow } from './search-flow.ts'
import { MAX_OPEN_REFS, OPEN_BEFORE, OPEN_LINES, OPEN_MAX_LINES, type Span, OpenFlow } from './open-flow.ts'

// 对外契约仍从 code-tool 导出，测试与宿主只认这一个入口。
export { SEARCH_LIMIT, PREVIEW_LIMIT, OPEN_BEFORE, OPEN_LINES, OPEN_MAX_LINES, MAX_OPEN_REFS }

const SESSION_MAP_LIMIT = SESSION_ENTRY_LIMIT

type NodeCall = (path: string, input: Record<string, unknown>, timeoutMs?: number, signal?: AbortSignal) => Promise<Record<string, any>>
type Session = {tickets: Map<string, string>; pending: Map<string, {query: string; taskId: string}>; active?: string}
/** 任务编号的来源：决定它能不能改写会话默认目标指针。 */
type TaskSource = 'explicit' | 'ref' | 'pending' | 'named' | 'active' | 'generated'
type TaskRef = {taskId: string; source: TaskSource}
type CodeOptions = {sessionKey?: string; taskId?: string; localGit?: (signal?: AbortSignal) => Promise<LocalGit | undefined>; signal?: AbortSignal}

export const CODE_DESCRIPTION = '定位仓库/分支。不知道仓库先查 dsh_hub_project_get_context，不要猜；text 传提炼词，repo/branch 可直填，其余由插件完成。同一任务带 taskId；按 status/next。'

export const CODE_PARAMETERS = {
  text: {type: 'string', description: '提炼后的仓库和分支词，如 online sit；不要整句或类名。'},
  repo: {type: 'string', description: '仓库名或别名。'},
  branch: {type: 'string', description: '只放分支名。'},
  query: {type: 'string', description: '搜索式，支持 sym:/file:/正则。'},
  ref: {type: 'string', description: 'f_ 引用。'},
  resolutionId: {type: 'string', description: '原样回传。'},
  optionValue: {type: 'string', description: 'ask 选项值。'},
  page: {type: 'number', description: '页码'},
  pageSize: {type: 'number', description: '仓库 10，分支 5。'},
  taskId: {type: 'string', description: '同任务回传。'},
  cursor: {type: 'string', description: '续页令牌。'},
  refs: {type: 'array', description: '多个引用。'},
  before: {type: 'number', description: '前 N 行。'},
  after: {type: 'number', description: '后 N 行。'},
} as const satisfies ParameterSchemaSpec

/**
 * 唯一入口：定位、确认、检索、打开全部由这里串起来。
 * 不再要求模型回传 ticket、commit、path，上下文里只留候选卡片和 ref。
 *
 * 检索与打开的具体链路在 search-flow / open-flow；这里保留任务编号、
 * 会话指针与定位编排，是三者之间唯一知道 session 的地方。
 */
export class CodeTool {
  readonly results = new ResultStore()
  readonly pages = new SearchPageStore()
  private resolver: Resolver
  private search: SearchFlow
  private opening: OpenFlow
  private nodeUrl: () => string
  private sessions = new Map<string, Session>()
  private metrics?: Metrics
  /** 失败日志只在这里记一次：节点层只抛不报，避免同一 requestId 出现两条。 */
  private onFailure?: (error: unknown, operation: string) => void

  constructor(
    resolver: Resolver,
    callNode: NodeCall,
    nodeUrl: () => string,
    metrics?: Metrics,
    options: {asyncIndexing?: boolean; backgroundCall?: NodeCall; onFailure?: (error: unknown, operation: string) => void} = {},
  ) {
    this.resolver = resolver
    this.nodeUrl = nodeUrl
    this.metrics = metrics
    this.onFailure = options.onFailure
    this.search = new SearchFlow(callNode, this.results, this.pages, {
      asyncIndexing: options.asyncIndexing,
      backgroundCall: options.backgroundCall,
      onSyncFailure: error => this.onFailure?.(error, 'code'),
    })
    this.opening = new OpenFlow(callNode, this.results)
  }

  async execute(args: Record<string, unknown>, options: CodeOptions = {}): Promise<string> {
    if (args.cursor !== undefined && typeof args.cursor !== 'string') {
      // 没有任务上下文时不要编一个新编号；有显式 taskId 才回填。
      const body = this.invalidValue('cursor', 'code 返回的 more.cursor 原样回传', args.cursor)
      return this.record(options.taskId ? this.tag(body, options.taskId) : body)
    }
    const cursor = text(args.cursor)
    if (cursor) return this.record(this.slice(cursor, options))
    const session = this.session(options.sessionKey)
    const task = this.taskIdFor(args, options, session)
    try {
      return this.record(this.tag(await this.run(args, options, task, session), task.taskId))
    } catch (error) {
      this.onFailure?.(error, 'code')
      const body = this.tag(this.failure(error), task.taskId)
      return this.record(body, describe(error).reason)
    }
  }

  /**
   * 节点地址变更后让本地目标状态整体失效：命中 ref、续页令牌、各会话的 ticket
   * 指针与待确认卡片都属于旧节点。不这么做的话，之后无仓库的检索会沿用旧 ticket，
   * 或续页时用旧页令牌里的 repoId 现造 ref，拿旧 repoId 打新节点，
   * 被节点回成 `INVALID_REPOSITORY` 这种伪业务错误。
   */
  resetNodeState(): void {
    this.results.clear()
    this.pages.clear()
    this.sessions.clear()
    this.search.resetNodeState()
    this.resolver.resetNodeState()
  }

  /** 计数只记状态与失败原因，不落任何检索内容。 */
  private record(json: string, reason?: string): string {
    if (!this.metrics) return json
    let status: unknown
    try { status = (JSON.parse(json) as {status?: unknown}).status } catch { status = undefined }
    this.metrics.record(status, reason)
    return json
  }

  /**
   * 任务编号优先级：显式 taskId → ref 归属 → 待确认卡片归属 → 会话最近确认的目标 → 新编号。
   * 显式给出新仓库/新短语时必定新开任务，避免续用上一个目标。
   * 同时记录来源：只有显式来源才能移动会话默认目标指针。
   */
  private taskIdFor(args: Record<string, unknown>, options: CodeOptions, session: Session): TaskRef {
    if (options.taskId) return {taskId: options.taskId, source: 'explicit'}
    const ref = text(args.ref)
    if (ref) {
      const entry = this.results.read(ref)
      if (entry?.taskId) return {taskId: entry.taskId, source: 'ref'}
    }
    const refs = Array.isArray(args.refs) ? args.refs : []
    for (const item of refs) {
      const entry = this.results.read(item)
      if (entry?.taskId) return {taskId: entry.taskId, source: 'ref'}
    }
    // 回答某张卡片时沿用发起它的任务，否则新任务确认完目标会把旧任务的票覆盖掉。
    // 没有暂存记录（模型漏回 taskId）时按会话默认目标推进，仍算显式来源：
    // 这是用户在确认卡片，不是工具内部编号。
    const resolutionId = text(args.resolutionId)
    if (resolutionId) {
      const pending = session.pending.get(resolutionId)
      return {taskId: pending?.taskId ?? session.active ?? generatedTaskId(), source: 'pending'}
    }
    if (text(args.repo) || text(args.text)) return {taskId: generatedTaskId(), source: 'named'}
    return session.active
      ? {taskId: session.active, source: 'active'}
      : {taskId: generatedTaskId(), source: 'generated'}
  }

  private async run(args: Record<string, unknown>, options: CodeOptions, task: TaskRef, session: Session): Promise<string> {
    const {signal} = options
    const taskId = task.taskId
    throwIfAborted(signal)
    if (args.ref !== undefined && typeof args.ref !== 'string') return this.invalid('ref')
    const span = this.opening.windowOf(args)
    if ('field' in span) return this.invalidValue(span.field, span.expected, span.value)
    if (args.refs !== undefined) {
      if (!Array.isArray(args.refs) || args.refs.length === 0 || args.refs.length > MAX_OPEN_REFS) {
        return this.invalidValue('refs', `1-${MAX_OPEN_REFS} 个 f_ 引用的数组`, args.refs)
      }
      if (args.refs.some(item => typeof item !== 'string')) {
        return this.invalidValue('refs', '只放 f_ 引用字符串', args.refs)
      }
      return await this.opening.openMany(args.refs as string[], taskId, signal, span)
    }
    const ref = text(args.ref)
    if (ref) return await this.opening.open(ref, taskId, signal, span)

    if (args.resolutionId !== undefined && typeof args.resolutionId !== 'string') return this.invalid('resolutionId')
    const resolutionId = text(args.resolutionId)
    if (resolutionId) return await this.continue(resolutionId, args, session, task, signal)

    for (const field of ['text', 'repo', 'branch', 'query']) {
      if (args[field] !== undefined && typeof args[field] !== 'string') return this.invalid(field)
    }
    const textArg = text(args.text)
    const repo = text(args.repo)
    const branch = text(args.branch)
    const query = text(args.query)
    if (!repo && textArg) {
      this.forgetTarget(session, taskId)
      const result = await this.resolver.resolveText(textArg, signal)
      return await this.settle(result, session, query, task, signal)
    }
    if (!repo) return await this.startWithoutRepo(session, query, branch, task, signal)
    // 重新定位仓库时丢弃本任务的上一个目标，避免无仓库的后续搜索误用旧仓库。
    this.forgetTarget(session, taskId)
    // 本地 git 只做名称加速：交给 resolver 在别名落空后再取，别名命中时不付三条 git 进程。
    const result = await this.resolver.resolve(
      {intent: repo, ...(branch ? {branchName: branch} : {})},
      options.localGit,
      signal,
    )
    return await this.settle(result, session, query, task, signal)
  }

  /** 所有回包统一带同一个 taskId，失败回包也不例外。 */
  private tag(json: string, taskId: string): string {
    try {
      const value = JSON.parse(json) as unknown
      if (!value || typeof value !== 'object' || Array.isArray(value)) return json
      return JSON.stringify({...value, taskId})
    } catch {
      // 回包应该是 JSON；不是就保持原样，别把错误文本再包一层。
      return json
    }
  }

  /** 没有仓库名时给出仓库卡片；本任务已确认过目标则直接沿用，仅换搜索词。 */
  private async startWithoutRepo(session: Session, query: string, branch: string, task: TaskRef, signal?: AbortSignal): Promise<string> {
    const taskId = task.taskId
    if (query) {
      const ticket = session.tickets.get(taskId)
        // 新任务编号还没确认过目标时，继承会话最近确认的目标（目标属于会话，编号只是标签）。
        ?? (session.active ? session.tickets.get(session.active) : undefined)
      if (ticket) {
        const record = this.resolver.tickets.read(ticket)
        if (record) {
          this.putTicket(session, task, ticket)
          return JSON.stringify({
            status: 'ready',
            repo: {name: repoDisplayName(record.gitUrl), gitUrl: record.gitUrl, repoId: record.repoId},
            branch: shortBranch(record.branch),
            ...await this.search.searchResult(record, query, taskId, signal),
          })
        }
        session.tickets.delete(taskId)
        if (session.active === taskId) session.active = undefined
      }
    }
    const card = await this.resolver.browse(branch || undefined, signal)
    if (query && typeof card.resolutionId === 'string') this.putPending(session, card.resolutionId, query, taskId)
    return JSON.stringify(card)
  }

  private async continue(resolutionId: string, args: Record<string, unknown>, session: Session, task: TaskRef, signal?: AbortSignal): Promise<string> {
    const query = text(args.query)
    const pending = session.pending.get(resolutionId)?.query ?? ''
    const result = await this.resolver.resolve({
      resolutionId,
      ...(args.optionValue !== undefined ? {optionValue: args.optionValue} : {}),
      ...(text(args.branch) ? {branchName: text(args.branch)} : {}),
      ...(args.page !== undefined ? {page: args.page} : {}),
      ...(args.pageSize !== undefined ? {pageSize: args.pageSize} : {}),
    }, undefined, signal)
    return await this.settle(result, session, query || pending, task, signal)
  }

  /** 卡片原样返回；确认完成就记下本任务的 ticket，有暂存 query 时自动检索。 */
  private async settle(result: Record<string, unknown>, session: Session, query: string, task: TaskRef, signal?: AbortSignal): Promise<string> {
    const taskId = task.taskId
    if (result.status !== 'ready') {
      if (query && typeof result.resolutionId === 'string') this.putPending(session, result.resolutionId, query, taskId)
      return JSON.stringify(result)
    }
    const ticket = typeof result.ticket === 'string' ? result.ticket : ''
    const record = this.resolver.tickets.read(ticket)
    if (!record) return JSON.stringify({status: 'expired', message: '定位结果已失效。', next: '重新传 repo 调用 code。'})
    this.putTicket(session, task, ticket)
    if (typeof result.resolutionId === 'string') session.pending.delete(result.resolutionId)
    const base: Record<string, unknown> = {
      status: 'ready',
      repo: result.repo,
      branch: result.branch,
      announce: result.announce,
    }
    if (!query) return JSON.stringify({...base, next: '已定位。要检索时再调 code 传 query。'})
    return JSON.stringify({...base, ...await this.search.searchResult(record, query, taskId, signal)})
  }

  /** 续读：页令牌不可变，读一次只派生下一页，不会推进共享游标。 */
  private slice(cursor: string, options: CodeOptions): string {
    const sliced = this.search.slice(cursor, options.taskId)
    if (!sliced) {
      const body = JSON.stringify({
        status: 'expired',
        cursor,
        message: '续页令牌已过期。',
        next: '重新传 repo 和 query 检索，再用新回包的 more.cursor。',
      })
      // 令牌过期时页面记录已丢，只能沿用调用方显式给的 taskId；没有就不编新编号。
      return options.taskId ? this.tag(body, options.taskId) : body
    }
    return this.tag(JSON.stringify(sliced.body), sliced.taskId)
  }

  private failure(error: unknown): string {
    return JSON.stringify(errorPayloadOf(describe(error), {nodeUrl: this.nodeUrl(), error}))
  }

  private invalid(field: string): string {
    return JSON.stringify({status: 'invalid', field, next: `${field} 传字符串，原样回传 code 返回的值。`})
  }

  private invalidValue(field: string, expected: string, value: unknown): string {
    return JSON.stringify({
      status: 'invalid',
      field,
      expected,
      received: value === undefined ? 'undefined' : Array.isArray(value) ? 'array' : typeof value,
      next: `${field}：${expected}`,
    })
  }

  /** 换目标只清本任务的 ticket；pending 按 resolutionId 索引，不会串到别的任务。 */
  private forgetTarget(session: Session, taskId: string): void {
    session.tickets.delete(taskId)
    if (session.active === taskId) session.active = undefined
  }

  private putPending(session: Session, resolutionId: string, query: string, taskId: string): void {
    // 只保留最近若干张卡片：待确认卡片数量远小于会话数，不需要与 ticket 表同容量。
    session.pending.delete(resolutionId)
    while (session.pending.size >= SESSION_MAP_LIMIT) {
      const oldest = session.pending.keys().next().value
      if (oldest === undefined) break
      session.pending.delete(oldest)
    }
    session.pending.set(resolutionId, {query, taskId})
  }

  private putTicket(session: Session, task: TaskRef, ticket: string): void {
    putCapped(session.tickets, task.taskId, ticket, SESSION_MAP_LIMIT)
    // 只有显式来源才移动会话默认指针；续页、打开、纯生成任务用的是工具临时编号，
    // 让它们写指针会把「最近确认的目标」换成一次工具内部调用留下的编号。
    if (task.source !== 'generated' && task.source !== 'active') session.active = task.taskId
  }

  private session(key = 'default'): Session {
    const existing = this.sessions.get(key)
    if (existing) {
      // 触摸即前移，避免活跃会话被按插入序淘汰。
      this.sessions.delete(key)
      this.sessions.set(key, existing)
      return existing
    }
    while (this.sessions.size >= SESSION_LIMIT) {
      const oldest = this.sessions.keys().next().value
      if (oldest === undefined) break
      this.sessions.delete(oldest)
    }
    const created: Session = {tickets: new Map(), pending: new Map()}
    this.sessions.set(key, created)
    return created
  }
}

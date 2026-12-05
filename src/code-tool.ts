import type { ParameterSchemaSpec } from '@deepseek-ai/dsh-tools'
import { syncTimeoutMs } from './core.ts'
import { DiagnosticError, describe, throwIfAborted } from './diagnostics.ts'
import { PREVIEW_LIMIT, SESSION_ENTRY_LIMIT, SESSION_LIMIT } from './limits.ts'
import type { LocalGit } from './local-git.ts'
import { orderMatches } from './matches.ts'
import type { Metrics } from './metrics.ts'
import { repoDisplayName, shortBranch } from './resolve.ts'
import { ResultStore, type ResultRecord } from './result-store.ts'
import type { Resolver } from './resolver.ts'
import { SearchPageStore, type SearchHit } from './search-page.ts'
import { allowsGatewayFallback, statusOf } from './status.ts'
import { generatedTaskId } from './task-id.ts'

export const SEARCH_LIMIT = 20
export { PREVIEW_LIMIT }
export const OPEN_BEFORE = 20
/** 默认窗口总行数保持 100：20 行上文 + 命中行 + 79 行下文。 */
export const OPEN_LINES = 100
export const OPEN_MAX_LINES = 300
export const MAX_OPEN_REFS = 3
const DEFAULT_AFTER = OPEN_LINES - OPEN_BEFORE - 1
const SESSION_MAP_LIMIT = SESSION_ENTRY_LIMIT

const INDEX_RETRY_MS = 60_000
/** 固定版本只接受完整 Git 提交号；短哈希、HEAD、unknown 都不能作为证据。 */
const FIXED_COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i
const GATEWAY_FALLBACK = '没有可用节点时，先用 dsh_hub_project_list 取 project_id，再用 dsh_hub_project_get_context 取仓库，最后走 dsh_hub_code_search / dsh_hub_code_open。'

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

type NodeCall = (path: string, input: Record<string, unknown>, timeoutMs?: number, signal?: AbortSignal) => Promise<Record<string, any>>
type Session = {tickets: Map<string, string>; pending: Map<string, {query: string; taskId: string}>; active?: string}
/** 任务编号的来源：决定它能不能改写会话默认目标指针。 */
type TaskSource = 'explicit' | 'ref' | 'pending' | 'named' | 'active' | 'generated'
type TaskRef = {taskId: string; source: TaskSource}
type CodeOptions = {sessionKey?: string; taskId?: string; localGit?: (signal?: AbortSignal) => Promise<LocalGit | undefined>; signal?: AbortSignal}
type Span = {before: number; after: number}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function clip(value: string, limit: number): string {
  const chars = [...value]
  return chars.length > limit ? `${chars.slice(0, limit).join('')}…` : value
}

/** 未知异常只暴露异常类型，帮助定位，不暴露消息或业务错误码。 */
function causeType(error: unknown): string {
  const name = (error as {name?: unknown} | undefined)?.name
  return typeof name === 'string' && /^[A-Za-z][A-Za-z0-9_.]{0,39}$/.test(name) ? name : 'Error'
}

function fixedCommit(value: unknown): string {
  return typeof value === 'string' && FIXED_COMMIT.test(value) ? value : ''
}

/** 行号必须是安全正整数，避免把缺失行号伪装成第 1 行或溢出到无意义区间。 */
function positiveLine(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 ? value : undefined
}

function bound(value: unknown, fallback: number, max: number): number | undefined {
  if (value === undefined) return fallback
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max ? value : undefined
}

/** 节点错误里 INDEX_PENDING 表示分支还没索引完，先同步再重试一次。 */
function indexPending(error: unknown): boolean {
  return error instanceof DiagnosticError && error.diagnostic.reason === 'INDEX_PENDING'
}

/**
 * 唯一入口：定位、确认、检索、打开全部由这里串起来。
 * 不再要求模型回传 ticket、commit、path，上下文里只留候选卡片和 ref。
 */
export class CodeTool {
  readonly results = new ResultStore()
  readonly pages = new SearchPageStore()
  private resolver: Resolver
  private callNode: NodeCall
  private nodeUrl: () => string
  private sessions = new Map<string, Session>()
  private metrics?: Metrics
  /** 索引未就绪时先回 indexing，/sync 在后台跑；关了它则退回同步等待。 */
  private asyncIndexing: boolean
  private syncs = new Map<string, Promise<void>>()

  constructor(
    resolver: Resolver,
    callNode: NodeCall,
    nodeUrl: () => string,
    metrics?: Metrics,
    options: {asyncIndexing?: boolean} = {},
  ) {
    this.resolver = resolver
    this.callNode = callNode
    this.nodeUrl = nodeUrl
    this.metrics = metrics
    this.asyncIndexing = options.asyncIndexing !== false
  }

  async execute(args: Record<string, unknown>, options: CodeOptions = {}): Promise<string> {
    if (args.cursor !== undefined && typeof args.cursor !== 'string') {
      return this.record(this.tag(this.invalidValue('cursor', 'code 返回的 more.cursor 原样回传', args.cursor), generatedTaskId()))
    }
    const cursor = text(args.cursor)
    if (cursor) return this.record(this.slice(cursor, options))
    const session = this.session(options.sessionKey)
    const task = this.taskIdFor(args, options, session)
    try {
      return this.record(this.tag(await this.run(args, options, task, session), task.taskId))
    } catch (error) {
      const body = this.tag(this.failure(error), task.taskId)
      return this.record(body, describe(error).reason)
    }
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
    const span = this.windowOf(args)
    if ('field' in span) return this.invalidValue(span.field, span.expected, span.value)
    if (args.refs !== undefined) {
      if (!Array.isArray(args.refs) || args.refs.length === 0 || args.refs.length > MAX_OPEN_REFS) {
        return this.invalidValue('refs', `1-${MAX_OPEN_REFS} 个 f_ 引用的数组`, args.refs)
      }
      if (args.refs.some(item => typeof item !== 'string')) {
        return this.invalidValue('refs', '只放 f_ 引用字符串', args.refs)
      }
      return await this.openMany(args.refs as string[], taskId, signal, span)
    }
    const ref = text(args.ref)
    if (ref) return await this.open(ref, taskId, signal, span)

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
            ...await this.searchResult(record, query, taskId, signal),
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
    return JSON.stringify({...base, ...await this.searchResult(record, query, taskId, signal)})
  }

  /** 检索失败且索引未就绪时自动同步一次；结果只回 ref、路径、行号和截断后的预览。 */
  private async searchResult(record: Pick<ResultRecord, 'repoId' | 'gitUrl' | 'branch'>, query: string, taskId: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const payload = {repoId: record.repoId, gitUrl: record.gitUrl, branch: record.branch, query}
    let data: Record<string, any>
    try {
      data = await this.callNode('/search', payload, undefined, signal)
    } catch (error) {
      throwIfAborted(signal)
      if (!indexPending(error)) throw error
      // 异步：先回 indexing，索引在后台构建；同分支的并发/重复调用复用同一个任务。
      if (this.asyncIndexing) {
        const syncStarted = this.startIndexing(record)
        return {
          status: 'indexing',
          syncStarted,
          retryAfterMs: INDEX_RETRY_MS,
          next: `索引已在后台触发${syncStarted ? '' : '（沿用进行中的同步）'}：等 ${INDEX_RETRY_MS / 1000} 秒后用同一参数再查一次；不要立即重复调用。`,
        }
      }
      try {
        await this.callNode('/sync', {repoId: record.repoId, gitUrl: record.gitUrl, branch: record.branch}, syncTimeoutMs, signal)
        data = await this.callNode('/search', payload, undefined, signal)
      } catch (retry) {
        throwIfAborted(signal)
        if (indexPending(retry) || (retry instanceof DiagnosticError && retry.diagnostic.reason === 'TIMEOUT')) {
          return {status: 'indexing', retryAfterMs: INDEX_RETRY_MS, next: `索引仍在构建：等 ${INDEX_RETRY_MS / 1000} 秒后再用同一参数试一次；仍失败就告知用户并提供 requestId。`}
        }
        throw retry
      }
    }
    if (!Array.isArray(data.matches)) {
      return {
        status: 'unknown',
        query,
        why: '节点返回没有 matches 数组，无法判断是否命中',
        next: '不要当作没有命中；稍后重试或告知用户节点异常。',
      }
    }
    const all: unknown[] = data.matches
    // 先过滤无效命中再截断，避免前面 20 条坏数据把后面的有效命中挤掉。
    const usable = all.flatMap(raw => {
      const item = raw as {commit?: unknown; path?: unknown; line?: unknown; preview?: unknown} | null
      const commit = fixedCommit(item?.commit)
      const rawPath = typeof item?.path === 'string' ? item.path : ''
      const path = rawPath.trim() ? rawPath : ''
      const line = positiveLine(item?.line)
      if (!commit || !path || line === undefined) return []
      const preview = typeof item?.preview === 'string' ? item.preview : ''
      return [{commit, path, line, preview: clip(preview, PREVIEW_LIMIT)}]
    })
    // 节点回了命中却全缺 commit/path：不能当成“没有命中”或 ready，固定版本证据不成立。
    if (usable.length === 0 && all.length > 0) {
      return {
        status: 'unknown',
        query,
        total: all.length,
        truncated: data.truncated === true,
        skipped: all.length,
        matches: [],
        why: '节点命中缺少合法的 commit/path/行号，无法固定版本',
        next: '不要引用这批命中；确认仓库/分支后重试，或改用 dsh_hub_code_search（代码网关）。',
      }
    }
    const ordered = orderMatches(usable)
    const hits = ordered.slice(0, SEARCH_LIMIT)
    const skipped = all.length - usable.length
    const more = ordered.length > hits.length
      ? this.pages.create({
        ...record, taskId, query, hits: ordered, offset: hits.length,
        total: all.length, truncatedByNode: data.truncated === true,
      })
      : undefined
    const matches = this.toMatches(record, hits, taskId)
    const truncated = ordered.length > SEARCH_LIMIT || data.truncated === true
    return {
      status: 'ready',
      query,
      total: all.length,
      truncated,
      ...(skipped > 0 ? {skipped} : {}),
      matches,
      ...(more ? {more: {cursor: more, remaining: ordered.length - hits.length}} : {}),
      next: matches.length
        ? (more
          ? '先看当前窗口；要更多就用 more.cursor 续读，不要换 query 猜。'
          : data.truncated === true
            ? '节点窗口已截断，用更精确 query 收窄；看上下文传 ref。'
            : '看上下文传 ref；换条件重新传 query。')
        : '没有命中，换关键词或搜索式后重试。',
    }
  }

  /**
   * 后台索引任务：同一 repoId+branch 只跑一条，完成后自动摘除。
   * 不带调用方 signal：调用方取消只结束本次工具调用，不该打断服务端的索引。
   */
  private startIndexing(record: Pick<ResultRecord, 'repoId' | 'gitUrl' | 'branch'>): boolean {
    const key = `${record.repoId}|${record.gitUrl}|${record.branch}`
    if (this.syncs.has(key)) return false
    // 后台失败只影响下一次检索（仍会回 INDEX_PENDING），不产生未处理的 rejection。
    const job = this.callNode(
      '/sync',
      {repoId: record.repoId, gitUrl: record.gitUrl, branch: record.branch},
      syncTimeoutMs,
      undefined,
    ).then(() => undefined, () => undefined)
    this.syncs.set(key, job)
    void job.finally(() => {
      if (this.syncs.get(key) === job) this.syncs.delete(key)
    })
    return true
  }

  /** 续读：页令牌不可变，读一次只派生下一页，不会推进共享游标。 */
  private slice(cursor: string, options: CodeOptions): string {
    const page = this.pages.read(cursor)
    if (!page) {
      return JSON.stringify({
        status: 'expired',
        cursor,
        message: '续页令牌已过期。',
        next: '重新传 repo 和 query 检索，再用新回包的 more.cursor。',
      })
    }
    const taskId = options.taskId || page.record.taskId || generatedTaskId()
    const matches = this.toMatches(page.record, page.hits, taskId)
    const body = {
      status: 'ready',
      query: page.record.query,
      total: page.record.total,
      truncated: page.truncatedByNode || page.remaining > 0,
      matches,
      ...(page.nextCursor ? {more: {cursor: page.nextCursor, remaining: page.remaining}} : {}),
      next: page.nextCursor ? '需要更多就用 more.cursor 续读。' : '已到窗口末尾。',
    }
    return this.tag(JSON.stringify(body), taskId)
  }

  private toMatches(record: {repoId: string; gitUrl: string; branch: string}, hits: SearchHit[], taskId: string): Record<string, unknown>[] {
    return hits.map(item => {
      const ref = this.results.put({...record, commit: item.commit, path: item.path, line: item.line, taskId})
      return {ref, path: item.path, line: item.line, commit: item.commit, preview: item.preview}
    })
  }

  private async open(ref: string, taskId: string, signal: AbortSignal | undefined, span: Span): Promise<string> {
    const entry = this.results.read(ref)
    if (!entry) return JSON.stringify({status: 'expired', ref, message: 'ref 已过期或不存在。', next: '重新传 repo 和 query 检索，再用新返回的 ref。'})
    const opened = await this.openOne(ref, entry, taskId, span, signal)
    return JSON.stringify(opened)
  }

  /** 一次打开多处：单个失败只标该条，不影响其余。 */
  private async openMany(refs: string[], taskId: string, signal: AbortSignal | undefined, span: Span): Promise<string> {
    const wanted = refs.slice(0, MAX_OPEN_REFS)
    const results = await Promise.all(wanted.map(async ref => {
      const entry = this.results.read(ref)
      if (!entry) {
        return {status: 'expired', ref, why: 'ref 已过期或不存在。', next: '重新检索后取新的 ref。'}
      }
      try {
        return await this.openOne(ref, entry, taskId, span, signal)
      } catch (error) {
        if (signal?.aborted) throw error
        const d = describe(error)
        return {
          status: statusOf(d.reason),
          ref,
          path: entry.path,
          commit: entry.commit,
          why: d.message,
          requestId: d.requestId,
          ...(d.detail ? {detail: d.detail} : {}),
        }
      }
    }))
    const opened = results.filter(item => item.status === 'ok').length
    return JSON.stringify({
      status: opened > 0 ? 'ok' : 'unknown',
      count: results.length,
      opened,
      results,
      ...(opened > 0 ? {} : {why: '这批引用都没有可用的内容', next: '重新检索后再打开，或告知用户节点异常。'}),
    })
  }

  /**
   * 打开一个引用：请求窗口由 before/after 决定，仍做内容、commit、回显窗口三重校验。
   * 任一项不符就返回 unknown，绝不把可疑内容当固定版本证据。
   */
  private async openOne(ref: string, entry: ResultRecord, taskId: string, span: Span, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const startLine = Math.max(1, entry.line - span.before)
    const endLine = startLine + span.before + span.after
    const data = await this.callNode('/open', {
      repoId: entry.repoId, gitUrl: entry.gitUrl, branch: entry.branch,
      commit: entry.commit, path: entry.path, startLine, endLine,
    }, undefined, signal)
    const source = entry.taskId === taskId ? {} : {sourceTaskId: entry.taskId}
    if (typeof data.content !== 'string' || data.content.length === 0) {
      return {
        status: 'unknown',
        ref,
        path: entry.path,
        commit: entry.commit,
        ...source,
        why: '节点未返回内容，无法作为固定版本证据',
        next: '重新检索并打开；节点持续无内容时告知用户。',
      }
    }
    if (typeof data.commit === 'string' && data.commit && data.commit.toLowerCase() !== entry.commit.toLowerCase()) {
      return {
        status: 'unknown',
        ref,
        path: entry.path,
        commit: entry.commit,
        ...source,
        why: '节点返回的 commit 与请求不一致，不能当作固定版本证据',
        next: '重新检索取新的 ref 再打开。',
      }
    }
    const echoedStart = positiveLine(data.startLine)
    const echoedEnd = positiveLine(data.endLine)
    const hasEchoWindow = echoedStart !== undefined && echoedEnd !== undefined
    // 回显窗口必须落在请求窗口内，否则内容可能和命中的行号无关。
    if (hasEchoWindow && (echoedStart < startLine || echoedEnd > endLine || echoedEnd < echoedStart)) {
      return {
        status: 'unknown',
        ref,
        path: entry.path,
        commit: entry.commit,
        ...source,
        why: '节点返回的行号窗口与请求不一致，无法确认上下文',
        next: '重新检索取新的 ref 再打开。',
      }
    }
    const openedStart = hasEchoWindow ? echoedStart : startLine
    const openedEnd = hasEchoWindow ? echoedEnd : endLine
    return {
      status: 'ok',
      ref,
      path: entry.path,
      commit: entry.commit,
      ...source,
      startLine: openedStart,
      endLine: openedEnd,
      truncated: data.truncated === true,
      content: data.content,
    }
  }

  private failure(error: unknown): string {
    const d = describe(error)
    const status = statusOf(d.reason)
    // 只有传输层失败或未配置节点才给网关退路；服务端 500 只交 requestId。
    const fallback = allowsGatewayFallback(d.reason)
    return JSON.stringify({
      status,
      ...(status === 'unavailable' ? {nodeUrl: this.nodeUrl()} : {}),
      why: d.message,
      ...(status === 'aborted' ? {reason: d.reason, retryable: d.retryable} : {}),
      next: fallback ? `${d.suggestion} ${GATEWAY_FALLBACK}` : d.suggestion,
      requestId: d.requestId,
      ...(d.reason === 'UNKNOWN' ? {causeType: causeType(error)} : {}),
      ...(d.detail ? {detail: d.detail} : {}),
    })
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

  /** before/after 必须是整数且窗口跨度不超过节点上限。 */
  private windowOf(args: Record<string, unknown>): Span | {field: string; expected: string; value: unknown} {
    const before = bound(args.before, OPEN_BEFORE, OPEN_MAX_LINES - 1)
    if (before === undefined) return {field: 'before', expected: `0-${OPEN_MAX_LINES - 1} 的整数`, value: args.before}
    const after = bound(args.after, DEFAULT_AFTER, OPEN_MAX_LINES - 1)
    if (after === undefined) return {field: 'after', expected: `0-${OPEN_MAX_LINES - 1} 的整数`, value: args.after}
    if (before + after + 1 > OPEN_MAX_LINES) {
      return {field: 'after', expected: `与 before 合计不超过 ${OPEN_MAX_LINES - 1} 行`, value: args.after}
    }
    return {before, after}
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

function putCapped(map: Map<string, string>, key: string, value: string, limit: number): void {
  map.delete(key)
  while (map.size >= limit) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
  map.set(key, value)
}


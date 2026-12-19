/**
 * 检索链路：节点请求、命中校验、排序、窗口切片与后台索引。
 *
 * 从 code-tool 拆出来，只负责「一次 query 到一组 ref」；任务编号与
 * 会话指针仍由 code-tool 决定，这里不读 session。
 */
import { blockingRetryTimeoutMs, blockingSearchTimeoutMs, blockingSyncTimeoutMs, syncTimeoutMs } from './core.ts'
import { DiagnosticError, throwIfAborted } from './diagnostics.ts'
import { PAGE_SIZE, INDEX_RETRY_MS, PREVIEW_LIMIT } from './limits.ts'
import { orderMatches } from './matches.ts'
import { zeroHitHints } from './query-hint.ts'
import type { ResultRecord, ResultStore } from './result-store.ts'
import { type SearchHit, type SearchPageStore } from './search-page.ts'
import { generatedTaskId } from './task-id.ts'
import { clip, fixedCommit, positiveLine } from './values.ts'

/** 检索窗口大小与续页切片共用 `limits.PAGE_SIZE`，避免两处各写一个 20。 */
export const SEARCH_LIMIT = PAGE_SIZE

type NodeCall = (path: string, input: Record<string, unknown>, timeoutMs?: number, signal?: AbortSignal) => Promise<Record<string, any>>

/** 后台同步失败记一次，`INDEX_RETRY_MS` 内不再自动重开；过期后允许用户再试。 */
type SyncFailure = {failedAt: number; reason: string; requestId: string}
type SyncEntry = {job: Promise<void>; failure?: SyncFailure}

/** 节点错误里 INDEX_PENDING 表示分支还没索引完，先同步再重试一次。 */
function indexPending(error: unknown): boolean {
  return error instanceof DiagnosticError && error.diagnostic.reason === 'INDEX_PENDING'
}

export class SearchFlow {
  private callNode: NodeCall
  private backgroundCall: NodeCall
  private results: ResultStore
  private pages: SearchPageStore
  private asyncIndexing: boolean
  /** 后台同步按 repoId+branch 去重；失败条目保留到记忆过期，再决定能否重开。 */
  private syncs = new Map<string, SyncEntry>()
  private onSyncFailure?: (error: unknown) => void

  constructor(
    callNode: NodeCall,
    results: ResultStore,
    pages: SearchPageStore,
    options: {asyncIndexing?: boolean; backgroundCall?: NodeCall; onSyncFailure?: (error: unknown) => void} = {},
  ) {
    this.callNode = callNode
    this.backgroundCall = options.backgroundCall ?? callNode
    this.results = results
    this.pages = pages
    this.asyncIndexing = options.asyncIndexing !== false
    this.onSyncFailure = options.onSyncFailure
  }

  /** 检索失败且索引未就绪时自动同步一次；结果只回 ref、路径、行号和截断后的预览。 */
  async searchResult(record: Pick<ResultRecord, 'repoId' | 'gitUrl' | 'branch'>, query: string, taskId: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const payload = {repoId: record.repoId, gitUrl: record.gitUrl, branch: record.branch, query}
    let data: Record<string, any>
    try {
      // 同步模式要给 /sync + 重试留预算，首次检索不能吃满 65 秒。
      const budget = this.asyncIndexing ? undefined : blockingSearchTimeoutMs
      data = await this.callNode('/search', payload, budget, signal)
    } catch (error) {
      throwIfAborted(signal)
      if (!indexPending(error)) throw error
      // 异步：先回 indexing，索引在后台构建；同分支的并发/重复调用复用同一个任务。
      if (this.asyncIndexing) {
        const failed = this.recentSyncFailure(record)
        if (failed) {
          return {
            status: 'error',
            reason: failed.reason,
            requestId: failed.requestId,
            next: `上一次后台索引失败（${failed.reason}），${INDEX_RETRY_MS / 1000} 秒内不再自动重开；确认节点状态或换分支后再试。`,
          }
        }
        const syncStarted = this.startIndexing(record)
        return {
          status: 'indexing',
          syncStarted,
          retryAfterMs: INDEX_RETRY_MS,
          next: `索引已在后台触发${syncStarted ? '' : '（沿用进行中的同步）'}：等 ${INDEX_RETRY_MS / 1000} 秒后用同一参数再查一次；不要立即重复调用。`,
        }
      }
      // 同步模式：/sync + 重试 /search 的预算之和必须短于工具预算，否则宿主先中止，
      // 这里就看不到 TIMEOUT、也就转不成 indexing。
      try {
        await this.callNode('/sync', {repoId: record.repoId, gitUrl: record.gitUrl, branch: record.branch}, blockingSyncTimeoutMs, signal)
        data = await this.callNode('/search', payload, blockingRetryTimeoutMs, signal)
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
    const hints = matches.length ? [] : zeroHitHints(query)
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
        : hints.length
          ? `没有命中。可试：${hints.map((hint, index) => `${index + 1}) ${hint}`).join('；')}。`
          : '没有命中，换关键词或搜索式后重试。',
    }
  }

  /**
   * 后台索引任务：同一 repoId+branch 只跑一条，完成后自动摘除。
   * 不带调用方 signal：调用方取消只结束本次工具调用，不该打断服务端的索引。
   * 也不走执行预算：它不被 await，占用的是这一条后台请求自己的 180 秒。
   */
  private syncKey(record: Pick<ResultRecord, 'repoId' | 'gitUrl' | 'branch'>): string {
    return `${record.repoId}|${record.gitUrl}|${record.branch}`
  }

  /** 失败记忆超过 `INDEX_RETRY_MS` 就失效并清掉，允许用户重新触发一次。 */
  private recentSyncFailure(record: Pick<ResultRecord, 'repoId' | 'gitUrl' | 'branch'>): SyncFailure | undefined {
    const key = this.syncKey(record)
    const failure = this.syncs.get(key)?.failure
    if (!failure) return undefined
    if (Date.now() - failure.failedAt < INDEX_RETRY_MS) return failure
    this.syncs.delete(key)
    return undefined
  }

  private startIndexing(record: Pick<ResultRecord, 'repoId' | 'gitUrl' | 'branch'>): boolean {
    const key = this.syncKey(record)
    if (this.syncs.has(key)) return false
    // 后台失败：记下原因与 requestId，下一次检索直接回 error；日志通过 onSyncFailure 只记一次。
    const job = this.backgroundCall(
      '/sync',
      {repoId: record.repoId, gitUrl: record.gitUrl, branch: record.branch},
      syncTimeoutMs,
      undefined,
    ).then(
      () => {
        if (this.syncs.get(key)?.job === job) this.syncs.delete(key)
      },
      (error: unknown) => {
        const d = error instanceof DiagnosticError ? error.diagnostic : undefined
        this.syncs.set(key, {
          job: Promise.resolve(),
          failure: {failedAt: Date.now(), reason: d?.reason ?? 'UNKNOWN', requestId: d?.requestId ?? ''},
        })
        this.onSyncFailure?.(error)
      },
    )
    this.syncs.set(key, {job})
    return true
  }

  /**
   * 续读：页令牌不可变，读一次只派生下一页，不会推进共享游标。
   * 返回 undefined 表示令牌过期，文案由调用方决定。
   */
  slice(cursor: string, taskId?: string): {taskId: string; body: Record<string, unknown>} | undefined {
    const page = this.pages.read(cursor)
    if (!page) return undefined
    const id = taskId || page.record.taskId || generatedTaskId()
    const matches = this.toMatches(page.record, page.hits, id)
    return {
      taskId: id,
      body: {
        status: 'ready',
        query: page.record.query,
        total: page.record.total,
        truncated: page.truncatedByNode || page.remaining > 0,
        matches,
        ...(page.nextCursor ? {more: {cursor: page.nextCursor, remaining: page.remaining}} : {}),
        next: page.nextCursor ? '需要更多就用 more.cursor 续读。' : '已到窗口末尾。',
      },
    }
  }

  private toMatches(record: {repoId: string; gitUrl: string; branch: string}, hits: SearchHit[], taskId: string): Record<string, unknown>[] {
    return hits.map(item => {
      const ref = this.results.put({...record, commit: item.commit, path: item.path, line: item.line, taskId})
      return {ref, path: item.path, line: item.line, commit: item.commit, preview: item.preview}
    })
  }
}

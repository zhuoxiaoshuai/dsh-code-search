/**
 * 检索链路：节点请求、命中校验、排序、窗口切片与后台索引。
 *
 * 从 code-tool 拆出来，只负责「一次 query 到一组 ref」；任务编号与
 * 会话指针仍由 code-tool 决定，这里不读 session。
 */
import { syncTimeoutMs } from './core.ts'
import { DiagnosticError, throwIfAborted } from './diagnostics.ts'
import { PREVIEW_LIMIT } from './limits.ts'
import { orderMatches } from './matches.ts'
import type { ResultRecord, ResultStore } from './result-store.ts'
import { type SearchHit, type SearchPageStore } from './search-page.ts'
import { generatedTaskId } from './task-id.ts'
import { clip, fixedCommit, positiveLine } from './values.ts'

export const SEARCH_LIMIT = 20

const INDEX_RETRY_MS = 60_000

type NodeCall = (path: string, input: Record<string, unknown>, timeoutMs?: number, signal?: AbortSignal) => Promise<Record<string, any>>

/** 节点错误里 INDEX_PENDING 表示分支还没索引完，先同步再重试一次。 */
function indexPending(error: unknown): boolean {
  return error instanceof DiagnosticError && error.diagnostic.reason === 'INDEX_PENDING'
}

export class SearchFlow {
  private callNode: NodeCall
  private results: ResultStore
  private pages: SearchPageStore
  private asyncIndexing: boolean
  /** 后台同步按 repoId+branch 去重，完成后自动摘除。 */
  private syncs = new Map<string, Promise<void>>()

  constructor(
    callNode: NodeCall,
    results: ResultStore,
    pages: SearchPageStore,
    options: {asyncIndexing?: boolean} = {},
  ) {
    this.callNode = callNode
    this.results = results
    this.pages = pages
    this.asyncIndexing = options.asyncIndexing !== false
  }

  /** 检索失败且索引未就绪时自动同步一次；结果只回 ref、路径、行号和截断后的预览。 */
  async searchResult(record: Pick<ResultRecord, 'repoId' | 'gitUrl' | 'branch'>, query: string, taskId: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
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

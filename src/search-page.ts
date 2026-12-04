import { randomBytes } from 'node:crypto'

export const SEARCH_PAGE_SIZE = 20
export const SEARCH_PAGE_TTL_MS = 10 * 60 * 1000
export const SEARCH_PAGE_LIMIT = 50

export type SearchHit = {commit: string; path: string; line: number; preview: string}

export type SearchPageRecord = {
  repoId: string
  gitUrl: string
  branch: string
  taskId: string
  query: string
  /** 已按「同文件优先」排好序的全量窗口，页令牌只做不可变切片。 */
  hits: SearchHit[]
  /** 本页起始位置。派生下一页时不修改本对象。 */
  offset: number
  truncatedByNode: boolean
}

export type SearchPageSlice = {
  record: SearchPageRecord
  hits: SearchHit[]
  remaining: number
  nextCursor?: string
  truncatedByNode: boolean
}

/**
 * 检索结果分页缓存。
 *
 * 页令牌自带 offset 快照，翻页只派生新令牌、不推进共享游标，
 * 因此同一个令牌被并发取用也不会互相影响。
 */
export class SearchPageStore {
  private entries = new Map<string, {record: SearchPageRecord; expiresAt: number}>()
  private ttlMs: number
  private limit: number
  private now: () => number

  constructor(ttlMs = SEARCH_PAGE_TTL_MS, limit = SEARCH_PAGE_LIMIT, now: () => number = Date.now) {
    this.ttlMs = ttlMs
    this.limit = limit
    this.now = now
  }

  create(record: SearchPageRecord): string {
    this.sweep()
    while (this.entries.size >= this.limit) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) break
      this.entries.delete(oldest)
    }
    const cursor = `q_${randomBytes(4).toString('hex')}`
    this.entries.set(cursor, {record: {...record}, expiresAt: this.now() + this.ttlMs})
    return cursor
  }

  /** 读取一页；有剩余时派生下一页令牌（只新增、不修改当前令牌）。 */
  read(cursor: unknown): SearchPageSlice | undefined {
    if (typeof cursor !== 'string' || !cursor) return undefined
    const entry = this.entries.get(cursor)
    if (!entry) return undefined
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(cursor)
      return undefined
    }
    const {record} = entry
    const start = Math.max(0, record.offset)
    const hits = record.hits.slice(start, start + SEARCH_PAGE_SIZE)
    if (!hits.length) return undefined
    const nextOffset = start + hits.length
    const remaining = Math.max(0, record.hits.length - nextOffset)
    const nextCursor = remaining > 0
      ? this.create({...record, offset: nextOffset})
      : undefined
    return {record, hits, remaining, ...(nextCursor ? {nextCursor} : {}), truncatedByNode: record.truncatedByNode}
  }

  size(): number {
    this.sweep()
    return this.entries.size
  }

  private sweep(): void {
    for (const [cursor, entry] of this.entries) {
      if (entry.expiresAt <= this.now()) this.entries.delete(cursor)
    }
  }
}

import { randomBytes } from 'node:crypto'
import {PAGE_LIMIT, PAGE_SIZE, PAGE_TTL_MS} from './limits.ts'
import {TtlMap} from './ttl-map.ts'

export const SEARCH_PAGE_SIZE = PAGE_SIZE
export const SEARCH_PAGE_TTL_MS = PAGE_TTL_MS
export const SEARCH_PAGE_LIMIT = PAGE_LIMIT

export type SearchHit = {commit: string; path: string; line: number; preview: string}

export type SearchPageRecord = {
  repoId: string
  gitUrl: string
  branch: string
  taskId: string
  query: string
  /** 节点这一窗口返回的原始命中数（含被跳过的坏命中）。 */
  total: number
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

type PageEntry = {record: SearchPageRecord; next?: string}

/**
 * 检索结果分页缓存。
 *
 * 页令牌自带 offset 快照，翻页只派生新令牌、不推进共享游标，
 * 因此同一个令牌被并发取用也不会互相影响。
 */
export class SearchPageStore {
  private entries: TtlMap<PageEntry>

  constructor(ttlMs = SEARCH_PAGE_TTL_MS, limit = SEARCH_PAGE_LIMIT, now: () => number = Date.now) {
    this.entries = new TtlMap(ttlMs, limit, now)
  }

  create(record: SearchPageRecord): string {
    const cursor = `q_${randomBytes(4).toString('hex')}`
    this.entries.put(cursor, {record: {...record}})
    return cursor
  }

  /** 读取一页；有剩余时派生下一页令牌（第一次派生后固定，重复读取不会再生新令牌）。 */
  read(cursor: unknown): SearchPageSlice | undefined {
    if (typeof cursor !== 'string' || !cursor) return undefined
    // get 会前移该条目并返回存储对象本身，next 派生后写回同一条目。
    const entry = this.entries.get(cursor)
    if (!entry) return undefined
    const {record} = entry
    const start = Math.max(0, record.offset)
    const hits = record.hits.slice(start, start + SEARCH_PAGE_SIZE)
    if (!hits.length) return undefined
    const nextOffset = start + hits.length
    const remaining = Math.max(0, record.hits.length - nextOffset)
    if (remaining > 0 && entry.next === undefined) {
      entry.next = this.create({...record, offset: nextOffset})
    }
    const nextCursor = remaining > 0 ? entry.next : undefined
    return {record, hits, remaining, ...(nextCursor ? {nextCursor} : {}), truncatedByNode: record.truncatedByNode}
  }

  /** 节点地址变更后页令牌整体作废：旧记录里的 repoId 不能带出新 ref。 */
  clear(): void {
    this.entries.clear()
  }

  size(): number {
    return this.entries.size()
  }
}

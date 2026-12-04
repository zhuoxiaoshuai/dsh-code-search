import { randomBytes } from 'node:crypto'

export const RESULT_TTL_MS = 30 * 60 * 1000
export const RESULT_LIMIT = 500

/** 一次命中的定位信息：ref 打开源码时不再让模型回传 commit、path。 */
export type ResultRecord = {
  repoId: string
  gitUrl: string
  branch: string
  commit: string
  path: string
  line: number
  /** 命中所属任务；后续用 ref 打开时沿用，避免证据被拆到新任务。 */
  taskId: string
}

/** 搜索结果按引用缓存，带 TTL 和容量上限，避免长期运行后无限增长。 */
export class ResultStore {
  private entries = new Map<string, {record: ResultRecord; expiresAt: number}>()
  private ttlMs: number
  private limit: number
  private now: () => number

  constructor(ttlMs = RESULT_TTL_MS, limit = RESULT_LIMIT, now: () => number = Date.now) {
    this.ttlMs = ttlMs
    this.limit = limit
    this.now = now
  }

  put(record: ResultRecord): string {
    this.sweep()
    while (this.entries.size >= this.limit) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) break
      this.entries.delete(oldest)
    }
    const ref = `f_${randomBytes(4).toString('hex')}`
    this.entries.set(ref, {record: {...record}, expiresAt: this.now() + this.ttlMs})
    return ref
  }

  read(ref: unknown): ResultRecord | undefined {
    if (typeof ref !== 'string' || !ref) return undefined
    const entry = this.entries.get(ref)
    if (!entry) return undefined
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(ref)
      return undefined
    }
    return {...entry.record}
  }

  size(): number {
    this.sweep()
    return this.entries.size
  }

  private sweep(): void {
    for (const [ref, entry] of this.entries) {
      if (entry.expiresAt <= this.now()) this.entries.delete(ref)
    }
  }
}

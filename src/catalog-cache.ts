/**
 * 节点接口短缓存：/repos、/branches 在一次对话里会被反复请求，
 * 60 秒内复用同一次结果，既省节点开销，也避免并发时重复打同一个接口。
 *
 * 只缓存成功结果；失败与 undefined 一律不缓存，调用方照常拿到错误。
 */
export const CATALOG_TTL_MS = 60_000
export const CATALOG_LIMIT = 64

type Entry = {value?: unknown; pending?: Promise<unknown>; expiresAt: number}

export class CatalogCache {
  private entries = new Map<string, Entry>()
  private ttlMs: number
  private limit: number
  private now: () => number
  private hits = 0
  private misses = 0

  constructor(ttlMs = CATALOG_TTL_MS, limit = CATALOG_LIMIT, now: () => number = Date.now) {
    this.ttlMs = ttlMs
    this.limit = limit
    this.now = now
  }

  /** 命中则直接返回；未命中由 produce 拉取，并发未命中共享同一次请求。 */
  async get<T>(key: string, produce: () => Promise<T | undefined>): Promise<T | undefined> {
    const entry = this.entries.get(key)
    if (entry?.pending) {
      this.misses += 1
      return entry.pending as Promise<T | undefined>
    }
    if (entry && entry.expiresAt > this.now()) {
      this.hits += 1
      // 读命中即视为最近使用，避免被容量限制挤掉常用键。
      this.entries.delete(key)
      this.entries.set(key, entry)
      return entry.value as T
    }
    if (entry) this.entries.delete(key)
    this.misses += 1
    const pending = produce()
      .then(value => {
        if (value === undefined) this.entries.delete(key)
        else this.remember(key, value)
        return value
      })
      .catch(error => {
        this.entries.delete(key)
        throw error
      })
    this.trim()
    this.entries.set(key, {pending, expiresAt: this.now() + this.ttlMs})
    return pending
  }

  stats(): {hit: number; miss: number; size: number} {
    this.sweep()
    return {hit: this.hits, miss: this.misses, size: this.entries.size}
  }

  /** 整体作废：节点地址变更后旧条目的 repoId/gitUrl 在新节点上没有意义。 */
  clear(): void {
    this.entries.clear()
  }

  private remember(key: string, value: unknown): void {
    this.trim()
    this.entries.set(key, {value, expiresAt: this.now() + this.ttlMs})
  }

  private trim(): void {
    this.sweep()
    while (this.entries.size >= this.limit) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) break
      this.entries.delete(oldest)
    }
  }

  private sweep(): void {
    for (const [key, entry] of this.entries) {
      if (!entry.pending && entry.expiresAt <= this.now()) this.entries.delete(key)
    }
  }
}

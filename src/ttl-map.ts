/**
 * 带 TTL 与容量上限的 Map：ticket、ref、页令牌三处共用一份实现。
 *
 * 读命中即「最近使用」（前移到插入序末尾），容量满时淘汰最久未用的一条。
 * `get` 返回的是存储对象的引用，调用方要复制再返回就自己复制。
 */
export class TtlMap<V> {
  private entries = new Map<string, {value: V; expiresAt: number}>()
  private ttlMs: number
  private limit: number
  private now: () => number

  constructor(ttlMs: number, limit: number, now: () => number = Date.now) {
    this.ttlMs = ttlMs
    this.limit = limit
    this.now = now
  }

  put(key: string, value: V): void {
    this.prune()
    this.entries.delete(key)
    while (this.entries.size >= this.limit) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) break
      this.entries.delete(oldest)
    }
    this.entries.set(key, {value, expiresAt: this.now() + this.ttlMs})
  }

  get(key: string): V | undefined {
    const entry = this.entries.get(key)
    if (!entry) return undefined
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key)
      return undefined
    }
    // 读取即视为最近使用，避免活跃条目被先进先出挤掉。
    this.entries.delete(key)
    this.entries.set(key, entry)
    return entry.value
  }

  delete(key: string): void {
    this.entries.delete(key)
  }

  size(): number {
    this.prune()
    return this.entries.size
  }

  prune(): void {
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= this.now()) this.entries.delete(key)
    }
  }
}

/** 无 TTL 的容量控制：写入即成为最近使用，满则淘汰最久未用的一条。 */
export function putCapped(map: Map<string, string>, key: string, value: string, limit: number): void {
  map.delete(key)
  while (map.size >= limit) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
  map.set(key, value)
}

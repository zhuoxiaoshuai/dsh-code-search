/**
 * 带 TTL 与容量上限的 Map：ticket、ref、页令牌、待确认卡片共用一份实现。
 *
 * 读命中默认即「最近使用」（前移到插入序末尾），容量满时淘汰最久未用的一条。
 * `get` 返回的是存储对象的引用，调用方要复制再返回就自己复制。
 *
 * 两个可选能力给「按创建时间过期、读不改淘汰顺序」的调用方（待确认卡片）：
 * `put` 可指定到期时间，`replace` 原地换值且不延长 TTL，`get({touch:false})` 不前移。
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

  put(key: string, value: V, expiresAt?: number): void {
    this.prune()
    this.entries.delete(key)
    while (this.entries.size >= this.limit) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) break
      this.entries.delete(oldest)
    }
    this.entries.set(key, {value, expiresAt: expiresAt ?? this.now() + this.ttlMs})
  }

  /** 原地换值：保留插入顺序与到期时间；键不存在或已过期返回 false。 */
  replace(key: string, value: V): boolean {
    const entry = this.entries.get(key)
    if (!entry) return false
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key)
      return false
    }
    this.entries.set(key, {value, expiresAt: entry.expiresAt})
    return true
  }

  get(key: string, options: {touch?: boolean} = {}): V | undefined {
    const entry = this.entries.get(key)
    if (!entry) return undefined
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key)
      return undefined
    }
    if (options.touch !== false) {
      // 读取即视为最近使用，避免活跃条目被先进先出挤掉。
      this.entries.delete(key)
      this.entries.set(key, entry)
    }
    return entry.value
  }

  delete(key: string): void {
    this.entries.delete(key)
  }

  /** 整体作废：节点地址变更等「基线已换」的场景，条目不能再沿用。 */
  clear(): void {
    this.entries.clear()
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

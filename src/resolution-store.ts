/**
 * 待确认候选的短期存储：只装状态，不参与打分。
 *
 * 到期时间按创建时刻算，更新候选不续命；读取不前移淘汰顺序。
 */
import { randomBytes } from 'node:crypto'
import { RESOLUTION_LIMIT, RESOLUTION_TTL_MS } from './limits.ts'
import type { RankedBranch, RankedRepo } from './rank.ts'
import { TtlMap } from './ttl-map.ts'

export type Resolution = {
  stage: 'repo' | 'branch'
  intent: string
  createdAt: number
  repoCandidates: RankedRepo[]
  branchCandidates: RankedBranch[]
  repo?: RankedRepo
  branchHint?: string
  /** 服务端报告的分支总数，用于判断本地窗口是否完整。 */
  branchTotal?: number
}

export type ResolutionInput = Omit<Resolution, 'createdAt'>

/** 短期保存“待确认”的候选，避免把仓库/分支明细塞回模型上下文。 */
export class ResolutionStore {
  private entries: TtlMap<Resolution>
  private ttlMs: number
  private now: () => number

  constructor(ttlMs = RESOLUTION_TTL_MS, limit = RESOLUTION_LIMIT, now: () => number = Date.now) {
    this.ttlMs = ttlMs
    this.now = now
    this.entries = new TtlMap(ttlMs, limit, now)
  }

  create(value: ResolutionInput): {id: string; resolution: Resolution} {
    const id = `r_${randomBytes(6).toString('hex')}`
    const createdAt = this.now()
    const resolution = {...value, createdAt}
    // 到期时间按创建时刻算：更新候选不能顺带续命，否则一张卡可以被无限沿用。
    this.entries.put(id, resolution, createdAt + this.ttlMs)
    return {id, resolution}
  }

  get(id: string): Resolution | undefined {
    // 读不改变淘汰顺序：卡片按创建顺序过期，和 0.6.x 行为一致。
    return this.entries.get(id, {touch: false})
  }

  update(id: string, value: ResolutionInput): Resolution | undefined {
    const entry = this.get(id)
    if (!entry) return undefined
    const next = {...value, createdAt: entry.createdAt}
    return this.entries.replace(id, next) ? next : undefined
  }

  /** 节点地址变更后待确认卡片全部作废：候选仓库来自旧节点。 */
  clear(): void {
    this.entries.clear()
  }

  size(): number {
    return this.entries.size()
  }
}

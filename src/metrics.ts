/**
 * 极简运行计数：只回答「这段时间调用成功/失败各多少、失败原因前几位是谁」。
 *
 * 不引入指标库、不做导出：进程内计数 + `code_server stats:true` 回显，够排查用。
 * 所有键都做白名单/上限，避免异常输入把内存撑大。
 */
import type { Status } from './status.ts'

const KNOWN_STATUS: Status[] = [
  'ready', 'ok', 'indexing', 'need_repo', 'need_branch',
  'unknown', 'invalid', 'expired', 'not_found', 'denied',
  'unavailable', 'error', 'aborted',
]
const MAX_REASON_KEYS = 40

export type MetricsSnapshot = {
  since: string
  calls: number
  status: Record<string, number>
  reasons: Record<string, number>
  cache: {hit: number; miss: number}
}

export class Metrics {
  private startedAt = new Date().toISOString()
  private calls = 0
  private status: Record<string, number> = {}
  private reasons: Record<string, number> = {}
  private cacheHit = 0
  private cacheMiss = 0

  /** 记录一次回包；只数已知状态，未知状态统一记 unknown。 */
  record(status: unknown, reason?: unknown): void {
    this.calls += 1
    const key = typeof status === 'string' && (KNOWN_STATUS as string[]).includes(status) ? status : 'unknown'
    this.status[key] = (this.status[key] ?? 0) + 1
    if (typeof reason === 'string' && reason.trim()) this.bump(reason.trim(), 1)
  }

  cache(hit: boolean): void {
    if (hit) this.cacheHit += 1
    else this.cacheMiss += 1
  }

  snapshot(): MetricsSnapshot {
    return {
      since: this.startedAt,
      calls: this.calls,
      status: {...this.status},
      reasons: {...this.reasons},
      cache: {hit: this.cacheHit, miss: this.cacheMiss},
    }
  }

  private bump(reason: string, delta: number): void {
    const present = Object.hasOwn(this.reasons, reason)
    // 原因种类可能来自节点自定义的错误码：超过上限就不再新增键，只累加已有键。
    if (!present && Object.keys(this.reasons).length >= MAX_REASON_KEYS) return
    this.reasons[reason] = (this.reasons[reason] ?? 0) + delta
  }
}

/**
 * 一次工具调用的总预算。
 *
 * 单次节点请求各有 120 秒上限，但一条 `code` 调用可能串行发起两次
 * `/repos`（keyword 查询 + 全量兜底），叠加后超过宿主 130 秒预算，
 * 调用方只会拿到 `aborted`，看不到 `TIMEOUT` 或结构化原因。
 *
 * 这里给整次 `execute` 一个 120 秒的截止时间（宿主预算再留 10 秒收尾）：
 * 每次请求取 `min(自身预算, 剩余预算)`，余额不足 1 秒时不再发请求，
 * 直接回可重试的结构化原因。
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { toolTimeoutMs, searchTimeoutMs } from './core.ts'
import { DiagnosticError, diagnostic } from './diagnostics.ts'

/** 宿主中止前留给插件收尾的余量。 */
export const TOOL_BUDGET_RESERVE_MS = 10_000
/** 一次 `execute` 内所有节点请求共享的预算。 */
export const EXECUTION_BUDGET_MS = toolTimeoutMs - TOOL_BUDGET_RESERVE_MS
/** 低于这个余额再发请求只会被截断，不如当场说明。 */
export const MIN_REQUEST_MS = 1_000

export class ExecutionBudget {
  private endsAt: number
  private now: () => number

  constructor(ms = EXECUTION_BUDGET_MS, now: () => number = Date.now) {
    this.now = now
    this.endsAt = now() + ms
  }

  remaining(at?: number): number {
    return this.endsAt - (at ?? this.now())
  }

  /** 本次请求可用时长；余额不足时抛 BUDGET_EXHAUSTED，不发起请求。 */
  timeoutFor(wanted: number, at?: number): number {
    const remaining = this.remaining(at)
    if (remaining < MIN_REQUEST_MS) {
      throw new DiagnosticError(diagnostic('BUDGET_EXHAUSTED', 'BUDGET_EXHAUSTED', 'dsh'))
    }
    return Math.max(MIN_REQUEST_MS, Math.min(wanted, remaining))
  }
}

/**
 * 预算按调用链隐式传递：节点请求的调用点（catalog / search-flow / open-flow）
 * 不需要新增参数，单测直接调 CodeTool 时没有 store，行为与 0.7.2 完全一致。
 */
const storage = new AsyncLocalStorage<ExecutionBudget>()

export function withBudget<T>(budget: ExecutionBudget, run: () => Promise<T>): Promise<T> {
  return storage.run(budget, run)
}

/** 有预算时收敛到剩余时间；没有预算按调用方原值。 */
export function budgetedTimeout(wanted: number = searchTimeoutMs): number {
  const budget = storage.getStore()
  return budget ? budget.timeoutFor(wanted) : wanted
}

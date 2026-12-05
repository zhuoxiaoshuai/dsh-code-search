/**
 * 参数与证据的纯校验函数：没有状态、不依赖会话，三条流程共用。
 *
 * 拆出来是为了让 code-tool / search-flow / open-flow 共用同一套判定，
 * 而不是各自复制一份 `positiveLine`。
 */

export function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export function clip(value: string, limit: number): string {
  const chars = [...value]
  return chars.length > limit ? `${chars.slice(0, limit).join('')}…` : value
}

/** 未知异常只暴露异常类型，帮助定位，不暴露消息或业务错误码。 */
export function causeType(error: unknown): string {
  const name = (error as {name?: unknown} | undefined)?.name
  return typeof name === 'string' && /^[A-Za-z][A-Za-z0-9_.]{0,39}$/.test(name) ? name : 'Error'
}

/** 固定版本只接受完整 Git 提交号；短哈希、HEAD、unknown 都不能作为证据。 */
export const FIXED_COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i

export function fixedCommit(value: unknown): string {
  return typeof value === 'string' && FIXED_COMMIT.test(value) ? value : ''
}

/** 行号必须是安全正整数，避免把缺失行号伪装成第 1 行或溢出到无意义区间。 */
export function positiveLine(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 ? value : undefined
}

export function bound(value: unknown, fallback: number, max: number): number | undefined {
  if (value === undefined) return fallback
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max ? value : undefined
}

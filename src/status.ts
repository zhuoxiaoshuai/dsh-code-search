/**
 * 状态与原因的唯一来源。
 *
 * 所有工具回包的 `status` 都从这里取，`presentation` 的标题与 `metrics` 的计数
 * 也读同一张表，避免新增状态时「代码里有、卡片上没有」或「计数里被记成 unknown」。
 */

/** 对外状态词表：新增状态必须同时补标签、补计数口径、改 contracts 断言。 */
export const STATUSES = [
  'ready', 'ok', 'indexing',
  'need_repo', 'need_branch',
  'unknown', 'invalid', 'expired', 'not_found', 'denied',
  'unavailable', 'error', 'aborted',
] as const

export type Status = typeof STATUSES[number]

export const STATUS_LABELS: Record<Status, string> = {
  ready: '已定位仓库',
  ok: '已打开文件',
  indexing: '索引构建中',
  need_repo: '需要选择仓库',
  need_branch: '需要选择分支',
  unknown: '未匹配到结果',
  invalid: '参数无效',
  expired: '引用已过期',
  not_found: '节点无仓库',
  denied: '未获批准',
  unavailable: '节点不可用',
  error: '失败',
  aborted: '已取消',
}

/**
 * 只有传输层失败或节点进程不可达才算「节点不可用」。
 * 节点有响应但报错（SERVICE_FAULT / HTTP_ERROR）不在其中，否则会把
 * 一次服务端 500 升级成整条搜索链路绕道。BUDGET_EXHAUSTED 同理：
 * 它是插件自己的时限，留在 `error`，也不允许导向备用网关。
 */
export const TRANSPORT_REASONS = new Set([
  'DNS_FAILED', 'CONNECTION_REFUSED', 'NETWORK_UNREACHABLE', 'CONNECTION_RESET', 'TIMEOUT',
  'TLS_FAILED', 'TLS_UNTRUSTED', 'TLS_EXPIRED', 'TLS_HOSTNAME', 'TLS_CA_UNAVAILABLE',
  'INVALID_RESPONSE', 'ZOEKT_UNAVAILABLE', 'DEPENDENCY_UNAVAILABLE',
])

export function isTransportReason(reason: string): boolean {
  return TRANSPORT_REASONS.has(reason)
}

/** 传输失败或根本没配节点时，才允许把用户导向备用代码网关。 */
export function allowsGatewayFallback(reason: string): boolean {
  return reason === 'NOT_CONFIGURED' || TRANSPORT_REASONS.has(reason)
}

/** 原因 → 对外状态。 */
export function statusOf(reason: string): Status {
  if (reason === 'ABORTED') return 'aborted'
  if (reason === 'NOT_CONFIGURED') return 'error'
  // 卡片/令牌过期是「需要重新走一次」，不是服务故障，单独成一类。
  if (reason === 'RESOLUTION_EXPIRED') return 'expired'
  if (TRANSPORT_REASONS.has(reason)) return 'unavailable'
  return 'error'
}

/** 未知或别名状态回退成原始串，宁可暴露也不吞掉。 */
export function statusLabel(status: unknown): string {
  const key = typeof status === 'string' ? status : ''
  return (STATUS_LABELS as Record<string, string>)[key] ?? key
}

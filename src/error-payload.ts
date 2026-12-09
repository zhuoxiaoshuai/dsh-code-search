/**
 * 失败回包的唯一投影：`code` / `code_server` / `code_alias` 共用。
 *
 * 这里只做「Diagnostic → 模型可见形状」的映射，不报告日志：谁来上报由决定外露的那一层负责，
 * 保证同一次失败只落一条 WARN（节点层只留 INFO 遥测）。
 */
import type { Diagnostic } from './diagnostics.ts'
import { allowsGatewayFallback, statusOf } from './status.ts'
import { causeType } from './values.ts'

const GATEWAY_FALLBACK = '没有可用节点时，先用 dsh_hub_project_list 取 project_id，再用 dsh_hub_project_get_context 取仓库，最后走 dsh_hub_code_search / dsh_hub_code_open。'

type ErrorPayloadOptions = {
  /** 只在 `unavailable` 时带出，保持与历史回包一致。 */
  nodeUrl?: string
  /** 是否允许给出备用网关退路；`code_server` / `code_alias` 不给。 */
  gateway?: boolean
  /** 原始异常；只有 `UNKNOWN` 时用它暴露异常类型。 */
  error?: unknown
}

/**
 * 对外失败回包。`reason` / `retryable` 只在取消时出现：其它失败只要 `status` + `why` + `next`，
 * 模型按 status 判别，原因码由 requestId 交给服务端。
 */
export function errorPayloadOf(d: Diagnostic, options: ErrorPayloadOptions = {}): Record<string, unknown> {
  const status = statusOf(d.reason)
  const fallback = (options.gateway !== false) && allowsGatewayFallback(d.reason)
  return {
    status,
    ...(status === 'unavailable' && options.nodeUrl ? {nodeUrl: options.nodeUrl} : {}),
    why: d.message,
    ...(status === 'aborted' ? {reason: d.reason, retryable: d.retryable} : {}),
    next: fallback ? `${d.suggestion} ${GATEWAY_FALLBACK}` : d.suggestion,
    requestId: d.requestId,
    ...(d.reason === 'UNKNOWN' && options.error !== undefined ? {causeType: causeType(options.error)} : {}),
    ...(d.detail ? {detail: d.detail} : {}),
  }
}

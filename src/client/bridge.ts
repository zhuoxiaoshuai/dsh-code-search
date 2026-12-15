import { requestJson } from 'dsh-plugin-kit/http'
import { isBridgeResponse, type BridgeResponse } from './contracts.ts'

export const TOOL_BRIDGE_PATH = '/plugins/code-search/tool'
export const TOOL_BRIDGE_TIMEOUT_MS = 140_000

export type BridgeTool = 'code' | 'code_server' | 'code_alias'

export async function callBridge(
  name: BridgeTool,
  args: Record<string, unknown>,
  signal: AbortSignal,
): Promise<BridgeResponse> {
  return await requestJson<BridgeResponse>(TOOL_BRIDGE_PATH, {
    method: 'POST',
    body: {name, args},
    signal,
    timeoutMs: TOOL_BRIDGE_TIMEOUT_MS,
    validate: isBridgeResponse,
  })
}

import type { BridgeResponse } from '../contracts.ts'

export interface CallLogEntry {
  id: number
  at: string
  tool: string
  args: unknown
  ok: boolean
  ms: number
  status?: string
  error?: string
  response: BridgeResponse
}

export const MAX_CALL_LOGS = 80

export function appendCallLog(
  logs: CallLogEntry[],
  entry: CallLogEntry,
): CallLogEntry[] {
  return [...logs, entry].slice(-MAX_CALL_LOGS)
}

export function nextLogId(logs: CallLogEntry[]): number {
  return (logs.at(-1)?.id ?? 0) + 1
}

export function logTime(date = new Date()): string {
  return date.toLocaleTimeString('zh-CN', {hour12: false})
}

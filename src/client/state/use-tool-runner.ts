import { useCallback, useState } from 'react'
import { usePageRequestScope } from 'dsh-plugin-kit/http'
import { callBridge, type BridgeTool } from '../bridge.ts'
import { asCodeResult, type BridgeResponse } from '../contracts.ts'
import { appendCallLog, logTime, nextLogId, type CallLogEntry } from './call-log.ts'

export interface ToolRunner {
  logs: CallLogEntry[]
  call(name: BridgeTool, args: Record<string, unknown>): Promise<BridgeResponse>
  clearLogs(): void
}

export function useToolRunner(conversationId: string, tabId: string): ToolRunner {
  const scope = usePageRequestScope(`${conversationId}:${tabId}`)
  const [logs, setLogs] = useState<CallLogEntry[]>([])

  const call = useCallback(async (name: BridgeTool, args: Record<string, unknown>) => {
    let response: BridgeResponse | undefined
    try {
      await scope.run(
        signal => callBridge(name, args, signal),
        value => {
          response = value
        },
      )
    } catch (error) {
      throw error instanceof Error ? error : new Error(String(error))
    }
    if (!response) throw new Error('请求被新的操作取代。')
    const completed: BridgeResponse = response
    const result = asCodeResult(completed.result)
    setLogs(current => appendCallLog(current, {
      id: nextLogId(current),
      at: logTime(),
      tool: name,
      args,
      ok: completed.ok,
      ms: completed.ms,
      status: result?.status,
      error: completed.error?.message,
      response: completed,
    }))
    return completed
  }, [scope])

  const clearLogs = useCallback(() => setLogs([]), [])
  return {logs, call, clearLogs}
}

/**
 * 通用工具桥：页面只通过这里执行 DSH 已注册工具。
 *
 * 这里刻意不提供按业务拆分的 API；页面把 code / code_server / code_alias
 * 的参数原样传进来，工具本身仍然是唯一的校验与执行入口。
 *
 * 路由直接挂在 webServer 上，不经过 kit 的 registerJsonRoute：桌面端的
 * dsh-app 请求没有普通 HTTP socket，kit 里的 connection.admit 会在进入
 * handler 前抛错。webServer 自己已经完成了 webserver/authorize 准入。
 */
import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'

const TOOL_NAMES = new Set(['code', 'code_server', 'code_alias'])
const MAX_BODY_BYTES = 64 * 1024
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024
const BODY_TIMEOUT_MS = 30_000

export interface ToolBridgeBody {
  name: 'code' | 'code_server' | 'code_alias'
  args: Record<string, unknown>
}

interface ToolExecutionLike {
  isError: boolean
  value?: unknown
  content?: readonly { type?: string; text?: string }[]
  error?: { message?: string; code?: string; name?: string }
}

interface ToolBatchLike {
  results: readonly { result: ToolExecutionLike }[]
}

interface ToolBridgeContext {
  tools: {
    execute(input: {
      calls: readonly { type: 'tool-call'; id: string; name: string; arguments: string }[]
      signal: AbortSignal
      maxParallelToolCalls?: number
    }): Promise<ToolBatchLike>
  }
  webServer: {
    register(route: {
      kind: 'exact'
      path: string
      auth?: 'required' | 'anonymous' | 'deny'
      handler(req: IncomingMessage, res: ServerResponse, peer?: unknown): void | Promise<void>
    }): () => void
  }
  effect?: (callback: () => unknown, label?: string) => void
  logger?: { info(line: string): void; warn(line: string): void; error(line: string): void }
}

class BridgeRequestError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function isToolBridgeBody(value: unknown): value is ToolBridgeBody {
  if (!isObject(value)) return false
  if (typeof value.name !== 'string' || !TOOL_NAMES.has(value.name)) return false
  return isObject(value.args)
}

function textOf(result: ToolExecutionLike): string {
  if (typeof result.value === 'string') return result.value
  const text = result.content?.find(item => item.type === 'text' && typeof item.text === 'string')
  if (text?.text) return text.text
  try {
    return JSON.stringify(result.value ?? {})
  } catch {
    return ''
  }
}

function parseToolResult(result: ToolExecutionLike): unknown {
  const raw = textOf(result)
  try {
    return JSON.parse(raw)
  } catch {
    return { status: 'error', why: '工具回包不是 JSON', raw }
  }
}

function writeJson(res: ServerResponse, status: number, value: unknown): void {
  if (res.destroyed || res.writableEnded) return
  const encoded = JSON.stringify(value)
  if (Buffer.byteLength(encoded) > MAX_RESPONSE_BYTES) {
    res.writeHead(413, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    res.end(JSON.stringify({error: {code: 'response-too-large', message: '响应过大。'}}))
    return
  }
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(encoded)
}

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    let settled = false
    const timer = setTimeout(() => {
      finish(new BridgeRequestError(408, 'body-timeout', '读取请求体超时。'))
    }, BODY_TIMEOUT_MS)
    const cleanup = () => {
      clearTimeout(timer)
      req.off('data', onData)
      req.off('end', onEnd)
      req.off('aborted', onAborted)
      req.off('error', onError)
    }
    const finish = (error?: Error, value?: unknown) => {
      if (settled) return
      settled = true
      cleanup()
      if (error) reject(error)
      else resolve(value)
    }
    const onData = (chunk: Buffer) => {
      total += chunk.length
      if (total > MAX_BODY_BYTES) {
        finish(new BridgeRequestError(413, 'body-too-large', '请求体过大。'))
        return
      }
      chunks.push(chunk)
    }
    const onEnd = () => {
      const text = Buffer.concat(chunks).toString('utf8')
      if (!text) {
        finish(undefined, {})
        return
      }
      try {
        finish(undefined, JSON.parse(text))
      } catch {
        finish(new BridgeRequestError(400, 'invalid-json', '请求不是有效 JSON。'))
      }
    }
    const onAborted = () => finish(new BridgeRequestError(499, 'aborted', '请求已取消。'))
    const onError = (error: Error) => finish(error)
    req.on('data', onData)
    req.on('end', onEnd)
    req.on('aborted', onAborted)
    req.on('error', onError)
  })
}

async function executeTool(
  ctx: ToolBridgeContext,
  body: ToolBridgeBody,
  signal: AbortSignal,
): Promise<{ok: boolean; tool: string; ms: number; result?: unknown; error?: unknown}> {
  const started = Date.now()
  try {
    const call = {
      type: 'tool-call' as const,
      id: `bridge-${randomUUID()}`,
      name: body.name,
      arguments: JSON.stringify(body.args),
    }
    const batch = await ctx.tools.execute({
      calls: [call],
      signal,
      maxParallelToolCalls: 1,
    })
    const result = batch.results[0]?.result
    if (!result) {
      return {
        ok: false,
        tool: body.name,
        ms: Date.now() - started,
        error: {code: 'NO_RESULT', message: '工具没有返回结果。'},
      }
    }
    if (result.isError) {
      return {
        ok: false,
        tool: body.name,
        ms: Date.now() - started,
        error: {
          code: result.error?.code ?? 'TOOL_ERROR',
          message: result.error?.message ?? '工具执行失败。',
        },
      }
    }
    return {
      ok: true,
      tool: body.name,
      ms: Date.now() - started,
      result: parseToolResult(result),
    }
  } catch (error) {
    return {
      ok: false,
      tool: body.name,
      ms: Date.now() - started,
      error: {
        code: 'BRIDGE_EXCEPTION',
        message: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      },
    }
  }
}

/**
 * 在已有 webServer 的上下文里注册唯一路由。
 * 调用点负责只在 web 宿主装配时调用，headless 仍然只有三个工具。
 */
export function registerToolBridge(rawContext: unknown): void {
  const ctx = rawContext as ToolBridgeContext
  const path = '/plugins/code-search/tool'
  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    const requestId = randomUUID()
    if (req.method !== 'POST') {
      writeJson(res, 405, {error: {code: 'method', message: '仅支持 POST。'}})
      return
    }
    const controller = new AbortController()
    const abort = () => controller.abort()
    req.once('aborted', abort)
    res.once('close', abort)
    try {
      const body = await readBody(req)
      if (!isToolBridgeBody(body)) {
        throw new BridgeRequestError(400, 'invalid-input', '请求结构无效。')
      }
      const result = await executeTool(ctx, body, controller.signal)
      writeJson(res, 200, result)
    } catch (error) {
      if (error instanceof BridgeRequestError) {
        writeJson(res, error.status, {error: {code: error.code, message: error.message, requestId}})
        return
      }
      const message = error instanceof Error ? error.message : String(error)
      ctx.logger?.warn(JSON.stringify({
        time: new Date().toISOString(),
        level: 'WARN',
        component: 'dsh-code-search',
        event: 'tool-bridge-failed',
        requestId,
        why: message,
      }))
      writeJson(res, 500, {
        error: {
          code: 'internal',
          message: '服务暂时不可用。',
          details: message,
          requestId,
        },
      })
    } finally {
      req.off('aborted', abort)
      res.off('close', abort)
    }
  }
  const route = {kind: 'exact' as const, path, auth: 'required' as const, handler}
  if (ctx.effect) ctx.effect(() => ctx.webServer.register(route), 'dsh-code-search: tool bridge')
  else ctx.webServer.register(route)
}

import http from 'node:http'
import https from 'node:https'
import { canonicalizeNodeUrl, nodeRequestUrl } from './gateway-url.ts'
import { DiagnosticError, diagnostic, describe, fromWire, requestId, report, throwIfAborted } from './diagnostics.ts'

export const searchTimeoutMs = 65_000
/** 同步索引是有界操作：超时就交给 indexing 状态，不能让一次工具调用挂半小时。 */
export const syncTimeoutMs = 90_000

function timedOut(): Error {
  return Object.assign(new Error('timeout'), {name: 'TimeoutError'})
}

function postJson(url: URL, body: string, traceId: string, timeoutMs: number, tlsVerify: boolean, callerSignal?: AbortSignal): Promise<{status: number; text: string}> {
  if (callerSignal?.aborted) return Promise.reject(Object.assign(new Error('aborted'), {name: 'AbortError', cause: callerSignal.reason}))
  return new Promise((resolve, reject) => {
    const timeoutSignal = AbortSignal.timeout(timeoutMs)
    const signal = callerSignal ? AbortSignal.any([callerSignal, timeoutSignal]) : timeoutSignal
    const payload = Buffer.from(body)
    const lib = url.protocol === 'http:' ? http : https
    const req = lib.request({
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port || (url.protocol === 'https:' ? 443 : 80),
      path: `${url.pathname}${url.search}`,
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': payload.length,
        'X-Request-ID': traceId,
      },
      rejectUnauthorized: tlsVerify,
    }, res => {
      const chunks: Buffer[] = []
      let size = 0
      res.on('data', chunk => {
        size += chunk.length
        if (size > 2 * 1024 * 1024) {
          const error = new Error('OUTPUT_LIMIT')
          req.destroy(error)
          reject(error)
          return
        }
        chunks.push(chunk)
      })
      res.on('end', () => resolve({status: res.statusCode || 0, text: Buffer.concat(chunks).toString('utf8')}))
      res.on('error', reject)
    })
    const cleanup = () => {
      timeoutSignal.removeEventListener('abort', onAbort)
      callerSignal?.removeEventListener('abort', onAbort)
    }
    const onAbort = () => {
      const error = timeoutSignal.aborted
        ? timedOut()
        : Object.assign(new Error('aborted'), {name: 'AbortError', cause: callerSignal?.reason})
      req.destroy(error)
      reject(error)
    }
    timeoutSignal.addEventListener('abort', onAbort, {once: true})
    callerSignal?.addEventListener('abort', onAbort, {once: true})
    req.on('error', error => {
      cleanup()
      reject(error)
    })
    req.on('close', cleanup)
    req.write(payload)
    req.end()
  })
}

export class SearchNode {
  private url = ''
  private log:(line:string)=>void = console.warn
  /** 默认保持历史行为（不校验证书）；strict 模式显式打开。 */
  private tlsVerify = false
  setLogger(log:(line:string)=>void): void { this.log = log }
  constructor(url: string, tlsVerify = false) {
    this.tlsVerify = tlsVerify
    if (url) this.setUrl(url)
  }
  setTlsVerify(value: boolean): void { this.tlsVerify = value }
  /** 清空地址（重置为「未配置」），不走规范化校验。 */
  clear(): void { this.url = '' }
  tlsMode(): 'verify' | 'insecure' { return this.tlsVerify ? 'verify' : 'insecure' }
  endpoint(): string { return this.url }
  setUrl(raw: string): string {
    this.url = canonicalizeNodeUrl(raw)
    return this.url
  }
  async call(path: string, input: Record<string, unknown> = {}, timeoutMs = searchTimeoutMs, traceId = requestId(), signal?: AbortSignal): Promise<Record<string, any>> {
    const started = Date.now()
    try {
      throwIfAborted(signal)
      if (!this.url) throw new Error('NOT_CONFIGURED')
      const {status, text} = await postJson(nodeRequestUrl(this.url, path), JSON.stringify(input), traceId, timeoutMs, this.tlsVerify, signal)
      let data: any
      const ok = status >= 200 && status < 300
      try {
        data = JSON.parse(text)
        if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('INVALID_RESPONSE')
      } catch (e) {
        throw new DiagnosticError(diagnostic('DEPENDENCY_UNAVAILABLE', ok ? 'INVALID_RESPONSE' : 'HTTP_ERROR', 'node', traceId, status), e)
      }
      if (data.error) throw new DiagnosticError(fromWire(data, 'node', traceId, status))
      if (!ok) throw new DiagnosticError(diagnostic('DEPENDENCY_UNAVAILABLE', 'HTTP_ERROR', 'node', traceId, status))
      return data
    } catch (e) {
      const d = describe(e, 'node', traceId)
      d.requestId = traceId
      report(this.log, new DiagnosticError(d, e), path, 'node', traceId)
      throw new DiagnosticError(d, e)
    }
    finally { try { this.log(JSON.stringify({time:new Date().toISOString(), component:'dsh-code-search', operation:path, requestId:traceId, durationMs:Date.now()-started, event:'request-finished'})) } catch { console.error(JSON.stringify({error:'LOG_UNAVAILABLE', requestId:traceId})) } }
  }
}

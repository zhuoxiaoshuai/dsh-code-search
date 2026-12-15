/**
 * 本地预览服务：只监听 127.0.0.1，不写 DSH 配置。
 *
 * 页面上的每次操作都调真实 CodeTool；演示模式和实时模式的区别只有节点调用。
 */
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { canonicalizeNodeUrl } from '../src/gateway-url.ts'
import { describe } from '../src/diagnostics.ts'
import { optionalTaskId } from '../src/task-id.ts'
import { runSelfCheck } from './selfcheck.mjs'
import {
  aliasList, aliasOp, catalogBranches, catalogRepos, createRuntime, pluginVersion, runtimeState, savedNodeUrl,
} from './runtime.mjs'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const PAGE = join(HERE, 'public', 'index.html')
const BODY_LIMIT = 2 * 1024 * 1024

let runtime = createRuntime({mode: 'demo'})

function json(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  })
  res.end(body)
}

function fail(res, status, error) {
  const diagnostic = describe(error, 'dsh')
  json(res, status, {
    ok: false,
    error: {
      reason: diagnostic.reason,
      message: diagnostic.message,
      suggestion: diagnostic.suggestion,
      requestId: diagnostic.requestId,
      detail: diagnostic.detail,
    },
  })
}

async function bodyOf(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > BODY_LIMIT) throw new Error('BODY_TOO_LARGE')
    chunks.push(chunk)
  }
  if (!chunks.length) return {}
  const text = Buffer.concat(chunks).toString('utf8')
  if (!text.trim()) return {}
  const parsed = JSON.parse(text)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('BODY_INVALID_JSON')
  return parsed
}

function statePayload() {
  return {...runtimeState(runtime), savedNodeUrl: savedNodeUrl() ?? ''}
}

function activate(input) {
  if (input.mode === 'demo') {
    runtime = createRuntime({mode: 'demo'})
    return
  }
  const url = typeof input.nodeUrl === 'string' && input.nodeUrl.trim()
    ? input.nodeUrl.trim()
    : (savedNodeUrl() ?? '')
  if (!url) throw new Error('NOT_CONFIGURED')
  const canonical = canonicalizeNodeUrl(url)
  runtime = createRuntime({
    mode: 'live',
    nodeUrl: canonical,
    tlsVerify: input.tlsVerify === true,
  })
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  try {
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      const html = readFileSync(PAGE, 'utf8')
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Length': Buffer.byteLength(html),
      })
      res.end(html)
      return
    }
    if (req.method === 'GET' && url.pathname === '/favicon.ico') {
      res.writeHead(204)
      res.end()
      return
    }
    if (req.method === 'GET' && url.pathname === '/api/state') {
      json(res, 200, {ok: true, state: statePayload()})
      return
    }
    if (req.method === 'GET' && url.pathname === '/api/repos') {
      const refresh = url.searchParams.get('refresh') === '1'
      const value = await catalogRepos(runtime, refresh)
      json(res, 200, {ok: true, ...value, nodeUrl: runtime.nodeUrl, mode: runtime.mode})
      return
    }
    if (req.method === 'GET' && url.pathname === '/api/branches') {
      const repoId = url.searchParams.get('repoId') || ''
      const gitUrl = url.searchParams.get('gitUrl') || ''
      if (!repoId || !gitUrl) {
        json(res, 400, {ok: false, error: {reason: 'INVALID_REQUEST', message: '缺少 repoId 或 gitUrl'}})
        return
      }
      const value = await catalogBranches(runtime, {
        repoId,
        gitUrl,
        keyword: url.searchParams.get('keyword') || '',
        page: Number(url.searchParams.get('page') || 1),
        pageSize: Number(url.searchParams.get('pageSize') || 10),
      })
      json(res, 200, {ok: true, ...value})
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/code') {
      const body = await bodyOf(req)
      const args = body.args
      if (!args || typeof args !== 'object' || Array.isArray(args)) {
        json(res, 400, {ok: false, error: {reason: 'INVALID_REQUEST', message: 'args 必须是对象'}})
        return
      }
      const started = Date.now()
      let taskId
      try {
        taskId = optionalTaskId(args.taskId)
      } catch (error) {
        runtime.metrics.record('invalid')
        json(res, 200, {
          ok: true,
          ms: Date.now() - started,
          json: {status: 'invalid', field: 'taskId', next: 'taskId 只传上一次 code 返回的编号；不传会自动生成。'},
        })
        return
      }
      const raw = await runtime.codeTool.execute(args, {sessionKey: 'console', taskId})
      let parsed
      try {
        parsed = JSON.parse(raw)
      } catch {
        parsed = {status: 'error', why: '回包不是 JSON', raw}
      }
      json(res, 200, {
        ok: true,
        ms: Date.now() - started,
        mode: runtime.mode,
        nodeUrl: runtime.nodeUrl,
        json: parsed,
        raw,
        state: statePayload(),
      })
      return
    }
    if (url.pathname === '/api/node') {
      if (req.method === 'GET') {
        json(res, 200, {ok: true, state: statePayload()})
        return
      }
      if (req.method === 'POST') {
        const body = await bodyOf(req)
        activate(body)
        json(res, 200, {ok: true, state: statePayload()})
        return
      }
    }
    if (url.pathname === '/api/aliases') {
      if (req.method === 'GET') {
        const value = aliasList(runtime.home)
        json(res, 200, {ok: true, aliases: value.aliases ?? [], skipped: value.skipped ?? 0, home: runtime.home})
        return
      }
      if (req.method === 'POST') {
        const body = await bodyOf(req)
        const args = body.args
        if (!args || typeof args !== 'object' || Array.isArray(args)) {
          json(res, 400, {ok: false, error: {reason: 'INVALID_REQUEST', message: 'args 必须是对象'}})
          return
        }
        try {
          const value = aliasOp(args, runtime.home)
          json(res, 200, {ok: true, json: value, aliases: aliasList(runtime.home).aliases ?? []})
        } catch (error) {
          fail(res, 200, error)
        }
        return
      }
      json(res, 405, {ok: false, error: {reason: 'METHOD_NOT_ALLOWED', message: '只支持 GET / POST'}})
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/selfcheck') {
      const result = await runSelfCheck({home: join(runtime.home, 'selfcheck')})
      json(res, 200, {ok: true, ...result, pluginVersion})
      return
    }
    if (req.method === 'GET' && url.pathname === '/api/dsh-e2e') {
      try {
        const evidence = JSON.parse(readFileSync(join(HERE, 'dsh-e2e.json'), 'utf8'))
        json(res, 200, {ok: true, evidence})
      } catch {
        json(res, 200, {ok: true, evidence: null})
      }
      return
    }
    json(res, 404, {ok: false, error: {reason: 'ROUTE_NOT_FOUND', message: `没有这个接口：${url.pathname}`}})
  } catch (error) {
    fail(res, 200, error)
  }
})

const preferred = Number(process.env.PORT || 4318)

function listen(port, attempt = 0) {
  server.once('error', error => {
    if (error.code === 'EADDRINUSE' && attempt < 5) {
      listen(port + 1, attempt + 1)
      return
    }
    console.error(`启动失败：${error.message}`)
    process.exit(1)
  })
  server.listen(port, '127.0.0.1', () => {
    console.log(`dsh-code-search console`)
    console.log(`http://127.0.0.1:${port}`)
    console.log(`数据源：${runtime.mode === 'demo' ? '演示节点 · 18 个仓库' : runtime.nodeUrl}`)
    console.log(`插件版本：${pluginVersion}`)
    const saved = savedNodeUrl()
    if (saved) console.log(`检测到 DSH 已保存地址：${saved}（页面可切换，不会自动连接）`)
  })
}

listen(preferred)

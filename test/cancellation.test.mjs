import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {SearchNode, syncTimeoutMs} from '../src/core.ts'
import {CodeTool} from '../src/code-tool.ts'
import {DiagnosticError, diagnostic} from '../src/diagnostics.ts'
import {Resolver} from '../src/resolver.ts'
import {apply} from '../src/index.ts'

async function listeningServer(handler) {
  const server = createServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {server, url: `http://127.0.0.1:${server.address().port}`}
}

async function closeServer(server) {
  server.closeAllConnections()
  server.close()
  await once(server, 'close')
}

function aborted(reason = 'ABORTED') {
  return new DiagnosticError(diagnostic('DEPENDENCY_UNAVAILABLE', reason, 'node'))
}

test('SearchNode cancels an in-flight request and closes the socket', async () => {
  let response
  let arrived
  const requested = new Promise(resolve => {
    arrived = resolve
  })
  const closed = new Promise(resolve => {
    response = resolve
  })
  const {server, url} = await listeningServer((_req, res) => {
    arrived()
    res.on('close', response)
  })
  try {
    const controller = new AbortController()
    const node = new SearchNode(url)
    node.setLogger(() => {})
    const pending = node.call('/search', {}, 5_000, undefined, controller.signal)
    await requested
    controller.abort(new Error('user cancelled'))
    await assert.rejects(pending, error => error instanceof DiagnosticError && error.diagnostic.reason === 'ABORTED')
    await closed
  } finally {
    await closeServer(server)
  }
})

test('SearchNode rejects a pre-aborted call without sending a request', async () => {
  let requests = 0
  const {server, url} = await listeningServer((_req, res) => {
    requests++
    res.end('{}')
  })
  try {
    const controller = new AbortController()
    controller.abort()
    const node = new SearchNode(url)
    node.setLogger(() => {})
    await assert.rejects(
      node.call('/repos', {}, 5_000, undefined, controller.signal),
      error => error instanceof DiagnosticError && error.diagnostic.reason === 'ABORTED',
    )
    assert.equal(requests, 0)
  } finally {
    await closeServer(server)
  }
})

test('a pending index returns indexing immediately while /sync runs in the background', async () => {
  const record = {repoId: 'repo', gitUrl: 'https://git.example/team/pay', branch: 'refs/heads/main'}
  const resolver = {
    tickets: {read: () => record},
    resolve: async () => ({status: 'ready', ticket: 'ticket', repo: record, branch: 'main'}),
  }
  const calls = []
  let releaseSync
  const tool = new CodeTool(resolver, async (path, _input, timeoutMs, signal) => {
    calls.push({path, timeoutMs, signal})
    if (path === '/search') throw aborted('INDEX_PENDING')
    return new Promise(resolve => {
      releaseSync = resolve
    })
  }, () => 'http://node.example')
  const result = JSON.parse(await tool.execute({repo: 'pay', query: 'needle'}, {sessionKey: 'session'}))
  assert.equal(result.status, 'indexing')
  assert.equal(result.syncStarted, true)
  assert.equal(result.retryAfterMs, 60_000)
  // 同步是有界操作：仍用 180 秒预算，但不再占住本次工具调用。
  assert.equal(calls[1].path, '/sync')
  assert.equal(calls[1].timeoutMs, syncTimeoutMs)
  assert.ok(syncTimeoutMs <= 300_000)
  // 后台索引不跟随调用方 signal：取消只结束工具调用，不该打断服务端建索引。
  assert.equal(calls[1].signal, undefined)
  releaseSync({status: 'READY'})
})

test('Resolver never treats caller cancellation as a recoverable node error', async () => {
  const resolver = new Resolver(async () => { throw aborted() }, () => [])
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    resolver.resolve({intent: 'pay'}, controller.signal),
    error => error instanceof DiagnosticError && error.diagnostic.reason === 'ABORTED',
  )
})

test('host apply registers the plugin tools, help, and assistant memory, and forwards exec.signal to HTTP', async () => {
  const home = mkdtempSync(join(tmpdir(), 'code-search-cancel-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const {server, url} = await listeningServer(() => {})
  const tools = new Map()
  const ctx = {
    logger: {info() {}, warn() {}, error() {}},
    tools: {register(definition) { tools.set(definition.name, definition); return () => tools.delete(definition.name) }},
    webServer: {register() { return () => {}}},
    effect(callback) { return callback() },
  }
  try {
    apply(ctx, {nodeUrl: url})
    assert.deepEqual([...tools.keys()], ['code', 'code_server', 'code_alias', 'code_help', 'code_search_memory'])
    const controller = new AbortController()
    const pending = tools.get('code').execute({text: 'pay'}, {signal: controller.signal})
    controller.abort()
    const result = JSON.parse(await pending)
    assert.equal(result.status, 'aborted')
    assert.equal(result.reason, 'ABORTED')
  } finally {
    await closeServer(server)
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    rmSync(home, {recursive: true, force: true})
  }
})

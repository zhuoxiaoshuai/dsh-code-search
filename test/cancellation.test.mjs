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

test('a long /sync observes exec.signal and returns a structured cancellation', async () => {
  const record = {repoId: 'repo', gitUrl: 'https://git.example/team/pay', branch: 'refs/heads/main'}
  const resolver = {
    tickets: {read: () => record},
    resolve: async () => ({status: 'ready', ticket: 'ticket', repo: record, branch: 'main'}),
  }
  const calls = []
  let syncStarted
  const started = new Promise(resolve => {
    syncStarted = resolve
  })
  const tool = new CodeTool(resolver, async (path, _input, timeoutMs, signal) => {
    calls.push({path, timeoutMs, signal})
    if (path === '/search') throw aborted('INDEX_PENDING')
    assert.equal(path, '/sync')
    syncStarted()
    return new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), {once: true})
    })
  }, () => 'http://node.example')
  const controller = new AbortController()
  const pending = tool.execute({repo: 'pay', query: 'needle'}, {sessionKey: 'session', signal: controller.signal})
  await started
  assert.equal(calls[0].signal, controller.signal)
  // 同步是有界操作：不再用 31 分钟的“拉取”预算，超过 90 秒就交给 indexing 状态。
  assert.equal(calls[1].timeoutMs, syncTimeoutMs)
  assert.ok(syncTimeoutMs <= 120_000)
  controller.abort(new Error('stop searching'))
  const result = JSON.parse(await pending)
  assert.equal(result.status, 'aborted')
  assert.equal(result.reason, 'ABORTED')
  assert.equal(result.retryable, false)
  assert.match(result.next, /不要自动重试/)
})

test('Resolver never treats caller cancellation as a recoverable node error', async () => {
  const resolver = new Resolver(async () => { throw aborted() }, () => [])
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    resolver.resolve({intent: 'pay'}, undefined, controller.signal),
    error => error instanceof DiagnosticError && error.diagnostic.reason === 'ABORTED',
  )
})

test('host apply injects only three tools and forwards exec.signal to HTTP', async () => {
  const home = mkdtempSync(join(tmpdir(), 'code-search-cancel-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const {server, url} = await listeningServer(() => {})
  const tools = new Map()
  const ctx = {
    logger: {info() {}, warn() {}, error() {}},
    tools: {register(definition) { tools.set(definition.name, definition); return () => tools.delete(definition.name) }},
  }
  try {
    apply(ctx, {nodeUrl: url})
    assert.deepEqual([...tools.keys()], ['code', 'code_server', 'code_alias'])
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

import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {SearchNode} from '../src/core.ts'
import {apply} from '../src/index.ts'

function home() {
  return mkdtempSync(join(tmpdir(), 'code-search-server-'))
}

async function withHome(fn) {
  const dir = home()
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  try {
    return await fn(dir)
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(dir, {recursive: true, force: true})
  }
}

function harness(config, verdict = 'allowed-once') {
  const tools = new Map()
  const logs = []
  const approvals = []
  const ctx = {
    logger: {
      info: line => logs.push(line),
      warn: line => logs.push(line),
      error: line => logs.push(line),
    },
    tools: {register(definition) { tools.set(definition.name, definition); return () => tools.delete(definition.name) }},
    webServer: {register() { return () => {}}},
    effect(callback) { return callback() },
    approval: {
      request(req) {
        approvals.push(req)
        if (verdict === 'throw') return Promise.reject(new Error('approval.request() outside an open turn: the approval/asked + approval/decided audit pair must be turn-enclosed'))
        return Promise.resolve(verdict)
      },
    },
  }
  apply(ctx, config)
  return {tools, logs, approvals}
}

/** 模型发起的调用一定带 agent；页面桥的调用没有 agent（宿主审批无处路由）。 */
function agentExec() {
  return {agent: {session: {id: 'test-session', header: {cwd: process.cwd()}}}}
}

function warningsOf(logs) {
  return logs.map(line => JSON.parse(line)).filter(event => event.level === 'WARN')
}

test('code_server reports where the node address came from and whether TLS is verified', async () => {
  await withHome(async dir => {
    mkdirSync(join(dir, 'code-search'), {recursive: true})
    writeFileSync(join(dir, 'code-search', 'node.json'), `${JSON.stringify({nodeUrl: 'https://saved.example:7443'})}\n`)
    const {tools} = harness({nodeUrl: 'https://configured.example:7443', tlsVerify: true})
    const plain = JSON.parse(await tools.get('code_server').execute({}, {}))
    assert.equal(plain.nodeUrl, 'https://saved.example:7443')
    assert.equal(plain.source, 'saved')
    assert.equal(plain.tlsVerify, 'verify')
  })
  // 没有已保存地址时，配置里的地址生效。
  await withHome(async () => {
    const viaConfig = harness({nodeUrl: 'https://configured.example:7443'})
    const fromConfig = JSON.parse(await viaConfig.tools.get('code_server').execute({}, {}))
    assert.equal(fromConfig.nodeUrl, 'https://configured.example:7443')
    assert.equal(fromConfig.source, 'config')
    assert.equal(fromConfig.tlsVerify, 'insecure')
  })
})

test('an insecure node logs one explicit warning instead of failing silently', async () => {
  await withHome(async () => {
    const {logs} = harness({nodeUrl: 'https://self-signed.example:7443'})
    const warnings = logs.filter(line => JSON.parse(line).level === 'WARN').map(line => JSON.parse(line))
    assert.deepEqual(warnings.map(warning => warning.event), ['insecure-transport', 'node-configured'])
    assert.match(warnings[0].why, /tlsVerify/)

    const strict = harness({nodeUrl: 'https://self-signed.example:7443', tlsVerify: true})
    const strictWarnings = strict.logs.filter(line => JSON.parse(line).level === 'WARN').map(line => JSON.parse(line))
    assert.deepEqual(strictWarnings.map(warning => warning.event), ['node-configured'])
  })
})

test('a remote plaintext node warns, a loopback one does not', async () => {
  await withHome(async () => {
    const events = logs => logs.filter(line => JSON.parse(line).level === 'WARN').map(line => JSON.parse(line).event)
    assert.deepEqual(events(harness({nodeUrl: 'http://search.example:8080', tlsVerify: true}).logs), ['node-configured', 'plaintext-transport'])
    assert.deepEqual(events(harness({nodeUrl: 'http://127.0.0.1:4319', tlsVerify: true}).logs), ['node-configured'])
    assert.deepEqual(events(harness({nodeUrl: 'http://localhost:4319', tlsVerify: true}).logs), ['node-configured'])
  })
})

test('reset clears the saved address after approval and falls back to the configured one', async () => {
  await withHome(async dir => {
    mkdirSync(join(dir, 'code-search'), {recursive: true})
    const file = join(dir, 'code-search', 'node.json')
    writeFileSync(file, `${JSON.stringify({nodeUrl: 'https://saved.example:7443'})}\n`)
    const {tools, approvals} = harness({nodeUrl: 'https://configured.example:7443'})
    const reset = JSON.parse(await tools.get('code_server').execute({reset: true}, agentExec()))
    assert.equal(reset.nodeUrl, 'https://configured.example:7443')
    assert.equal(reset.source, 'config')
    assert.equal(existsSync(file), false)
    assert.equal(approvals.length, 1)
    assert.match(approvals[0].reason, /清除已保存地址/)
    assert.match(approvals[0].reason, /tlsVerify|证书/)

    const status = JSON.parse(await tools.get('code_server').execute({}, {}))
    assert.equal(status.nodeUrl, 'https://configured.example:7443')
    assert.equal(status.source, 'config')
  })
})

test('reset without a saved address is a no-op and does not ask for approval', async () => {
  await withHome(async () => {
    const {tools, approvals} = harness({})
    const result = JSON.parse(await tools.get('code_server').execute({reset: true}, {}))
    assert.equal(result.nodeUrl, '')
    assert.equal(result.source, 'none')
    assert.equal(approvals.length, 0)
  })
})

test('code_server reports an invalid address exactly once', async () => {
  await withHome(async () => {
    const {tools, logs} = harness({})
    const result = JSON.parse(await tools.get('code_server').execute({nodeUrl: 'ftp://node.example'}, {}))
    assert.equal(result.status, 'error')
    assert.equal(result.retryable, undefined)
    const failures = logs.map(line => JSON.parse(line)).filter(event => event.operation === 'code_server')
    assert.equal(failures.length, 1, '同一次失败只能写一条事件')
  })
})

test('a rejected reset keeps the previous address and file', async () => {
  await withHome(async dir => {
    mkdirSync(join(dir, 'code-search'), {recursive: true})
    const file = join(dir, 'code-search', 'node.json')
    writeFileSync(file, `${JSON.stringify({nodeUrl: 'https://saved.example:7443'})}\n`)
    const {tools} = harness({}, 'denied')
    const result = JSON.parse(await tools.get('code_server').execute({reset: true}, agentExec()))
    assert.equal(result.status, 'denied')
    assert.equal(result.nodeUrl, 'https://saved.example:7443')
    assert.equal(existsSync(file), true)
  })
})

// 只回显配置会把「配了个死地址」当成成功：读地址必须真的打一次节点，reachable 才是结论。
test('code_server really requests the node and reports reachability with latency', async () => {
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
    req.resume()
    req.on('end', () => {
      if (path !== '/repos') {
        res.writeHead(404, {'content-type': 'application/json'})
        res.end('{}')
        return
      }
      res.writeHead(200, {'content-type': 'application/json'})
      res.end(JSON.stringify({repositories: [{repoId: 'r1', gitUrl: 'git@example:one.git'}, {repoId: 'r2', gitUrl: 'git@example:two.git'}]}))
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const {port} = server.address()
  try {
    await withHome(async () => {
      const {tools} = harness({nodeUrl: `http://127.0.0.1:${port}`})
      const result = JSON.parse(await tools.get('code_server').execute({}, {}))
      assert.equal(result.reachable, true)
      assert.equal(result.probe.path, '/repos')
      assert.equal(result.probe.repos, 2, '回包要能说明真的从节点拿回了仓库列表')
      assert.equal(typeof result.probe.ms, 'number')
      assert.equal(result.status, undefined, '连得上不是错误回包')
    })
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})

test('code_server reports an unreachable node instead of echoing the configured address', async () => {
  const closed = createServer()
  await new Promise(resolve => closed.listen(0, '127.0.0.1', resolve))
  const {port} = closed.address()
  await new Promise(resolve => closed.close(resolve))
  await withHome(async () => {
    const {tools} = harness({nodeUrl: `http://127.0.0.1:${port}`})
    const result = JSON.parse(await tools.get('code_server').execute({}, {}))
    assert.equal(result.nodeUrl, `http://127.0.0.1:${port}`)
    assert.equal(result.reachable, false, '连不上必须显式说连不上')
    assert.equal(result.probe.status, 'unavailable', '失败分类挂在 probe 上，顶层 status 只留给这次调用本身')
    assert.equal(result.probe.path, '/repos')
    assert.match(result.why, /拒绝|连接|CONNECTION/i)
    assert.ok(result.requestId, '失败要能交给服务端排查')
  })
})

test('code_server says the address is not configured instead of pretending a probe succeeded', async () => {
  await withHome(async () => {
    const {tools} = harness({})
    const result = JSON.parse(await tools.get('code_server').execute({}, {}))
    assert.equal(result.nodeUrl, '')
    assert.equal(result.reachable, false)
    assert.match(result.why, /还没有配置节点地址/)
  })
})

test('SearchNode exposes the TLS mode it will use for the next request', () => {
  assert.equal(new SearchNode('https://node.example:7443').tlsMode(), 'insecure')
  assert.equal(new SearchNode('https://node.example:7443', true).tlsMode(), 'verify')
})

test('code_server stats exposes counts without any search content', async () => {
  await withHome(async () => {
    const {tools} = harness({})
    await tools.get('code').execute({text: 'needle', taskId: 'bad id'}, {})
    await tools.get('code').execute({text: 'needle'}, {})
    const withStats = JSON.parse(await tools.get('code_server').execute({stats: true}, {}))
    assert.equal(withStats.stats.calls, 2)
    assert.equal(withStats.stats.status.invalid, 1)
    assert.equal(withStats.stats.status.error, 1)
    assert.equal(JSON.stringify(withStats).includes('needle'), false)

    const plain = JSON.parse(await tools.get('code_server').execute({}, {}))
    assert.equal('stats' in plain, false)
  })
})

test('a node with a broken saved file falls back to "unconfigured" instead of failing host startup', async () => {
  await withHome(async dir => {
    mkdirSync(join(dir, 'code-search'), {recursive: true})
    const file = join(dir, 'code-search', 'node.json')
    writeFileSync(file, '{"nodeUrl":')
    const {tools} = harness({nodeUrl: 'https://configured.example:7443'})
    const status = JSON.parse(await tools.get('code_server').execute({}, {}))
    // 读不出来的地址不会被当成有效地址，配置里的地址仍然生效。
    assert.equal(status.nodeUrl, 'https://configured.example:7443')
    assert.equal(status.source, 'config')
    assert.equal(readFileSync(file, 'utf8'), '{"nodeUrl":', '损坏的文件不该被顺手改写或删除')
  })
})

// 页面桥调用没有 agent：宿主审批无处路由（dsh-tools 的 serviceAsk 直接判 APPROVAL_UNAVAILABLE，
// approval.request 在回合外还会抛）。改地址只能由页面自己二次确认，工具侧要能明确区分这两种来源。
test('a page call (no agent) without confirmed is denied and never asks the host approval', async () => {
  await withHome(async dir => {
    mkdirSync(join(dir, 'code-search'), {recursive: true})
    const file = join(dir, 'code-search', 'node.json')
    writeFileSync(file, `${JSON.stringify({nodeUrl: 'https://saved.example:7443'})}\n`)
    const {tools, approvals} = harness({})
    const result = JSON.parse(await tools.get('code_server').execute({nodeUrl: 'https://other.example:7443'}, {}))
    assert.equal(result.status, 'denied')
    assert.equal(result.nodeUrl, 'https://saved.example:7443')
    assert.match(result.reason, /页面确认/)
    assert.equal(approvals.length, 0, '没有回合就不该去碰宿主审批')
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).nodeUrl, 'https://saved.example:7443')
  })
})

test('a page call with confirmed writes the address and leaves one explicit warning', async () => {
  await withHome(async dir => {
    const file = join(dir, 'code-search', 'node.json')
    const {tools, approvals, logs} = harness({})
    const result = JSON.parse(await tools.get('code_server').execute({nodeUrl: 'http://127.0.0.1:4319', confirmed: true}, {}))
    assert.equal(result.nodeUrl, 'http://127.0.0.1:4319')
    assert.equal(result.source, 'saved')
    assert.equal(result.status, undefined, '写入成功不是错误回包')
    assert.equal(result.saved, true, 'saved 只说明写盘成功')
    assert.equal(result.reachable, false, '4319 上没有节点：校验必须说连不上，不能吞掉')
    assert.equal(approvals.length, 0)
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).nodeUrl, 'http://127.0.0.1:4319')
    const event = warningsOf(logs).find(item => item.event === 'node-changed-in-page')
    assert.ok(event, '页面写入必须留一条 WARN')
    assert.equal(event.nodeUrl, 'http://127.0.0.1:4319')
    assert.match(event.why, /源码/)
  })
})

test('confirmed does not let a model call skip the host approval', async () => {
  await withHome(async () => {
    const {tools, approvals} = harness({}, 'denied')
    const result = JSON.parse(await tools.get('code_server').execute({nodeUrl: 'https://other.example:7443', confirmed: true}, agentExec()))
    assert.equal(result.status, 'denied')
    assert.equal(approvals.length, 1, '有 agent 就必须过审批')
  })
})

test('an approval that throws outside a turn becomes a readable denial, not UNKNOWN', async () => {
  await withHome(async () => {
    const {tools, logs} = harness({}, 'throw')
    const result = JSON.parse(await tools.get('code_server').execute({nodeUrl: 'https://other.example:7443'}, agentExec()))
    assert.equal(result.status, 'denied', '回合外审批失败不能让 code_server 回 UNKNOWN error')
    assert.match(result.reason, /回合/)
    assert.match(result.next, /确认修改/)
    assert.equal(result.requestId, undefined)
    const failure = warningsOf(logs).find(item => item.event === 'node-approval-failed')
    assert.ok(failure, '审批抛错要留一条 WARN')
    assert.equal(failure.reason, 'OUTSIDE_TURN')
  })
})

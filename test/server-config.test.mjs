import {test} from 'node:test'
import assert from 'node:assert/strict'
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
    approval: {
      request(req) {
        approvals.push(req)
        return Promise.resolve(verdict)
      },
    },
  }
  apply(ctx, config)
  return {tools, logs, approvals}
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
    const warnings = logs.filter(line => JSON.parse(line).level === 'WARN')
    assert.equal(warnings.length, 1)
    assert.equal(JSON.parse(warnings[0]).event, 'insecure-transport')
    assert.match(JSON.parse(warnings[0]).why, /tlsVerify/)

    const strict = harness({nodeUrl: 'https://self-signed.example:7443', tlsVerify: true})
    const strictWarnings = strict.logs.filter(line => JSON.parse(line).level === 'WARN')
    assert.equal(strictWarnings.length, 0)
  })
})

test('reset clears the saved address after approval and falls back to the configured one', async () => {
  await withHome(async dir => {
    mkdirSync(join(dir, 'code-search'), {recursive: true})
    const file = join(dir, 'code-search', 'node.json')
    writeFileSync(file, `${JSON.stringify({nodeUrl: 'https://saved.example:7443'})}\n`)
    const {tools, approvals} = harness({nodeUrl: 'https://configured.example:7443'})
    const reset = JSON.parse(await tools.get('code_server').execute({reset: true}, {}))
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
    const result = JSON.parse(await tools.get('code_server').execute({reset: true}, {}))
    assert.equal(result.status, 'denied')
    assert.equal(result.nodeUrl, 'https://saved.example:7443')
    assert.equal(existsSync(file), true)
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

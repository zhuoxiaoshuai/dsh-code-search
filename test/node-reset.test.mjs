/**
 * 换节点后的本地状态失效（CS-01）。
 *
 * `/repos`、`/branches` 的短缓存、已签发的 ticket、待确认卡片与命中 ref 都属于旧节点；
 * 换/清地址成功后必须整体作废，否则会拿旧 repoId 打新节点，被节点回成
 * `INVALID_REPOSITORY` 这种伪业务错误。
 */
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {CatalogCache} from '../src/catalog-cache.ts'
import {CodeTool} from '../src/code-tool.ts'
import {DiagnosticError, diagnostic} from '../src/diagnostics.ts'
import {Resolver} from '../src/resolver.ts'

const oldId = 'a'.repeat(64)
const newId = 'b'.repeat(64)

function cluster({matches = 1} = {}) {
  let current = 'old'
  const calls = []
  const nodes = {
    old: {url: 'https://git.old:7443', repo: {repoId: oldId, gitUrl: 'https://git.old/team/pay-center', name: 'pay-center'}},
    new: {url: 'https://git.new:7443', repo: {repoId: newId, gitUrl: 'https://git.new/team/pay-center', name: 'pay-center'}},
  }
  const call = async (path, input) => {
    const node = nodes[current]
    calls.push({path, input, node: current})
    if (path === '/repos') return {repositories: [node.repo]}
    if (path === '/branches') return {branches: [{name: 'refs/heads/master'}]}
    if (path === '/search') {
      // 新节点不认旧仓库：这就是 CS-01 里那条 INVALID_REPOSITORY 伪业务错误。
      if (input.repoId !== node.repo.repoId) {
        throw new DiagnosticError(diagnostic('INVALID_REPOSITORY', 'INVALID_REPOSITORY', 'node'))
      }
      return {matches: Array.from({length: matches}, (_, i) => ({commit: 'c'.repeat(40), path: `src/pay-${i}.ts`, line: i + 1, preview: 'const count = 1'}))}
    }
    if (path === '/open') throw new DiagnosticError(diagnostic('INVALID_REPOSITORY', 'INVALID_REPOSITORY', 'node'))
    throw new Error(`unexpected ${path}`)
  }
  const resolver = new Resolver((path, input) => call(path, input), () => [], new CatalogCache())
  const tool = new CodeTool(resolver, call, () => nodes[current].url)
  return {
    tool,
    calls,
    useNewNode: () => { current = 'new' },
    // 装配点（index.ts）在换/清地址成功后调用的唯一入口。
    applyNodeChange: () => tool.resetNodeState(),
  }
}

function parse(value) {
  return JSON.parse(value)
}

/** 走完仓库与分支两张卡，拿到 ready 的空检索结果。 */
async function confirm(tool) {
  const repo = parse(await tool.execute({repo: 'pay-center'}, {}))
  const branch = parse(await tool.execute({resolutionId: repo.resolutionId, optionValue: repo.ask.options[0].value}, {}))
  return parse(await tool.execute({resolutionId: branch.resolutionId, optionValue: branch.ask.options[0].value}, {}))
}

test('a node change drops the repository cache so cards come from the new node', async () => {
  const {tool, calls, useNewNode, applyNodeChange} = cluster()
  const first = parse(await tool.execute({}, {}))
  assert.equal(first.ask.options[0].value, `repo:${oldId}`)
  const asked = calls.filter(call => call.path === '/repos').length
  // 缓存窗口内再浏览不再打节点：这正是「换节点后卡片仍来自旧节点」的前半段。
  parse(await tool.execute({}, {}))
  assert.equal(calls.filter(call => call.path === '/repos').length, asked)

  useNewNode()
  applyNodeChange()
  const after = parse(await tool.execute({}, {}))
  assert.equal(calls.filter(call => call.path === '/repos').length, asked + 1, '换节点后必须重新问新节点')
  assert.equal(after.ask.options[0].value, `repo:${newId}`)
})

test('a ticket signed by the old node is dropped instead of searching the new node with its repoId', async () => {
  const {tool, calls, useNewNode, applyNodeChange} = cluster()
  const ready = await confirm(tool)
  assert.equal(ready.status, 'ready')

  useNewNode()
  applyNodeChange()
  const after = parse(await tool.execute({query: 'count'}, {}))
  assert.equal(after.status, 'need_repo', '换节点后不能沿用旧目标')
  assert.equal(after.ask.options[0].value, `repo:${newId}`)
  assert.equal(
    calls.filter(call => call.path === '/search' && call.node === 'new').length,
    0,
    '不能拿旧 repoId 打新节点',
  )
})

test('a cursor issued by the old node expires instead of reaching the new node', async () => {
  const {tool, calls, useNewNode, applyNodeChange} = cluster({matches: 25})
  await confirm(tool)
  const searched = parse(await tool.execute({query: 'count'}, {}))
  assert.equal(searched.matches.length, 20)
  assert.equal(typeof searched.more?.cursor, 'string', '25 条命中必须给出续页令牌')

  useNewNode()
  applyNodeChange()
  const before = calls.length
  const sliced = parse(await tool.execute({cursor: searched.more.cursor}, {}))
  assert.equal(sliced.status, 'expired', '旧页令牌不能在新节点上继续派生 ref')
  const opened = parse(await tool.execute({ref: searched.matches[0].ref}, {}))
  assert.equal(opened.status, 'expired')
  assert.equal(
    calls.filter(call => call.path === '/open').length,
    0,
    '不能拿旧 repoId 打新节点的 /open',
  )
  assert.equal(calls.slice(before).filter(call => call.node === 'new').length, 0, '续页不该打新节点')
})

test('refs and pending cards from the old node expire after the change', async () => {
  const {tool, useNewNode, applyNodeChange} = cluster()
  await confirm(tool)
  const searched = parse(await tool.execute({query: 'count'}, {}))
  const ref = searched.matches[0].ref
  const card = parse(await tool.execute({}, {}))

  useNewNode()
  applyNodeChange()
  const opened = parse(await tool.execute({ref}, {}))
  assert.equal(opened.status, 'expired')
  const answered = parse(await tool.execute({resolutionId: card.resolutionId, optionValue: card.ask.options[0].value}, {}))
  assert.equal(answered.status, 'expired')
})

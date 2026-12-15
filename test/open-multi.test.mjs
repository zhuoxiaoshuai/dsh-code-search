import {test} from 'node:test'
import assert from 'node:assert/strict'
import {CodeTool} from '../src/code-tool.ts'
import {Resolver} from '../src/resolver.ts'

const repoId = 'a'.repeat(64)
const gitUrl = 'https://git.example/team/pay-center'
const commit = 'b'.repeat(40)

function harness(overrides = {}) {
  const calls = []
  const call = async (path, input, timeoutMs) => {
    calls.push({path, input, timeoutMs})
    const handler = overrides[path.slice(1)]
    if (handler) return handler(input, calls)
    if (path === '/repos') return {repositories: [{repoId, gitUrl, name: 'pay-center'}]}
    if (path === '/branches') return {branches: [{name: 'refs/heads/main'}]}
    if (path === '/search') {
      return {matches: Array.from({length: 45}, (_, index) => ({commit, path: `src/f${index}.ts`, line: index + 1, preview: `hit ${index}`}))}
    }
    if (path === '/open') return {content: `lines ${input.startLine}-${input.endLine}`, commit: input.commit, startLine: input.startLine, endLine: input.endLine}
    if (path === '/sync') return {status: 'READY'}
    throw new Error(`unexpected ${path}`)
  }
  const resolver = new Resolver((path, input) => call(path, input), () => [])
  return {tool: new CodeTool(resolver, call, () => 'https://10.0.0.1:7443'), calls}
}

function parse(value) {
  return JSON.parse(value)
}

async function confirm(tool) {
  const repo = parse(await tool.execute({repo: 'pay-center'}, {}))
  const branch = parse(await tool.execute({resolutionId: repo.resolutionId, optionValue: repo.ask.options[0].value}, {}))
  return parse(await tool.execute({resolutionId: branch.resolutionId, optionValue: branch.ask.options[0].value}, {}))
}

test('a search beyond one window returns a cursor and the next page does not hit the node again', async () => {
  const {tool, calls} = harness()
  await confirm(tool)
  const first = parse(await tool.execute({query: 'count'}, {}))
  assert.equal(first.status, 'ready')
  assert.equal(first.matches.length, 20)
  assert.equal(first.total, 45)
  assert.equal(first.truncated, true)
  assert.equal(first.more.remaining, 25)
  assert.match(first.more.cursor, /^q_[0-9a-f]{8}$/)

  const searched = calls.filter(call => call.path === '/search').length
  const second = parse(await tool.execute({cursor: first.more.cursor}, {}))
  assert.equal(second.status, 'ready')
  assert.equal(second.matches.length, 20)
  assert.equal(second.matches[0].path, 'src/f20.ts')
  assert.equal(second.more.remaining, 5)
  assert.equal(calls.filter(call => call.path === '/search').length, searched, '续页不应再请求节点')

  const third = parse(await tool.execute({cursor: second.more.cursor}, {}))
  assert.equal(third.matches.length, 5)
  assert.equal(third.more, undefined)
  assert.equal(third.next, '已到窗口末尾。')
})

test('a bad or unknown cursor is reported instead of being treated as a query', async () => {
  const {tool, calls} = harness()
  const bad = parse(await tool.execute({cursor: 42}, {}))
  assert.equal(bad.status, 'invalid')
  assert.equal(bad.field, 'cursor')
  assert.equal(calls.length, 0)

  const unknown = parse(await tool.execute({cursor: 'q_00000000'}, {}))
  assert.equal(unknown.status, 'expired')
  assert.match(unknown.next, /重新传 repo/)
})

test('refs opens several hits in one call and keeps one bad ref local to its entry', async () => {
  const {tool, calls} = harness()
  await confirm(tool)
  const searched = parse(await tool.execute({query: 'count'}, {}))
  const refs = searched.matches.slice(0, 2).map(item => item.ref)
  const opened = parse(await tool.execute({refs: [...refs, 'f_deadbeef']}, {}))
  assert.equal(calls.filter(call => call.path === '/open').length, 2)
  assert.equal(opened.count, 3)
  assert.equal(opened.opened, 2)
  assert.equal(opened.status, 'ok')
  assert.equal(opened.results[0].path, 'src/f0.ts')
  assert.equal(opened.results[0].status, 'ok')
  assert.equal(opened.results[2].status, 'expired')
})

test('a ref that expired only marks its own entry in a batch', async () => {
  const {tool} = harness()
  await confirm(tool)
  const searched = parse(await tool.execute({query: 'count'}, {}))
  const opened = parse(await tool.execute({refs: [searched.matches[0].ref, 'f_deadbeef']}, {}))
  assert.equal(opened.status, 'ok')
  assert.equal(opened.count, 2)
  assert.equal(opened.opened, 1)
  assert.equal(opened.results[1].status, 'expired')
  assert.equal(opened.results[1].ref, 'f_deadbeef')
})

test('refs rejects an empty or oversized list without calling the node', async () => {
  const {tool, calls} = harness()
  await confirm(tool)
  const before = calls.length
  for (const value of [[], 'x', [1, 2], ['a', 'b', 'c', 'd']]) {
    const result = parse(await tool.execute({refs: value}, {}))
    assert.equal(result.status, 'invalid', JSON.stringify(value))
    assert.equal(result.field, 'refs')
  }
  assert.equal(calls.length, before)
})

test('before and after shape the requested window and stay inside the node limit', async () => {
  const {tool, calls} = harness()
  await confirm(tool)
  const searched = parse(await tool.execute({query: 'count'}, {}))
  const tight = parse(await tool.execute({ref: searched.matches[0].ref, before: 2, after: 3}, {}))
  assert.equal(tight.status, 'ok')
  assert.equal(calls.at(-1).path, '/open')
  assert.equal(calls.at(-1).input.startLine, 1)
  assert.equal(calls.at(-1).input.endLine, 6)
  assert.equal(tight.startLine, 1)
  assert.equal(tight.endLine, 6)

  const invalid = parse(await tool.execute({ref: searched.matches[0].ref, before: -1}, {}))
  assert.equal(invalid.status, 'invalid')
  assert.equal(invalid.field, 'before')
  assert.equal(invalid.expected, '0-299 的整数')

  const oversized = parse(await tool.execute({ref: searched.matches[0].ref, before: 200, after: 200}, {}))
  assert.equal(oversized.status, 'invalid')
  assert.equal(oversized.field, 'after')
})

test('the default window keeps the historical 20 above and 79 below', async () => {
  const {tool, calls} = harness()
  await confirm(tool)
  const searched = parse(await tool.execute({query: 'count'}, {}))
  const opened = parse(await tool.execute({ref: searched.matches[0].ref}, {}))
  assert.equal(opened.status, 'ok')
  assert.equal(calls.at(-1).input.startLine, 1)
  assert.equal(calls.at(-1).input.endLine, 100)
})

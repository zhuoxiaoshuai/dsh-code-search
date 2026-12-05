import {test} from 'node:test'
import assert from 'node:assert/strict'
import {CodeTool} from '../src/code-tool.ts'
import {Resolver} from '../src/resolver.ts'

const repos = [
  {repoId: 'a'.repeat(64), gitUrl: 'https://git.example/team/pay-center', name: 'pay-center'},
  {repoId: 'c'.repeat(64), gitUrl: 'https://git.example/team/order-center', name: 'order-center'},
]

function harness() {
  const calls = []
  const call = async (path, input) => {
    calls.push({path, input})
    if (path === '/repos') {
      return {repositories: input.keyword ? repos.filter(item => item.name.includes(input.keyword)) : repos}
    }
    if (path === '/branches') return {branches: [{name: 'refs/heads/main'}]}
    if (path === '/search') {
      return {matches: Array.from({length: 45}, (_, index) => ({
        commit: 'b'.repeat(40),
        path: `${input.repoId.slice(0, 1)}/f${index}.ts`,
        line: index + 1,
        preview: 'hit',
      }))}
    }
    if (path === '/open') return {content: `repo ${input.repoId}`, startLine: input.startLine, endLine: input.endLine}
    throw new Error(`unexpected ${path}`)
  }
  const resolver = new Resolver((path, input) => call(path, input), () => [])
  return {tool: new CodeTool(resolver, call, () => 'https://10.0.0.1:7443'), calls}
}

function parse(value) {
  return JSON.parse(value)
}

async function confirm(tool, name, options = {}) {
  const repo = parse(await tool.execute({repo: name}, options))
  const branch = parse(await tool.execute({resolutionId: repo.resolutionId, optionValue: repo.ask.options[0].value}, options))
  return parse(await tool.execute({resolutionId: branch.resolutionId, optionValue: branch.ask.options[0].value}, options))
}

test('two tasks in one session keep their own targets', async () => {
  const {tool, calls} = harness()
  await confirm(tool, 'pay-center', {taskId: 'task-A'})
  await confirm(tool, 'order-center', {taskId: 'task-B'})

  const forA = parse(await tool.execute({query: 'needle'}, {taskId: 'task-A'}))
  assert.equal(forA.status, 'ready')
  assert.equal(forA.repo.name, 'pay-center')
  assert.equal(forA.taskId, 'task-A')
  assert.equal(calls.at(-1).input.repoId, repos[0].repoId)

  const forB = parse(await tool.execute({query: 'needle'}, {taskId: 'task-B'}))
  assert.equal(forB.repo.name, 'order-center')
  assert.equal(calls.at(-1).input.repoId, repos[1].repoId)

  // 不传编号时沿用最近确认的目标；显式编号之间不会互相覆盖。
  const latest = parse(await tool.execute({query: 'needle'}, {}))
  assert.equal(latest.repo.name, 'order-center')
  assert.equal(latest.taskId, 'task-B')
})

test('a new repository starts a new task instead of inheriting the old target', async () => {
  const {tool} = harness()
  await confirm(tool, 'pay-center')
  const replayed = parse(await tool.execute({query: 'needle'}, {}))
  assert.equal(replayed.repo.name, 'pay-center')

  const card = parse(await tool.execute({repo: 'order-center', query: 'needle'}, {}))
  assert.equal(card.status, 'need_repo')
  assert.notEqual(card.taskId, replayed.taskId)
  // 新任务确认后只影响自己，旧任务仍在原先的目标上。
  const picked = parse(await tool.execute({resolutionId: card.resolutionId, optionValue: card.ask.options[0].value}, {}))
  assert.equal(picked.status, 'need_branch')
  const fresh = parse(await tool.execute({resolutionId: picked.resolutionId, optionValue: picked.ask.options[0].value}, {}))
  assert.equal(fresh.status, 'ready')
  assert.equal(fresh.repo.name, 'order-center')
  const old = parse(await tool.execute({query: 'needle'}, {taskId: replayed.taskId}))
  assert.equal(old.repo.name, 'pay-center')
})

test('the same page cursor read twice concurrently yields the same hits and the same next cursor', async () => {
  const {tool} = harness()
  await confirm(tool, 'pay')
  const first = parse(await tool.execute({query: 'needle'}, {}))
  const cursor = first.more.cursor
  const [left, right] = await Promise.all([
    tool.execute({cursor}, {}),
    tool.execute({cursor}, {}),
  ])
  const a = parse(left)
  const b = parse(right)
  assert.deepEqual(a.matches.map(item => item.path), b.matches.map(item => item.path))
  assert.equal(a.more.cursor, b.more.cursor)
  assert.equal(a.matches[0].path, 'a/f20.ts')
  assert.notEqual(a.matches[0].ref, b.matches[0].ref, 'ref 每次都应新发，避免引用被共享后互相覆盖')
})

test('sessions are independent: the same query in another session still asks for a repository', async () => {
  const {tool} = harness()
  await confirm(tool, 'pay', {sessionKey: 's1'})
  const other = parse(await tool.execute({query: 'needle'}, {sessionKey: 's2'}))
  assert.equal(other.status, 'need_repo')
  const original = parse(await tool.execute({query: 'needle'}, {sessionKey: 's1'}))
  assert.equal(original.status, 'ready')
  assert.equal(original.repo.name, 'pay-center')
})

test('two explicit tasks confirmed concurrently keep their own targets', async () => {
  const {tool} = harness()
  const start = name => tool.execute({repo: name, query: 'needle'}, {taskId: name})
  const [left, right] = await Promise.all([start('pay-center'), start('order-center')])
  const pick = async (card, taskId) => {
    const branch = parse(await tool.execute({resolutionId: card.resolutionId, optionValue: card.ask.options[0].value}, {taskId}))
    return parse(await tool.execute({resolutionId: branch.resolutionId, optionValue: branch.ask.options[0].value}, {taskId}))
  }
  const [a, b] = await Promise.all([pick(parse(left), 'task-A'), pick(parse(right), 'task-B')])
  assert.equal(a.repo.name, 'pay-center')
  assert.equal(b.repo.name, 'order-center')

  const [qa, qb] = await Promise.all([
    tool.execute({query: 'other'}, {taskId: 'task-A'}),
    tool.execute({query: 'other'}, {taskId: 'task-B'}),
  ])
  assert.equal(parse(qa).repo.name, 'pay-center')
  assert.equal(parse(qb).repo.name, 'order-center')
})

test('a bare query without any target never becomes the default pointer', async () => {
  const {tool} = harness()
  const first = parse(await tool.execute({query: 'needle'}, {sessionKey: 'fresh'}))
  assert.equal(first.status, 'need_repo')
  assert.equal(tool.sessions.get('fresh').active, undefined)

  const second = parse(await tool.execute({query: 'needle2'}, {sessionKey: 'fresh'}))
  assert.notEqual(second.taskId, first.taskId)
  assert.equal(tool.sessions.get('fresh').active, undefined)
})

test('confirming a named target moves the pointer only to that explicit task', async () => {
  const {tool} = harness()
  const ready = await confirm(tool, 'pay-center')
  const session = tool.sessions.get('default')
  assert.equal(session.active, ready.taskId)

  // 续页是工具临时编号，读一页后指针仍停在刚确认的任务上。
  const page = parse(await tool.execute({query: 'needle'}, {}))
  assert.equal(page.status, 'ready')
  const before = session.active
  await tool.execute({cursor: page.more.cursor}, {})
  assert.equal(session.active, before)
})

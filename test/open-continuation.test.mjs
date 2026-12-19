/**
 * 单文件续读：/open 回包的 more.next / more.prev 是同 commit/path 的相邻窗口引用。
 * 窗口从「实际交付到的行」接续（字符裁剪也算），不重不漏；没有确定证据时不猜文件末尾。
 */
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {CodeTool} from '../src/code-tool.ts'
import {Resolver} from '../src/resolver.ts'

const repoId = 'a'.repeat(64)
const gitUrl = 'https://git.example/team/pay-center'
const commit = 'b'.repeat(40)

function harness(options = {}) {
  const state = {
    totalLines: 1000,
    line: 500,
    lineText: n => `L${n} content`,
    echo: true,
    truncated: true,
    openOverride: null,
    ...options,
  }
  const calls = []
  const call = async (path, input) => {
    calls.push({path, input})
    if (path === '/repos') return {repositories: [{repoId, gitUrl, name: 'pay-center'}]}
    if (path === '/branches') return {branches: [{name: 'refs/heads/main'}]}
    if (path === '/search') return {matches: [{commit, path: 'src/big.ts', line: state.line, preview: 'hit'}]}
    if (path === '/open') {
      if (state.openOverride) {
        const overridden = state.openOverride(input, state)
        if (overridden !== undefined) return overridden
      }
      const start = Math.max(1, input.startLine)
      const end = Math.min(state.totalLines, input.endLine)
      if (start > state.totalLines) return state.echo ? {content: '', startLine: input.startLine, endLine: input.endLine} : {content: ''}
      const content = Array.from({length: end - start + 1}, (_, offset) => state.lineText(start + offset)).join('\n')
      const payload = {content}
      if (state.echo) Object.assign(payload, {startLine: start, endLine: end})
      if (state.truncated && end < state.totalLines) payload.truncated = true
      return payload
    }
    throw new Error(`unexpected ${path}`)
  }
  const resolver = new Resolver((path, input) => call(path, input), () => [])
  return {tool: new CodeTool(resolver, call, () => 'https://10.0.0.1:7443'), calls, state}
}

function parse(value) {
  return JSON.parse(value)
}

async function confirm(tool) {
  const repo = parse(await tool.execute({repo: 'pay-center'}, {}))
  const branch = parse(await tool.execute({resolutionId: repo.resolutionId, optionValue: repo.ask.options[0].value}, {}))
  return parse(await tool.execute({resolutionId: branch.resolutionId, optionValue: branch.ask.options[0].value}, {}))
}

async function firstHitRef(tool) {
  const searched = parse(await tool.execute({query: 'hit'}, {}))
  return searched.matches[0].ref
}

/** 取 content 里实际展示的文件行号（忽略「内容已截断」等提示行）。 */
function lineNums(content) {
  return content.split('\n').flatMap(line => {
    const matched = /^L(\d+)/.exec(line)
    return matched ? [Number(matched[1])] : []
  })
}

test('forward continuation starts right after the delivered window and stops at EOF', async () => {
  const {tool, calls} = harness()
  await confirm(tool)
  const hit = await firstHitRef(tool)
  const first = parse(await tool.execute({ref: hit}, {}))
  assert.equal(first.status, 'ok')
  assert.equal(first.startLine, 480)
  assert.equal(first.endLine, 579)
  assert.equal(first.truncated, true)
  assert.match(first.more.next, /^f_[0-9a-f]{8}$/)
  assert.match(first.more.prev, /^f_[0-9a-f]{8}$/)
  assert.match(first.next, /more\.next/)
  assert.equal(lineNums(first.content)[0], 480)
  assert.equal(lineNums(first.content).at(-1), 579)

  const second = parse(await tool.execute({ref: first.more.next}, {}))
  assert.equal(second.status, 'ok')
  assert.equal(second.startLine, 580)
  assert.equal(second.endLine, 879)
  const secondLines = lineNums(second.content)
  assert.equal(secondLines[0], 580)
  assert.equal(secondLines.at(-1), 879)
  const firstLines = lineNums(first.content)
  const seen = new Set([...firstLines, ...secondLines])
  assert.equal(seen.size, firstLines.length + secondLines.length, '相邻窗口不能重叠')

  const third = parse(await tool.execute({ref: second.more.next}, {}))
  assert.equal(third.status, 'ok')
  assert.equal(third.startLine, 880)
  assert.equal(third.endLine, 1000)
  assert.equal(third.more?.next, undefined, '到文件末尾后不再发 next')
  assert.ok(third.more?.prev, '文件开头之前仍有内容，prev 仍在')
  assert.equal(third.next, '续读再传 code({ref: more.prev})，同一 commit。')
  assert.equal(lineNums(third.content).at(-1), 1000)

  for (const item of calls.filter(call => call.path === '/open')) {
    assert.ok(item.input.endLine - item.input.startLine + 1 <= 300, '续读窗口不超过 300 行')
  }
})

test('backward continuation walks to line 1 with no gap and no repeat', async () => {
  const {tool} = harness()
  await confirm(tool)
  const hit = await firstHitRef(tool)
  const first = parse(await tool.execute({ref: hit}, {}))
  const seen = new Set(lineNums(first.content))
  let current = first
  let guard = 0
  while (current.more?.prev && guard < 10) {
    current = parse(await tool.execute({ref: current.more.prev}, {}))
    assert.equal(current.status, 'ok')
    for (const line of lineNums(current.content)) {
      assert.equal(seen.has(line), false, `第 ${line} 行被重复交付`)
      seen.add(line)
    }
    guard += 1
  }
  assert.equal(guard, 2, '579 行只需两步能回到第 1 行')
  assert.equal(current.startLine, 1)
  assert.equal(current.more?.prev, undefined)
  assert.equal(seen.size, 579)
  for (let line = 1; line <= 579; line += 1) assert.ok(seen.has(line), `缺少第 ${line} 行`)
})

test('character-budget clipping hands off exactly at the first undelivered line', async () => {
  const {tool, calls} = harness({line: 300, lineText: n => `L${n}-${'x'.repeat(1000)}`})
  await confirm(tool)
  const hit = await firstHitRef(tool)

  // head 分支：命中行落在保留的头部里，省略的是窗口后半段。
  const head = parse(await tool.execute({ref: hit}, {}))
  assert.equal(head.status, 'ok')
  assert.equal(head.contentTruncated, true)
  const headShown = lineNums(head.content)
  assert.equal(headShown[0], 280)
  assert.ok(headShown.at(-1) < 379, '长行触发字符上限，窗口后半段应被省略')
  assert.ok(head.more?.prev, '窗口从第 280 行起，之前的内容仍可续读')
  assert.match(head.more.next, /^f_[0-9a-f]{8}$/)
  const headNext = parse(await tool.execute({ref: head.more.next}, {}))
  assert.equal(calls.at(-1).input.startLine, headShown.at(-1) + 1, 'next 从实际展示的最后一行之后接')
  assert.equal(headNext.startLine, headShown.at(-1) + 1)

  // tail 分支：命中行超出头部预算，保留命中行附近的尾部，头部被省略。
  const tail = parse(await tool.execute({ref: hit, before: 100, after: 50}, {}))
  assert.equal(tail.status, 'ok')
  assert.equal(tail.contentTruncated, true)
  const tailShown = lineNums(tail.content)
  const firstShown = tailShown[0]
  const lastShown = tailShown.at(-1)
  assert.equal(lastShown, 300, '命中行必须保留在展示内容里')
  assert.ok(firstShown > 200, '尾部裁剪会省略窗口开头')

  const next = parse(await tool.execute({ref: tail.more.next}, {}))
  assert.equal(calls.at(-1).input.startLine, lastShown + 1, 'next 从实际展示的最后一行之后接')
  assert.equal(next.startLine, lastShown + 1)
  assert.equal(lineNums(next.content)[0], lastShown + 1)

  const prev = parse(await tool.execute({ref: tail.more.prev}, {}))
  assert.equal(calls.at(-1).input.endLine, firstShown - 1, 'prev 在实际展示的第一行之前结束')
  assert.equal(prev.endLine, firstShown - 1)
  assert.equal(lineNums(prev.content).at(-1), firstShown - 1)
})

test('an old node without echoed window or truncated never gets a guessed next', async () => {
  const start = harness({echo: false, truncated: false, line: 1, totalLines: 1000})
  start.state.openOverride = () => ({content: 'L1\nL2\nL3'})
  await confirm(start.tool)
  const hit = await firstHitRef(start.tool)
  const opened = parse(await start.tool.execute({ref: hit}, {}))
  assert.equal(opened.status, 'ok')
  assert.equal(opened.more, undefined)
  assert.equal(opened.next, undefined)

  const middle = harness({echo: false, truncated: false, line: 500})
  middle.state.openOverride = () => ({content: 'L480\nL481'})
  await confirm(middle.tool)
  const midHit = await firstHitRef(middle.tool)
  const midOpened = parse(await middle.tool.execute({ref: midHit}, {}))
  assert.equal(midOpened.status, 'ok')
  assert.equal(midOpened.more.next, undefined, '没有 truncated 不能猜后面还有内容')
  assert.ok(midOpened.more.prev, '首行之前有行是已知事实，可以发 prev')
})

test('a continuation ref ignores valid before/after and still rejects invalid ones', async () => {
  const {tool, calls} = harness()
  await confirm(tool)
  const hit = await firstHitRef(tool)
  const first = parse(await tool.execute({ref: hit}, {}))
  const nextRef = first.more.next

  const ignored = parse(await tool.execute({ref: nextRef, before: 5, after: 5}, {}))
  assert.equal(ignored.status, 'ok')
  assert.equal(calls.at(-1).input.startLine, 580)
  assert.equal(calls.at(-1).input.endLine, 879)

  const bad = parse(await tool.execute({ref: nextRef, before: 200, after: 200}, {}))
  assert.equal(bad.status, 'invalid')
  assert.equal(bad.field, 'after')
})

test('an empty continuation window reports the file tail instead of pretending evidence', async () => {
  const {tool, state} = harness()
  await confirm(tool)
  const hit = await firstHitRef(tool)
  const first = parse(await tool.execute({ref: hit}, {}))
  const nextRef = first.more.next
  state.openOverride = input => input.startLine === 580 ? {content: '', startLine: input.startLine, endLine: input.endLine} : undefined
  const empty = parse(await tool.execute({ref: nextRef}, {}))
  assert.equal(empty.status, 'unknown')
  assert.match(empty.why, /续读窗口没有内容/)
  assert.equal(empty.commit, commit)

  const fresh = harness()
  fresh.state.openOverride = () => ({})
  await confirm(fresh.tool)
  const freshHit = await firstHitRef(fresh.tool)
  const plain = parse(await fresh.tool.execute({ref: freshHit}, {}))
  assert.equal(plain.status, 'unknown')
  assert.match(plain.why, /节点未返回内容/)
})

test('a continuation ref keeps task provenance and can be read concurrently', async () => {
  const {tool} = harness()
  await confirm(tool)
  const searched = parse(await tool.execute({query: 'hit'}, {taskId: 'task-20261218-aaaaaaa1'}))
  const hit = searched.matches[0].ref
  const first = parse(await tool.execute({ref: hit}, {taskId: 'task-20261218-aaaaaaa1'}))
  const nextRef = first.more.next

  const inherited = parse(await tool.execute({ref: nextRef}, {}))
  assert.equal(inherited.taskId, 'task-20261218-aaaaaaa1')
  assert.equal(inherited.sourceTaskId, undefined)

  const borrowed = parse(await tool.execute({ref: nextRef}, {taskId: 'task-20261218-bbbbbbb2'}))
  assert.equal(borrowed.taskId, 'task-20261218-bbbbbbb2')
  assert.equal(borrowed.sourceTaskId, 'task-20261218-aaaaaaa1')

  const [left, right] = await Promise.all([
    tool.execute({ref: nextRef}, {}),
    tool.execute({ref: nextRef}, {}),
  ])
  const a = parse(left)
  const b = parse(right)
  assert.equal(a.status, 'ok')
  assert.equal(b.status, 'ok')
  assert.equal(a.startLine, b.startLine)
  assert.equal(a.endLine, b.endLine)
  assert.equal(a.content, b.content)
})

test('a continuation ref works inside a refs batch beside a hit ref', async () => {
  const {tool, calls} = harness()
  await confirm(tool)
  const hit = await firstHitRef(tool)
  const first = parse(await tool.execute({ref: hit}, {}))
  const batch = parse(await tool.execute({refs: [hit, first.more.next]}, {}))
  assert.equal(batch.status, 'ok')
  assert.equal(batch.count, 2)
  assert.equal(batch.opened, 2)
  assert.equal(calls.filter(call => call.path === '/open').length, 3)
  assert.equal(batch.results[0].startLine, 480)
  assert.equal(batch.results[1].startLine, 580)
  assert.match(batch.results[1].more.next, /^f_[0-9a-f]{8}$/)
})
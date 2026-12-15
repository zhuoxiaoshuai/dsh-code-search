import {test} from 'node:test'
import assert from 'node:assert/strict'
import {CodeTool} from '../src/code-tool.ts'
import {DiagnosticError, diagnostic} from '../src/diagnostics.ts'
import {Resolver} from '../src/resolver.ts'

const repoId = 'a'.repeat(64)
const gitUrl = 'https://git.example/team/pay-center'
const nodeUrl = 'https://10.0.0.1:7443'

function nodeError(reason) {
  return new DiagnosticError(diagnostic(reason, reason, 'node', undefined, undefined))
}

function harness(overrides = {}, options = {}) {
  const calls = []
  const call = async (path, input, timeoutMs) => {
    calls.push({path, input, timeoutMs})
    const handler = overrides[path.slice(1)]
    if (handler) return handler(input, calls)
    if (path === '/repos') {
      const list = [{repoId, gitUrl, name: 'pay-center'}]
      return {repositories: input.keyword ? list.filter(item => item.name.includes(input.keyword)) : list}
    }
    if (path === '/branches') {
      const branches = [{name: 'refs/heads/master'}, {name: 'refs/heads/main'}]
      return {branches: input.keyword ? branches.filter(item => item.name.includes(input.keyword)) : branches}
    }
    if (path === '/search') return {matches: [{commit: 'b'.repeat(40), path: 'src/pay.ts', line: 3, preview: 'const count = 1'}]}
    if (path === '/open') return {content: 'const count = 1', commit: input.commit, startLine: input.startLine, endLine: input.endLine}
    if (path === '/sync') return {status: 'READY'}
    throw new Error(`unexpected ${path}`)
  }
  const resolver = new Resolver((path, input) => call(path, input), () => [])
  return {tool: new CodeTool(resolver, call, () => nodeUrl, undefined, options), calls}
}

function parse(value) {
  return JSON.parse(value)
}

test('should list repository cards when no repository is given', async () => {
  const {tool} = harness()
  const result = parse(await tool.execute({}, {}))
  assert.equal(result.status, 'need_repo')
  assert.equal(result.ask.options[0].label, 'pay-center')
  assert.equal(result.ticket, undefined)
  assert.match(result.taskId, /^task-\d{8}-[0-9a-f]{8}$/)
})

test('should search with the stashed query after the branch confirmation', async () => {
  const {tool, calls} = harness()
  const first = parse(await tool.execute({repo: 'pay', query: 'count'}, {}))
  assert.equal(first.status, 'need_repo')

  const second = parse(await tool.execute({resolutionId: first.resolutionId, optionValue: first.ask.options[0].value}, {}))
  assert.equal(second.status, 'need_branch')

  const third = parse(await tool.execute({resolutionId: second.resolutionId, optionValue: second.ask.options[0].value}, {}))
  assert.equal(third.status, 'ready')
  assert.equal(third.query, 'count')
  assert.match(third.matches[0].ref, /^f_[0-9a-f]{8}$/)
  assert.equal(third.matches[0].preview, 'const count = 1')
  assert.equal(third.matches[0].commit, 'b'.repeat(40))
  assert.match(third.taskId, /^task-/)
  assert.equal('ticket' in third, false)
  assert.equal(calls.at(-1).path, '/search')
  assert.equal(calls.at(-1).input.query, 'count')
})

test('should open the stored commit without asking for commit or path', async () => {
  const {tool, calls} = harness()
  const ready = await confirm(tool)
  const searched = parse(await tool.execute({query: 'count'}, {}))
  const opened = parse(await tool.execute({ref: searched.matches[0].ref}, {}))
  assert.equal(opened.status, 'ok')
  assert.equal(opened.path, 'src/pay.ts')
  assert.equal(opened.content, 'const count = 1')
  assert.equal(calls.at(-1).path, '/open')
  assert.equal(calls.at(-1).input.commit, 'b'.repeat(40))
  assert.equal(calls.at(-1).input.path, 'src/pay.ts')
})

test('should sync once and retry when the branch is not indexed (asyncIndexing off)', async () => {
  let searches = 0
  const {tool, calls} = harness({
    search: () => {
      searches += 1
      if (searches === 1) throw nodeError('INDEX_PENDING')
      return {matches: [{commit: 'b'.repeat(40), path: 'src/pay.ts', line: 3, preview: 'ok'}]}
    },
  }, {asyncIndexing: false})
  const ready = await confirm(tool)
  const result = parse(await tool.execute({query: 'count'}, {}))
  assert.equal(result.status, 'ready')
  assert.equal(result.matches.length, 1)
  assert.equal(calls.filter(call => call.path === '/sync').length, 1)
  assert.equal(calls.at(-1).path, '/search')
})

test('a pending index returns indexing immediately and syncs once in the background', async () => {
  let synced = false
  let releaseSync
  const syncJob = new Promise(resolve => {
    releaseSync = resolve
  })
  const matches = [{commit: 'b'.repeat(40), path: 'src/pay.ts', line: 3, preview: 'ok'}]
  const {tool, calls} = harness({
    search: () => {
      if (!synced) throw nodeError('INDEX_PENDING')
      return {matches}
    },
    sync: () => syncJob,
  })
  await confirm(tool)
  const first = parse(await tool.execute({query: 'count'}, {}))
  assert.equal(first.status, 'indexing')
  assert.equal(first.syncStarted, true)
  assert.equal(first.retryAfterMs, 60_000)
  // 同参数第二次：沿用进行中的同步，不再多打一次 /sync。
  const second = parse(await tool.execute({query: 'count'}, {}))
  assert.equal(second.status, 'indexing')
  assert.equal(second.syncStarted, false)
  assert.equal(calls.filter(call => call.path === '/sync').length, 1)

  synced = true
  releaseSync({status: 'READY'})
  await new Promise(resolve => setTimeout(resolve, 0))
  const third = parse(await tool.execute({query: 'count'}, {}))
  assert.equal(third.status, 'ready')
  assert.equal(third.matches.length, 1)
  assert.equal(calls.at(-1).path, '/search')
})

test('a failed background sync surfaces on the next search instead of crashing', async () => {
  let searches = 0
  const failures = []
  const {tool, calls} = harness({
    search: () => {
      searches += 1
      throw nodeError('INDEX_PENDING')
    },
    sync: async () => {
      throw nodeError('SERVICE_FAULT')
    },
  }, {onFailure: (error, operation) => failures.push({error, operation})})
  await confirm(tool)
  const first = parse(await tool.execute({query: 'count'}, {}))
  assert.equal(first.status, 'indexing')
  await new Promise(resolve => setTimeout(resolve, 0))
  const second = parse(await tool.execute({query: 'count'}, {}))
  assert.equal(second.status, 'error')
  assert.equal(second.reason, 'SERVICE_FAULT')
  assert.equal(second.syncStarted, undefined)
  assert.equal(searches, 2)
  assert.equal(calls.filter(call => call.path === '/sync').length, 1)
  assert.equal(failures.filter(item => item.operation === 'code').length, 1, '后台失败只记一条日志')
})

test('the failure memory expires so a later search may start the sync again', async () => {
  const {tool, calls} = harness({
    search: () => { throw nodeError('INDEX_PENDING') },
    sync: async () => { throw nodeError('SERVICE_FAULT') },
  })
  await confirm(tool)
  await tool.execute({query: 'count'}, {})
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(parse(await tool.execute({query: 'count'}, {})).status, 'error')

  const realNow = Date.now
  Date.now = () => realNow() + 61_000
  try {
    const retried = parse(await tool.execute({query: 'count'}, {}))
    assert.equal(retried.status, 'indexing')
    assert.equal(retried.syncStarted, true)
  } finally {
    Date.now = realNow
  }
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(calls.filter(call => call.path === '/sync').length, 2)
})

test('should carry one task id from search to open', async () => {
  const {tool} = harness()
  await confirm(tool)
  const searched = parse(await tool.execute({query: 'count'}, {taskId: 'task-20261202-demo'}))
  assert.equal(searched.taskId, 'task-20261202-demo')
  assert.equal(searched.matches[0].commit, 'b'.repeat(40))
  const opened = parse(await tool.execute({ref: searched.matches[0].ref}, {}))
  assert.equal(opened.taskId, 'task-20261202-demo')
  assert.equal(opened.commit, 'b'.repeat(40))
})

test('should report unknown when the node omits the matches array', async () => {
  const {tool} = harness({search: () => ({})})
  await confirm(tool)
  const result = parse(await tool.execute({query: 'count'}, {}))
  assert.equal(result.status, 'unknown')
  assert.match(result.why, /matches/)
})

test('should count hits the node returned without a fixed commit', async () => {
  const {tool} = harness({search: () => ({matches: [
    {commit: 'b'.repeat(40), path: 'src/pay.ts', line: 3, preview: 'const count = 1'},
    {path: 'src/legacy.ts', line: 5, preview: 'old'},
  ]})})
  await confirm(tool)
  const result = parse(await tool.execute({query: 'count'}, {}))
  assert.equal(result.status, 'ready')
  assert.equal(result.matches.length, 1)
  assert.equal(result.skipped, 1)
})

test('should report unknown when node hits lack a fixed commit', async () => {
  const {tool} = harness({search: () => ({matches: [{path: 'src/pay.ts', line: 3, preview: 'const count = 1'}]})})
  await confirm(tool)
  const result = parse(await tool.execute({query: 'count'}, {}))
  assert.equal(result.status, 'unknown')
  assert.equal(result.matches.length, 0)
  assert.equal(result.skipped, 1)
  assert.match(result.why, /commit/)
  assert.match(result.next, /dsh_hub_code_search/)
})

test('should reject commit strings that are not full git hashes', async () => {
  for (const commit of ['unknown', 'HEAD', 'zzzzzzzz', 'b'.repeat(39)]) {
    const {tool} = harness({search: () => ({matches: [{commit, path: 'src/pay.ts', line: 3, preview: 'x'}]})})
    await confirm(tool)
    const result = parse(await tool.execute({query: 'count'}, {}))
    assert.equal(result.status, 'unknown', `${commit} 不应被当成固定版本`)
    assert.equal(result.matches.length, 0)
  }
})

test('should skip malformed match entries instead of failing the batch', async () => {
  const {tool} = harness({search: () => ({matches: [
    {commit: 'b'.repeat(40), path: 'src/ok.ts', line: 1, preview: 'ok'},
    null,
    {commit: 'b'.repeat(40), path: '', line: 2, preview: 'no path'},
    {commit: 'b'.repeat(40), path: 'src/zero.ts', line: 0, preview: 'bad line'},
    {commit: 'b'.repeat(40), path: 'src/fraction.ts', line: 3.5, preview: 'bad line'},
    {commit: 'b'.repeat(40), path: '   ', line: 2, preview: 'blank path'},
    {commit: 'b'.repeat(40), path: 'src/huge.ts', line: 1e308, preview: 'bad line'},
  ]})})
  await confirm(tool)
  const result = parse(await tool.execute({query: 'count'}, {}))
  assert.equal(result.status, 'ready')
  assert.equal(result.matches.length, 1)
  assert.equal(result.skipped, 6)
  assert.equal(result.matches[0].path, 'src/ok.ts')
})

test('should find a valid hit after more than one window of invalid hits', async () => {
  const malformed = Array.from({length: 20}, (_, index) => ({commit: 'unknown', path: `bad/${index}.ts`, line: 1, preview: 'bad'}))
  const {tool} = harness({search: () => ({matches: [
    ...malformed,
    {commit: 'b'.repeat(40), path: 'src/good.ts', line: 3, preview: 'ok'},
  ]})})
  await confirm(tool)
  const result = parse(await tool.execute({query: 'count'}, {}))
  assert.equal(result.status, 'ready')
  assert.equal(result.matches.length, 1)
  assert.equal(result.matches[0].path, 'src/good.ts')
  assert.equal(result.skipped, 20)
})

test('should keep the requested window when the node reports invalid line numbers', async () => {
  for (const window of [{startLine: -1, endLine: 0}, {startLine: 1e308, endLine: 1e308}]) {
    const {tool} = harness({open: () => ({content: 'const count = 1', commit: 'b'.repeat(40), ...window})})
    await confirm(tool)
    const searched = parse(await tool.execute({query: 'count'}, {}))
    const opened = parse(await tool.execute({ref: searched.matches[0].ref}, {}))
    assert.equal(opened.status, 'ok')
    assert.equal(opened.startLine, 1)
    assert.equal(opened.endLine, 100)
  }
})

test('should accept a node that echoes no window at all, at the requested window', async () => {
  const {tool} = harness({open: () => ({content: 'const count = 1', commit: 'b'.repeat(40)})})
  await confirm(tool)
  const searched = parse(await tool.execute({query: 'count'}, {}))
  const opened = parse(await tool.execute({ref: searched.matches[0].ref}, {}))
  assert.equal(opened.status, 'ok', '不回显行号是兼容取舍，不是失败')
  assert.equal(opened.startLine, 1)
  assert.equal(opened.endLine, 100)
})

test('should accept an echoed window inside the requested range', async () => {
  const {tool} = harness({open: () => ({content: 'const count = 1', commit: 'b'.repeat(40), startLine: 1, endLine: 60})})
  await confirm(tool)
  const searched = parse(await tool.execute({query: 'count'}, {}))
  const opened = parse(await tool.execute({ref: searched.matches[0].ref}, {}))
  assert.equal(opened.status, 'ok')
  assert.equal(opened.startLine, 1)
  assert.equal(opened.endLine, 60)
})

test('should reject an echoed window outside the requested range', async () => {
  for (const window of [{startLine: 1_000_000, endLine: 1_000_099}, {startLine: 30, endLine: 129}]) {
    const {tool} = harness({open: () => ({content: 'const count = 1', commit: 'b'.repeat(40), ...window})})
    await confirm(tool)
    const searched = parse(await tool.execute({query: 'count'}, {}))
    const opened = parse(await tool.execute({ref: searched.matches[0].ref}, {}))
    assert.equal(opened.status, 'unknown')
    assert.match(opened.why, /行号窗口/)
  }
})

test('should point to the code gateway when the search backend is unavailable', async () => {
  const {tool} = harness({search: () => { throw nodeError('ZOEKT_UNAVAILABLE') }})
  await confirm(tool)
  const result = parse(await tool.execute({query: 'count'}, {}))
  assert.equal(result.status, 'unavailable')
  assert.match(result.next, /dsh_hub_code_search/)
})

test('should not present an empty node response as fixed evidence', async () => {
  for (const payload of [{}, {content: ''}]) {
    const {tool} = harness({open: () => payload})
    await confirm(tool)
    const searched = parse(await tool.execute({query: 'count'}, {}))
    const opened = parse(await tool.execute({ref: searched.matches[0].ref}, {}))
    assert.equal(opened.status, 'unknown')
    assert.match(opened.why, /未返回内容/)
    assert.equal(opened.commit, 'b'.repeat(40))
  }
})

test('should reject a commit the node did not honor', async () => {
  const {tool} = harness({open: input => ({content: 'x', commit: 'c'.repeat(40), startLine: input.startLine, endLine: input.endLine})})
  await confirm(tool)
  const searched = parse(await tool.execute({query: 'count'}, {}))
  const opened = parse(await tool.execute({ref: searched.matches[0].ref}, {}))
  assert.equal(opened.status, 'unknown')
  assert.match(opened.why, /commit/)
})

test('CS-02: content without an echoed commit is not fixed-version evidence', async () => {
  const {tool} = harness({open: input => ({content: 'const count = 1', startLine: input.startLine, endLine: input.endLine})})
  await confirm(tool)
  const searched = parse(await tool.execute({query: 'count'}, {}))
  const opened = parse(await tool.execute({ref: searched.matches[0].ref}, {}))
  assert.equal(opened.status, 'unknown', '节点未回显 commit 时不能回 ok')
  assert.match(opened.why, /未回显 commit/)
  assert.match(opened.why, /固定版本/)
  assert.equal('content' in opened, false, '未确认固定版本的内容不得返回正文')
  assert.equal(opened.commit, 'b'.repeat(40), '回执里的 commit 仍是请求的那个，但不代表内容来自它')
  assert.match(opened.next, /重新检索/)
})

test('CS-02: an echoed commit matching the request keeps the content', async () => {
  const {tool} = harness({open: input => ({content: 'const count = 1', commit: input.commit, startLine: input.startLine, endLine: input.endLine})})
  await confirm(tool)
  const searched = parse(await tool.execute({query: 'count'}, {}))
  const opened = parse(await tool.execute({ref: searched.matches[0].ref}, {}))
  assert.equal(opened.status, 'ok')
  assert.equal(opened.content, 'const count = 1')
  assert.equal(opened.commit, 'b'.repeat(40))
})

test('CS-02: an echoed commit differing from the request stays unknown', async () => {
  const {tool} = harness({open: input => ({content: 'const count = 1', commit: 'c'.repeat(40), startLine: input.startLine, endLine: input.endLine})})
  await confirm(tool)
  const searched = parse(await tool.execute({query: 'count'}, {}))
  const opened = parse(await tool.execute({ref: searched.matches[0].ref}, {}))
  assert.equal(opened.status, 'unknown')
  assert.match(opened.why, /不一致/)
  assert.equal('content' in opened, false)
})

test('should expose the source task when a ref is reused by another task', async () => {
  const {tool} = harness()
  await confirm(tool)
  const searched = parse(await tool.execute({query: 'count'}, {taskId: 'task-20261202-source'}))
  const opened = parse(await tool.execute({ref: searched.matches[0].ref}, {taskId: 'task-20261202-next'}))
  assert.equal(opened.taskId, 'task-20261202-next')
  assert.equal(opened.sourceTaskId, 'task-20261202-source')
})

test('a server-side failure is reported as an error without the gateway detour', async () => {
  const {tool} = harness({search: () => { throw nodeError('SERVICE_FAULT') }})
  await confirm(tool)
  const result = parse(await tool.execute({query: 'count'}, {}))
  assert.equal(result.status, 'error')
  assert.equal(result.next.includes('dsh_hub_code_search'), false, '服务端 500 不该把整条链路导向代码网关')
  assert.match(result.next, /requestId|告知/)

  const transport = harness({search: () => { throw nodeError('CONNECTION_REFUSED') }})
  await confirm(transport.tool)
  const down = parse(await transport.tool.execute({query: 'count'}, {}))
  assert.equal(down.status, 'unavailable')
  assert.equal(down.nodeUrl, nodeUrl)
  assert.match(down.next, /dsh_hub_code_search/)
})

test('should report node failures as unavailable without switching tools', async () => {
  const {tool, calls} = harness({
    repos: () => { throw nodeError('TIMEOUT') },
  })
  const result = parse(await tool.execute({repo: 'pay'}, {}))
  assert.equal(result.status, 'unavailable')
  assert.equal(result.nodeUrl, nodeUrl)
  assert.match(result.next, /不要立刻用同一参数重试/)
  assert.match(result.next, /dsh_hub_code_search/)
  assert.match(result.taskId, /^task-/)
  assert.equal(calls.length, 1)
})

test('should blame the node dependency instead of the local network', async () => {
  const {tool} = harness({
    repos: () => { throw nodeError('DEPENDENCY_UNAVAILABLE') },
  })
  const result = parse(await tool.execute({repo: 'pay'}, {}))
  assert.equal(result.status, 'unavailable')
  assert.match(result.why, /节点已响应/)
  assert.match(result.next, /requestId/)
  assert.match(result.next, /不要用同一参数重试/)
  assert.equal('error' in result, false)
  assert.equal('reason' in result, false)
})

test('a failed call reports once through the failure hook', async () => {
  let failures = 0
  const {tool} = harness({repos: () => { throw nodeError('SERVICE_FAULT') }}, {onFailure: () => { failures += 1 }})
  const result = parse(await tool.execute({repo: 'pay'}, {}))
  assert.equal(result.status, 'error')
  assert.equal(failures, 1, '外露失败只上报一次，避免与节点层重复')
})

test('should explain denied access without echoing an error code', async () => {
  const {tool} = harness({repos: () => { throw nodeError('ACCESS_DENIED') }})
  const result = parse(await tool.execute({repo: 'pay'}, {}))
  assert.equal(result.status, 'error')
  assert.match(result.why, /权限|拒绝/)
  assert.match(result.next, /告知用户/)
  assert.equal('error' in result, false)
})

test('should reject a non-string repository instead of listing everything', async () => {
  const {tool, calls} = harness()
  const result = parse(await tool.execute({repo: 42}, {}))
  assert.equal(result.status, 'invalid')
  assert.equal(result.field, 'repo')
  assert.equal(calls.length, 0)
})

test('should expose only the exception type for an unexpected failure', async () => {
  const {tool} = harness({repos: () => { throw new TypeError('boom') }})
  const result = parse(await tool.execute({repo: 'pay'}, {}))
  assert.equal(result.status, 'error')
  assert.equal(result.causeType, 'TypeError')
  assert.match(result.why, /没有更多可用的原因信息/)
  assert.equal(result.why.includes('boom'), false)
})

test('should locate a fuzzy repository and fuzzy branch from one phrase', async () => {
  const {tool} = harness({
    repos: input => input.keyword
      ? {repositories: []}
      : {repositories: [{repoId, gitUrl: 'https://git.example/team/nl_onilon', name: 'nl_onilon'}]},
    branches: () => ({branches: [{name: 'refs/heads/SIT/sit_focus'}]}),
  })
  const first = parse(await tool.execute({repo: 'onlion', branch: 'sit'}, {}))
  assert.equal(first.status, 'need_repo')
  assert.equal(first.ask.options[0].label, 'nl_onilon')

  const branch = parse(await tool.execute({resolutionId: first.resolutionId, optionValue: first.ask.options[0].value}, {}))
  assert.equal(branch.status, 'need_branch')
  assert.equal(branch.ask.options[0].label, 'SIT/sit_focus')

  const ready = parse(await tool.execute({resolutionId: branch.resolutionId, optionValue: branch.ask.options[0].value}, {}))
  assert.equal(ready.status, 'ready')
  assert.equal(ready.branch, 'SIT/sit_focus')
  assert.match(ready.announce, /nl_onilon/)
})

test('should confirm the inferred repository and branch before searching', async () => {
  const {tool, calls} = harness({
    repos: input => input.keyword
      ? {repositories: []}
      : {repositories: [{repoId, gitUrl: 'https://git.bj.bob.test/osc/IS-252/NL_online.git', name: 'NL_online'}]},
    branches: input => ({branches: input.keyword === 'sit' ? [{name: 'refs/heads/SIT/sit_focus'}] : []}),
  })
  const card = parse(await tool.execute({text: 'online sit', query: 'CharaterDataReqEntity'}, {}))
  assert.equal(card.status, 'need_branch')
  assert.equal(card.ask.options[0].label, 'SIT/sit_focus')
  assert.match(card.ask.question, /NL_online/)
  assert.equal(calls.some(call => call.path === '/search'), false)

  const result = parse(await tool.execute({resolutionId: card.resolutionId, optionValue: card.ask.options[0].value}, {}))
  assert.equal(result.status, 'ready')
  assert.equal(result.repo.name, 'NL_online')
  assert.equal(result.branch, 'SIT/sit_focus')
  assert.equal(result.matches.length, 1)
  assert.equal(calls.at(-1).path, '/search')
})

test('should resolve the card its resolution id belongs to instead of mixing candidates', async () => {
  const {tool} = harness()
  const first = parse(await tool.execute({repo: 'pay-center'}, {}))
  const second = parse(await tool.execute({repo: 'pay-center'}, {}))
  assert.notEqual(first.resolutionId, second.resolutionId)
  // 每张卡片按自己的 resolutionId 作答：旧卡片仍解析它自己那一步，不会跳到新卡片的候选。
  const resolved = parse(await tool.execute({resolutionId: first.resolutionId, optionValue: first.ask.options[0].value}, {}))
  assert.equal(resolved.status, 'need_branch')

  const unknown = parse(await tool.execute({resolutionId: 'r_0123456789ab', optionValue: 'x'}, {}))
  assert.equal(unknown.status, 'expired')
})

test('should return a friendly message when the ref expired', async () => {
  const {tool} = harness()
  const result = parse(await tool.execute({ref: 'f_deadbeef'}, {}))
  assert.equal(result.status, 'expired')
  assert.match(result.next, /重新传 repo/)
})

test('should report not_found when the node has no repositories', async () => {
  const {tool} = harness({repos: () => ({repositories: []})})
  const result = parse(await tool.execute({}, {}))
  assert.equal(result.status, 'not_found')
})

test('an unparseable /repos payload is unavailable instead of an empty node', async () => {
  // 结构不可解析 ≠ 没配置仓库：前者可以重试并核对地址/版本，后者才是 not_found。
  for (const payload of [{items: []}, {}, {repositories: 'nope'}]) {
    const {tool} = harness({repos: () => payload})
    const result = parse(await tool.execute({}, {}))
    assert.equal(result.status, 'unavailable', JSON.stringify(payload))
    assert.match(result.why, /回包|预期/)
    assert.equal(result.next.includes('GIT_CONFIG_FILE'), false, '不是仓库配置问题，不能指向 GIT_CONFIG_FILE')
    assert.equal(result.next.includes('不要重试'), false, '回包不可解析允许重试')
  }
})

test('a keyword lookup falls through to the full list and still reports unavailable', async () => {
  const {tool, calls} = harness({repos: () => ({items: []})})
  const result = parse(await tool.execute({repo: 'pay', query: 'count'}, {}))
  assert.equal(result.status, 'unavailable')
  assert.equal(calls.some(call => call.path === '/search'), false)
})

test('should reuse the confirmed target for a follow-up query', async () => {
  const {tool, calls} = harness()
  const ready = await confirm(tool)
  const result = parse(await tool.execute({query: 'refund'}, {}))
  assert.equal(result.status, 'ready')
  assert.equal(calls.at(-1).input.query, 'refund')
  assert.equal(calls.at(-1).input.repoId, repoId)
})

/** 走完仓库与分支两张卡片，返回 ready 的空查询结果。 */
async function confirm(tool) {
  const repo = parse(await tool.execute({repo: 'pay-center'}, {}))
  const branch = parse(await tool.execute({resolutionId: repo.resolutionId, optionValue: repo.ask.options[0].value}, {}))
  return parse(await tool.execute({resolutionId: branch.resolutionId, optionValue: branch.ask.options[0].value}, {}))
}

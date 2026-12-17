import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Resolver} from '../src/resolver.ts'
import {DiagnosticError, diagnostic} from '../src/diagnostics.ts'

const ids = {pay: 'a'.repeat(64), gateway: 'b'.repeat(64), user: 'c'.repeat(64)}
const payUrl = 'https://git.example/team/pay-center'
const gatewayUrl = 'https://git.example/team/pay-gateway'
const userUrl = 'https://git.example/team/user-service'

function repoList() {
  return [
    {repoId: ids.pay, gitUrl: payUrl, branches: [
      {name: 'refs/heads/master', lastUpdated: '1700000000 +0000'},
      {name: 'refs/heads/main'},
      {name: 'refs/heads/release/1.0', lastUpdated: '1690000000 +0000'},
    ]},
    {repoId: ids.gateway, gitUrl: gatewayUrl, branches: [{name: 'refs/heads/main'}]},
    {repoId: ids.user, gitUrl: userUrl, branches: []},
  ]
}

function shortName(url) {
  return url.slice(url.lastIndexOf('/') + 1)
}

function setup(aliases = []) {
  let repoCalls = 0
  let branchCalls = 0
  const resolver = new Resolver(
    async (path, input) => {
      if (path === '/repos') {
        repoCalls += 1
        const list = repoList().map(repo => ({repoId: repo.repoId, gitUrl: repo.gitUrl, name: shortName(repo.gitUrl)}))
        return {repositories: input.keyword ? list.filter(repo => repo.name.includes(input.keyword)) : list}
      }
      if (path === '/branches') {
        branchCalls += 1
        const repo = repoList().find(item => item.repoId === input.repoId)
        const branches = repo ? repo.branches : []
        const matched = input.keyword ? branches.filter(item => item.name.includes(input.keyword)) : branches
        return {branches: input.keyword ? [...matched].sort((a, b) => a.name.localeCompare(b.name)) : matched}
      }
      throw new DiagnosticError(diagnostic('INVALID_REQUEST', 'INVALID_REQUEST', 'node'))
    },
    () => aliases,
  )
  return {resolver, calls: () => repoCalls, attempts: () => branchCalls}
}

test('a fuzzy repository search asks for confirmation even with one hit', async () => {
  const {resolver, calls} = setup()
  const first = await resolver.resolve({intent: 'user-service'})
  assert.equal(first.status, 'need_repo')
  assert.equal(first.ask.options.length, 1)
  assert.equal(first.ask.options[0].label, 'user-service')
  assert.equal(calls(), 1)

  const second = await resolver.resolve({resolutionId: first.resolutionId, optionValue: first.ask.options[0].value})
  assert.equal(second.status, 'need_branch')
  assert.equal(second.repo, 'user-service')
  assert.deepEqual(second.ask.options, [])

  const third = await resolver.resolve({resolutionId: second.resolutionId, branchName: 'release/7.0'})
  assert.equal(third.status, 'ready')
  assert.equal(third.branch, 'release/7.0')
  assert.equal(resolver.tickets.read(third.ticket).branch, 'refs/heads/release/7.0')
})

test('repository and branch choices produce a ticket and an announcement', async () => {
  const {resolver} = setup()
  const first = await resolver.resolve({intent: 'pay-center'})
  assert.equal(first.ask.options[0].label, 'pay-center')

  const second = await resolver.resolve({resolutionId: first.resolutionId, optionValue: first.ask.options[0].value})
  assert.equal(second.status, 'need_branch')
  assert.deepEqual(second.ask.options.map(item => item.label), ['master', 'main', 'release/1.0'])
  assert.match(second.ask.options[0].description, /建议分支/)

  const third = await resolver.resolve({resolutionId: second.resolutionId, optionValue: second.ask.options[2].value})
  assert.equal(third.status, 'ready')
  assert.equal(third.branch, 'release/1.0')
  assert.match(third.announce, /pay-center/)
  assert.match(third.announce, /release\/1\.0/)
  assert.deepEqual(resolver.tickets.read(third.ticket), {
    repoId: ids.pay, gitUrl: payUrl, branch: 'refs/heads/release/1.0',
  })
})

test('an exact branch name still asks for confirmation', async () => {
  const {resolver} = setup()
  const first = await resolver.resolve({intent: 'pay-center', branchName: 'master'})
  assert.equal(first.status, 'need_repo')
  const second = await resolver.resolve({resolutionId: first.resolutionId, optionValue: first.ask.options[0].value})
  assert.equal(second.status, 'need_branch')
  assert.equal(second.ask.options[0].label, 'master')
  assert.match(second.ask.question, /pay-center/)
  const third = await resolver.resolve({resolutionId: second.resolutionId, optionValue: second.ask.options[0].value})
  assert.equal(third.status, 'ready')
  assert.equal(third.branch, 'master')
})

test('an ambiguous branch name asks again with matching candidates', async () => {
  const {resolver} = setup()
  const first = await resolver.resolve({intent: 'pay-center', branchName: 'ma'})
  const second = await resolver.resolve({resolutionId: first.resolutionId, optionValue: first.ask.options[0].value})
  assert.equal(second.status, 'need_branch')
  assert.match(second.ask.question, /匹配到 2 个/)
  assert.deepEqual(second.ask.options.map(item => item.label), ['main', 'master'])

  const third = await resolver.resolve({resolutionId: second.resolutionId, optionValue: second.ask.options[1].value})
  assert.equal(third.status, 'ready')
  assert.equal(third.branch, 'master')
})

test('a single fuzzy branch match still asks for confirmation', async () => {
  const {resolver} = setup()
  const first = await resolver.resolve({intent: 'pay-center', branchName: 'release'})
  const second = await resolver.resolve({resolutionId: first.resolutionId, optionValue: first.ask.options[0].value})
  assert.equal(second.status, 'need_branch')
  assert.equal(second.ask.options[0].label, 'release/1.0')
  const third = await resolver.resolve({resolutionId: second.resolutionId, optionValue: second.ask.options[0].value})
  assert.equal(third.status, 'ready')
  assert.equal(third.branch, 'release/1.0')
})

test('an unknown branch name falls back to suggestions without a ticket', async () => {
  const {resolver} = setup()
  const first = await resolver.resolve({intent: 'pay-center'})
  const second = await resolver.resolve({resolutionId: first.resolutionId, optionValue: first.ask.options[0].value})
  const third = await resolver.resolve({resolutionId: second.resolutionId, branchName: 'nope'})
  assert.equal(third.status, 'need_branch')
  assert.match(third.ask.question, /没有找到分支/)
  assert.equal(third.ticket, undefined)
  assert.equal(third.ask.options.length > 0, true)
})

test('a unique alias with a branch still confirms the repository and branch', async () => {
  let calls = 0
  const resolver = new Resolver(
    async () => { calls += 1; throw new Error('node should not be called') },
    () => [{name: '支付中心', repoId: ids.pay, gitUrl: payUrl, branch: 'refs/heads/master'}],
  )
  const first = await resolver.resolve({intent: '支付中心'})
  assert.equal(first.status, 'need_branch')
  assert.equal(first.ask.options[0].label, 'master')
  assert.match(first.ask.question, /支付中心/)
  assert.equal(calls, 0)

  const result = await resolver.resolve({resolutionId: first.resolutionId, optionValue: first.ask.options[0].value})
  assert.equal(result.status, 'ready')
  assert.equal(result.branch, 'master')
  assert.match(result.announce, /别名：支付中心/)
  assert.equal(calls, 0)
  assert.deepEqual(resolver.tickets.read(result.ticket), {
    repoId: ids.pay, gitUrl: payUrl, branch: 'refs/heads/master',
  })
})

test('a unique alias without a branch asks the user to pick one', async () => {
  const {resolver, attempts} = setup([{name: '支付中心', repoId: ids.pay, gitUrl: payUrl}])
  const result = await resolver.resolve({intent: '支付中心'})
  assert.equal(result.status, 'need_branch')
  assert.equal(attempts(), 1)
  assert.deepEqual(result.ask.options.map(item => item.label), ['master', 'main', 'release/1.0'])

  const done = await resolver.resolve({resolutionId: result.resolutionId, optionValue: result.ask.options[0].value})
  assert.equal(done.status, 'ready')
  assert.match(done.announce, /别名：支付中心/)
})

test('multiple alias matches ask for repository confirmation', async () => {
  const {resolver} = setup([
    {name: '支付中心', repoId: ids.pay, gitUrl: payUrl},
    {name: '支付网关', repoId: ids.gateway, gitUrl: gatewayUrl},
  ])
  const result = await resolver.resolve({intent: '支付'})
  assert.equal(result.status, 'need_repo')
  const labels = result.ask.options.map(item => item.label)
  assert.deepEqual([...labels].sort(), ['支付中心', '支付网关'].sort())

  const chosen = result.ask.options[labels.indexOf('支付中心')]
  const next = await resolver.resolve({resolutionId: result.resolutionId, optionValue: chosen.value})
  assert.equal(next.status, 'need_branch')
  assert.equal(next.ask.options.length, 3)
})

test('an alias branch asks for confirmation after the repository choice', async () => {
  const {resolver} = setup([
    {name: '支付中心', repoId: ids.pay, gitUrl: payUrl, branch: 'refs/heads/main'},
    {name: '支付网关', repoId: ids.gateway, gitUrl: gatewayUrl, branch: 'refs/heads/main'},
  ])
  const result = await resolver.resolve({intent: '支付'})
  assert.equal(result.status, 'need_repo')
  const branch = await resolver.resolve({resolutionId: result.resolutionId, optionValue: result.ask.options[0].value})
  assert.equal(branch.status, 'need_branch')
  assert.equal(branch.ask.options[0].label, 'main')
  const ready = await resolver.resolve({resolutionId: branch.resolutionId, optionValue: branch.ask.options[0].value})
  assert.equal(ready.status, 'ready')
  assert.equal(ready.branch, 'main')
})

test('weak inputs and stale resolutions are rejected with actionable codes', async () => {
  const {resolver} = setup()
  await assert.rejects(resolver.resolve({}), error => error.diagnostic?.reason === 'RESOLVE_INVALID')
  await assert.rejects(
    resolver.resolve({resolutionId: 'r_000000000000'}),
    error => error.diagnostic?.reason === 'RESOLUTION_EXPIRED',
  )
  await assert.rejects(
    resolver.resolve({resolutionId: 'r_missing'}),
    error => error.diagnostic?.reason === 'RESOLVE_INVALID'
      && error.diagnostic.detail?.field === 'resolutionId',
  )
  const first = await resolver.resolve({intent: 'pay-center'})
  await assert.rejects(
    resolver.resolve({resolutionId: first.resolutionId, optionValue: 'repo:missing'}),
    error => error.diagnostic?.reason === 'RESOLVE_INVALID',
  )
  await assert.rejects(
    resolver.resolve({resolutionId: first.resolutionId}),
    error => error.diagnostic?.reason === 'RESOLVE_INVALID',
  )
  const nothing = await resolver.resolve({intent: '完全不存在'})
  assert.equal(nothing.status, 'need_repo')
  assert.equal(nothing.ask.options.length, 3)
  assert.equal(nothing.ticket, undefined)
})

test('an empty node reports not_found instead of an empty card', async () => {
  const resolver = new Resolver(async path => path === '/repos' ? {repositories: []} : {branches: []}, () => [])
  const nothing = await resolver.resolve({intent: '完全不存在'})
  assert.equal(nothing.status, 'not_found')
  assert.equal(nothing.ticket, undefined)
})

test('an older node without keyword support still resolves by full list', async () => {
  const calls = []
  const resolver = new Resolver(async (path, input) => {
    calls.push({path, input})
    if (path === '/repos') {
      if (input.keyword !== undefined) {
        throw new DiagnosticError(diagnostic('INVALID_REQUEST', 'INVALID_REQUEST', 'node'))
      }
      return {repositories: [{repoId: ids.pay, gitUrl: payUrl, name: 'pay-center'}]}
    }
    if (path === '/branches') return {branches: [{name: 'refs/heads/master'}]}
    throw new DiagnosticError(diagnostic('INVALID_REQUEST', 'INVALID_REQUEST', 'node'))
  }, () => [])
  const first = await resolver.resolve({intent: 'pay-center'})
  assert.equal(first.status, 'need_repo')
  assert.equal(first.ask.options[0].label, 'pay-center')
  assert.deepEqual(calls.map(call => call.path), ['/repos', '/repos'])
  assert.deepEqual(calls[1].input, {})
})

test('an older node without branches support still allows a manual branch', async () => {
  const resolver = new Resolver(async path => {
    if (path === '/repos') {
      return {repositories: [{repoId: ids.pay, gitUrl: payUrl, name: 'pay-center'}]}
    }
    throw new DiagnosticError(diagnostic('INVALID_REQUEST', 'INVALID_REQUEST', 'node'))
  }, () => [])
  const first = await resolver.resolve({intent: 'pay-center'})
  const second = await resolver.resolve({resolutionId: first.resolutionId, optionValue: first.ask.options[0].value})
  assert.equal(second.status, 'need_branch')
  assert.deepEqual(second.ask.options, [])
  assert.equal(second.repo, 'pay-center')

  const third = await resolver.resolve({resolutionId: second.resolutionId, branchName: 'master'})
  assert.equal(third.status, 'ready')
  assert.equal(third.branch, 'master')
})

test('stable option values replace index guessing', async () => {
  const {resolver} = setup()
  const first = await resolver.resolve({intent: 'pay-center'})
  assert.match(first.ask.options[0].value, /^repo:/)

  const second = await resolver.resolve({resolutionId: first.resolutionId, optionValue: first.ask.options[0].value})
  assert.equal(second.status, 'need_branch')
  assert.match(second.ask.options[0].value, /^refs\/heads\//)

  const third = await resolver.resolve({resolutionId: second.resolutionId, optionValue: second.ask.options[2].value})
  assert.equal(third.status, 'ready')
  assert.equal(third.branch, 'release/1.0')

  await assert.rejects(
    resolver.resolve({resolutionId: second.resolutionId, optionValue: 'branch:nope'}),
    error => error.diagnostic?.detail?.field === 'optionValue',
  )
})

test('a branch that exists only on the remote is offered and can be selected', async () => {
  // 回归：分支候选只来自节点 /branches；不能读本地检出的 refs/heads（只含已下载分支）。
  const remoteBranches = [
    {name: 'refs/heads/master', lastUpdated: '1700000000 +0000'},
    {name: 'refs/heads/feature/remote-only'},
    {name: 'refs/heads/release/2.0'},
  ]
  const resolver = new Resolver(async (path, input) => {
    if (path === '/repos') return {repositories: [{repoId: ids.pay, gitUrl: payUrl, name: 'pay-center'}]}
    if (path === '/branches') {
      const matched = input.keyword ? remoteBranches.filter(item => item.name.includes(input.keyword)) : remoteBranches
      return {branches: matched, total: matched.length, page: 1, pageSize: 100, hasMore: false}
    }
    throw new DiagnosticError(diagnostic('INVALID_REQUEST', 'INVALID_REQUEST', 'node'))
  })
  const first = await resolver.resolve({intent: 'pay-center'})
  assert.equal(first.status, 'need_repo')
  const second = await resolver.resolve({resolutionId: first.resolutionId, optionValue: first.ask.options[0].value})
  assert.equal(second.status, 'need_branch')
  assert.deepEqual(second.ask.options.map(item => item.label), ['master', 'feature/remote-only', 'release/2.0'])
  const third = await resolver.resolve({resolutionId: second.resolutionId, branchName: 'feature/remote-only'})
  assert.equal(third.status, 'ready')
  assert.equal(third.branch, 'feature/remote-only')
})

test('a remote-only branch hint is confirmed from the node branch list', async () => {
  const resolver = new Resolver(async (path, input) => {
    if (path === '/repos') return {repositories: [{repoId: ids.pay, gitUrl: payUrl, name: 'pay-center'}]}
    if (path === '/branches') {
      const names = ['master', 'feature/remote-only']
      const matched = input.keyword ? names.filter(name => name.includes(input.keyword)) : names
      return {branches: matched.map(name => ({name: `refs/heads/${name}`})), total: matched.length}
    }
    throw new DiagnosticError(diagnostic('INVALID_REQUEST', 'INVALID_REQUEST', 'node'))
  })
  const first = await resolver.resolve({intent: 'pay-center', branchName: 'remote-only'})
  assert.equal(first.status, 'need_repo')
  const second = await resolver.resolve({resolutionId: first.resolutionId, optionValue: first.ask.options[0].value})
  assert.equal(second.status, 'need_branch')
  assert.deepEqual(second.ask.options.map(item => item.label), ['feature/remote-only'])
  const third = await resolver.resolve({resolutionId: second.resolutionId, optionValue: second.ask.options[0].value})
  assert.equal(third.status, 'ready')
  assert.equal(third.branch, 'feature/remote-only')
})

test('a corrupt alias file does not block repository lookup', async () => {
  const {mkdtempSync, mkdirSync, writeFileSync, rmSync} = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const home = mkdtempSync(path.join(os.tmpdir(), 'dsh-home-'))
  mkdirSync(path.join(home, 'code-search'), {recursive: true})
  writeFileSync(path.join(home, 'code-search', 'aliases.json'), '{bad')
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const resolver = new Resolver(async p => p === '/repos'
      ? {repositories: [{repoId: 'a'.repeat(64), gitUrl: 'https://git.example/team/pay-center', name: 'pay-center'}]}
      : {branches: []})
    const result = await resolver.resolve({intent: 'pay-center'})
    assert.equal(result.status, 'need_repo')
    assert.equal(result.ask.options[0].label, 'pay-center')
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(home, {recursive: true, force: true})
  }
})

test('should carry next-step guidance when a resolution reaches each status', async () => {
  const {resolver} = setup()

  const needRepo = await resolver.resolve({intent: 'pay'})
  assert.equal(needRepo.status, 'need_repo')
  assert.match(needRepo.next, /optionValue/)
  assert.match(needRepo.next, /resolutionId/)

  const needBranch = await resolver.resolve({resolutionId: needRepo.resolutionId, optionValue: needRepo.ask.options[0].value})
  assert.equal(needBranch.status, 'need_branch')
  assert.match(needBranch.next, /optionValue/)
  assert.match(needBranch.next, /传 branch/)

  const ready = await resolver.resolve({resolutionId: needBranch.resolutionId, optionValue: needBranch.ask.options[0].value})
  assert.equal(ready.status, 'ready')
  assert.match(ready.next, /announce/)
  assert.match(ready.next, /query/)

  const emptyResolver = new Resolver(async path => path === '/repos' ? {repositories: []} : {branches: []}, () => [])
  const missing = await emptyResolver.resolve({intent: '完全不存在'})
  assert.equal(missing.status, 'not_found')
  assert.match(missing.next, /不要重试/)
})

/** 七个分支，第一页只放得下五个：release/2.0 与 release/3.0 落在卡片之外。 */
function wideBranchSetup() {
  const branches = ['master', 'main', 'feature/alpha', 'feature/beta', 'release/1.0', 'release/2.0', 'release/3.0']
    .map(name => ({name: `refs/heads/${name}`}))
  return new Resolver(async (path, input) => {
    if (path === '/repos') return {repositories: [{repoId: ids.pay, gitUrl: payUrl, name: 'pay-center'}]}
    if (path === '/branches') {
      const matched = input.keyword ? branches.filter(item => item.name.includes(input.keyword)) : branches
      return {branches: matched, total: matched.length, page: 1, pageSize: input.pageSize ?? 5, hasMore: false}
    }
    throw new DiagnosticError(diagnostic('INVALID_REQUEST', 'INVALID_REQUEST', 'node'))
  }, () => [])
}

test('a branch outside the visible card still asks for confirmation before a ticket', async () => {
  const resolver = wideBranchSetup()
  const repo = await resolver.resolve({intent: 'pay-center'})
  const card = await resolver.resolve({resolutionId: repo.resolutionId, optionValue: repo.ask.options[0].value})
  assert.equal(card.status, 'need_branch')
  const labels = card.ask.options.map(item => item.label)
  assert.equal(labels.includes('release/3.0'), false, '这一页看不到 release/3.0')

  const hidden = await resolver.resolve({resolutionId: card.resolutionId, branchName: 'release/3.0'})
  assert.equal(hidden.status, 'need_branch')
  assert.equal(hidden.ticket, undefined)
  assert.match(hidden.ask.question, /确认|匹配/)
  assert.deepEqual(hidden.ask.options.map(item => item.label), ['release/3.0'])

  const picked = await resolver.resolve({resolutionId: hidden.resolutionId, optionValue: hidden.ask.options[0].value})
  assert.equal(picked.status, 'ready')
  assert.equal(picked.branch, 'release/3.0')
})

test('a branch already shown on the card goes straight to a ticket', async () => {
  const resolver = wideBranchSetup()
  const repo = await resolver.resolve({intent: 'pay-center'})
  const card = await resolver.resolve({resolutionId: repo.resolutionId, optionValue: repo.ask.options[0].value})
  const visible = await resolver.resolve({resolutionId: card.resolutionId, branchName: 'master'})
  assert.equal(visible.status, 'ready')
  assert.equal(visible.branch, 'master')
})

test('a branch passed together with the repository pick still goes through the branch card', async () => {
  const resolver = wideBranchSetup()
  const repo = await resolver.resolve({intent: 'pay-center'})
  const picked = await resolver.resolve({
    resolutionId: repo.resolutionId,
    optionValue: repo.ask.options[0].value,
    branchName: 'master',
  })
  assert.equal(picked.status, 'need_branch')
  assert.equal(picked.ticket, undefined)
})


import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Resolver} from '../src/resolver.ts'
import {DiagnosticError, diagnostic} from '../src/diagnostics.ts'

const repoId = 'a'.repeat(64)
const gitUrl = 'https://git.example/team/pay-center'

function serverSetup(handlers = {}) {
  const calls = []
  const resolver = new Resolver(async (path, input) => {
    calls.push({path, input})
    if (path === '/repos') {
      if (handlers.repos) return handlers.repos(input.keyword)
      return {repositories: [{repoId, gitUrl, name: 'pay-center'}]}
    }
    if (path === '/branches') {
      if (handlers.branches) return handlers.branches(input.keyword)
      return {branches: []}
    }
    throw new Error(`unexpected ${path}`)
  }, () => [])
  return {resolver, calls}
}

test('an invalid page is rejected as a parameter error instead of falling through', async () => {
  const {resolver} = serverSetup()
  const first = await resolver.resolve({intent: '支付'})
  await assert.rejects(
    resolver.resolve({resolutionId: first.resolutionId, page: 0}),
    error => error instanceof DiagnosticError && error.diagnostic.detail?.field === 'page',
  )
  await assert.rejects(
    resolver.resolve({resolutionId: first.resolutionId, page: 1, pageSize: 0}),
    error => error instanceof DiagnosticError && error.diagnostic.detail?.field === 'pageSize',
  )
})

test('the node repository and branch endpoints drive repository and branch confirmation', async () => {
  const {resolver, calls} = serverSetup({
    branches: keyword => keyword === ''
      ? {stage: 'branch', branches: [
        {name: 'refs/heads/master', lastUpdated: '2026-01-01T00:00:00Z'},
        {name: 'refs/heads/main'},
      ]}
      : {stage: 'branch', branches: []},
  })
  const first = await resolver.resolve({intent: '支付'})
  assert.equal(first.status, 'need_repo')
  assert.equal(first.ask.options[0].label, 'pay-center')
  assert.match(first.ask.options[0].description, /git\.example\/team\/pay-center/)
  assert.deepEqual(calls[0], {path: '/repos', input: {keyword: '支付'}})

  const second = await resolver.resolve({resolutionId: first.resolutionId, optionValue: first.ask.options[0].value})
  assert.equal(second.status, 'need_branch')
  assert.equal(second.repo, 'pay-center')
  assert.deepEqual(second.ask.options.map(item => item.label), ['master', 'main'])
  assert.match(second.ask.options[0].description, /2026-01-01/)

  const third = await resolver.resolve({resolutionId: second.resolutionId, optionValue: second.ask.options[1].value})
  assert.equal(third.status, 'ready')
  assert.equal(third.branch, 'main')
  assert.deepEqual(resolver.tickets.read(third.ticket), {repoId, gitUrl, branch: 'refs/heads/main'})
  assert.ok(calls.some(call => call.path === '/branches'))
})

test('the node reports an exact branch and still asks for confirmation', async () => {
  const {resolver} = serverSetup({
    branches: () => ({stage: 'branch', branches: [{name: 'refs/heads/master', exact: true}]}),
  })
  const first = await resolver.resolve({intent: 'pay-center', branchName: 'master'})
  assert.equal(first.status, 'need_repo')
  const second = await resolver.resolve({resolutionId: first.resolutionId, optionValue: first.ask.options[0].value})
  assert.equal(second.status, 'need_branch')
  assert.equal(second.ask.options[0].label, 'master')
  const third = await resolver.resolve({resolutionId: second.resolutionId, optionValue: second.ask.options[0].value})
  assert.equal(third.status, 'ready')
  assert.equal(third.branch, 'master')
})

test('multiple node branch matches ask for confirmation', async () => {
  const {resolver} = serverSetup({
    branches: () => ({stage: 'branch', branches: [
      {name: 'refs/heads/main'},
      {name: 'refs/heads/master'},
    ]}),
  })
  const first = await resolver.resolve({intent: 'pay-center', branchName: 'ma'})
  const second = await resolver.resolve({resolutionId: first.resolutionId, optionValue: first.ask.options[0].value})
  assert.equal(second.status, 'need_branch')
  assert.match(second.ask.question, /匹配到 2 个/)
  assert.deepEqual(second.ask.options.map(item => item.label), ['main', 'master'])

  const third = await resolver.resolve({resolutionId: second.resolutionId, optionValue: second.ask.options[1].value})
  assert.equal(third.status, 'ready')
  assert.equal(third.branch, 'master')
})

test('an unknown node branch falls back to node suggestions', async () => {
  const {resolver, calls} = serverSetup({
    branches: keyword => keyword === ''
      ? {stage: 'branch', branches: [{name: 'refs/heads/master'}, {name: 'refs/heads/main'}]}
      : {stage: 'branch', branches: []},
  })
  const first = await resolver.resolve({intent: 'pay-center'})
  const second = await resolver.resolve({resolutionId: first.resolutionId, optionValue: first.ask.options[0].value})
  const third = await resolver.resolve({resolutionId: second.resolutionId, branchName: 'nope'})
  assert.equal(third.status, 'need_branch')
  assert.match(third.ask.question, /没有找到分支/)
  assert.deepEqual(third.ask.options.map(item => item.label), ['master', 'main'])
  // 建议池在确认仓库时已经拉过，miss 的候选名不能再打一次 `/branches keyword=''`。
  assert.equal(calls.filter(call => call.path === '/branches' && call.input.keyword === '').length, 1)
})

test('an empty repository keeps the branch card instead of failing', async () => {
  const {resolver} = serverSetup({
    branches: () => {
      throw new DiagnosticError(diagnostic('BRANCH_UNAVAILABLE', 'BRANCH_UNAVAILABLE', 'node'))
    },
  })
  const first = await resolver.resolve({intent: 'pay-center'})
  const second = await resolver.resolve({resolutionId: first.resolutionId, optionValue: first.ask.options[0].value})
  assert.equal(second.status, 'need_branch')
  assert.deepEqual(second.ask.options, [])
  assert.equal(second.repo, 'pay-center')
})

test('a fuzzy repository miss falls back to the full list', async () => {
  const calls = []
  const resolver = new Resolver(async (path, input) => {
    calls.push({path, input})
    if (path === '/repos') {
      if (input.keyword) return {repositories: []}
      return {repositories: [{repoId, gitUrl, name: 'pay-center'}]}
    }
    if (path === '/branches') return {branches: [{name: 'refs/heads/master'}]}
    throw new Error(`unexpected ${path}`)
  }, () => [])
  const first = await resolver.resolve({intent: 'pay'})
  assert.equal(first.status, 'need_repo')
  assert.equal(first.ask.options[0].label, 'pay-center')
  assert.deepEqual(calls.map(call => call.path), ['/repos', '/repos'])
  assert.deepEqual(calls[1].input, {})

  const branch = await resolver.resolve({resolutionId: first.resolutionId, optionValue: first.ask.options[0].value})
  assert.equal(branch.status, 'need_branch')
  assert.deepEqual(branch.ask.options.map(item => item.label), ['master'])
})

test('the branch card surfaces how many branches remain', async () => {
  const resolver = new Resolver(async (path) => {
    if (path === '/repos') return {repositories: [{repoId, gitUrl, name: 'pay-center'}]}
    if (path === '/branches') return {branches: [{name: 'refs/heads/master'}], total: 12, page: 1, pageSize: 5, hasMore: true}
    throw new Error(`unexpected ${path}`)
  }, () => [])
  const first = await resolver.resolve({intent: 'pay-center'})
  const second = await resolver.resolve({resolutionId: first.resolutionId, optionValue: first.ask.options[0].value})
  assert.equal(second.status, 'need_branch')
  assert.equal(second.total, 12)
  assert.equal(second.hasMore, true)
  assert.match(second.next, /page=2/)
})

test('paging forwards page and pageSize and keeps the new page selectable', async () => {
  const calls = []
  const resolver = new Resolver(async (path, input) => {
    calls.push({path, input})
    if (path === '/repos') return {repositories: [{repoId, gitUrl, name: 'pay-center'}]}
    if (path === '/branches') {
      if (input.page === 2) return {branches: [{name: 'refs/heads/release/6'}], total: 12, page: 2, pageSize: 5, hasMore: true}
      return {branches: [{name: 'refs/heads/master'}], total: 12, page: 1, pageSize: 5, hasMore: true}
    }
    throw new Error(`unexpected ${path}`)
  }, () => [])
  const first = await resolver.resolve({intent: 'pay-center'})
  const second = await resolver.resolve({resolutionId: first.resolutionId, optionValue: first.ask.options[0].value})

  const third = await resolver.resolve({resolutionId: second.resolutionId, page: 2, pageSize: 5})
  assert.equal(third.status, 'need_branch')
  assert.match(third.next, /page=3/)
  assert.deepEqual(third.ask.options.map(item => item.label), ['release/6'])
  const paged = calls.filter(call => call.path === '/branches').at(-1)
  assert.equal(paged.input.page, 2)
  assert.equal(paged.input.pageSize, 5)

  const fourth = await resolver.resolve({resolutionId: third.resolutionId, optionValue: third.ask.options[0].value})
  assert.equal(fourth.status, 'ready')
  assert.equal(fourth.branch, 'release/6')
})

test('an oversized page size is clamped before it reaches the node', async () => {
  const calls = []
  const resolver = new Resolver(async (path, input) => {
    calls.push({path, input})
    if (path === '/repos') return {repositories: [{repoId, gitUrl, name: 'pay-center'}]}
    if (path === '/branches') {
      return {branches: [{name: 'refs/heads/master'}], total: 500, page: input.page ?? 1, pageSize: input.pageSize ?? 5, hasMore: true}
    }
    throw new Error(`unexpected ${path}`)
  }, () => [])
  const first = await resolver.resolve({intent: 'pay-center'})
  const second = await resolver.resolve({resolutionId: first.resolutionId, optionValue: first.ask.options[0].value})
  await resolver.resolve({resolutionId: second.resolutionId, page: 3, pageSize: 5000})
  const paged = calls.filter(call => call.path === '/branches').at(-1)
  assert.equal(paged.input.page, 3)
  assert.equal(paged.input.pageSize, 100)
})

test('a failed branch name keeps the server total so later pages stay server-side', async () => {
  const calls = []
  const resolver = new Resolver(async (path, input) => {
    calls.push({path, input})
    if (path === '/repos') return {repositories: [{repoId, gitUrl, name: 'pay-center'}]}
    if (path === '/branches') {
      if (input.keyword === 'nope') return {branches: [], total: 500, page: 1, pageSize: 5, hasMore: false}
      if (input.page === 2) return {branches: [{name: 'refs/heads/release/6'}], total: 500, page: 2, pageSize: 5, hasMore: true}
      return {
        branches: Array.from({length: 5}, (_, index) => ({name: `refs/heads/feature/${index}`})),
        total: 500, page: 1, pageSize: 100, hasMore: true,
      }
    }
    throw new Error(`unexpected ${path}`)
  }, () => [])
  const first = await resolver.resolve({intent: 'pay-center'})
  const second = await resolver.resolve({resolutionId: first.resolutionId, optionValue: first.ask.options[0].value})
  const third = await resolver.resolve({resolutionId: second.resolutionId, branchName: 'nope'})
  assert.equal(third.status, 'need_branch')

  await resolver.resolve({resolutionId: third.resolutionId, page: 2, pageSize: 5})
  // 分支总数不能被本地池（5）覆盖：miss 之后的翻页仍要回服务端。
  const paged = calls.filter(call => call.path === '/branches').at(-1)
  assert.equal(paged.input.page, 2)
  assert.equal(paged.input.pageSize, 5)
})

test('branch suggestions cover the whole first window instead of the server order', async () => {  const branches = Array.from({length: 7}, (_, index) => ({name: `refs/heads/feature/${index}`}))
  branches.push({name: 'refs/heads/master'})
  const resolver = new Resolver(async (path) => {
    if (path === '/repos') return {repositories: [{repoId, gitUrl, name: 'pay-center'}]}
    if (path === '/branches') return {branches, total: branches.length, page: 1, pageSize: 100, hasMore: false}
    throw new Error(`unexpected ${path}`)
  }, () => [])
  const first = await resolver.resolve({intent: 'pay-center'})
  const second = await resolver.resolve({resolutionId: first.resolutionId, optionValue: first.ask.options[0].value})
  assert.equal(second.status, 'need_branch')
  assert.equal(second.ask.options[0].label, 'master')
})

test('a spaced phrase skips the keyword query and ranks the full list locally', async () => {
  const {resolver, calls} = serverSetup()
  const first = await resolver.resolve({intent: 'pay center'})
  assert.equal(first.status, 'need_repo')
  assert.equal(first.ask.options[0].label, 'pay-center')
  assert.deepEqual(calls.map(call => call.path), ['/repos'])
  assert.deepEqual(calls[0].input, {})
})

test('a dependency error on the keyword query still falls back to the full list', async () => {
  const {resolver, calls} = serverSetup({
    repos: keyword => {
      if (keyword) throw new DiagnosticError(diagnostic('DEPENDENCY_UNAVAILABLE', 'DEPENDENCY_UNAVAILABLE', 'dsh'))
      return {repositories: [{repoId, gitUrl, name: 'pay-center'}]}
    },
  })
  const first = await resolver.resolve({intent: 'pay-center'})
  assert.equal(first.status, 'need_repo')
  assert.equal(first.ask.options[0].label, 'pay-center')
  assert.deepEqual(calls.map(call => [call.path, call.input]), [['/repos', {keyword: 'pay-center'}], ['/repos', {}]])
})

test('a raw sentence resolves repository and branch without model guessing', async () => {
  const repositories = [
    {repoId, gitUrl: 'https://git.bj.bob.test/osc/IS-252/NL_online.git', name: 'NL_online'},
    {repoId: 'b'.repeat(64), gitUrl: 'https://git.bj.bob.test/osc/lingshouxiandaiyanfatuandui/IS-402/BJBANK_CFS.git', name: 'BJBANK_CFS'},
  ]
  const resolver = new Resolver(async (path, input) => {
    if (path === '/repos') return {repositories: input.keyword ? [] : repositories}
    if (path === '/branches') {
      const branches = input.keyword === 'sit'
        ? [{name: 'refs/heads/SIT/sit_focus'}]
        : [{name: 'refs/heads/master'}]
      return {branches, total: branches.length}
    }
    throw new Error(`unexpected ${path}`)
  }, () => [])
  const result = await resolver.resolveText('代码插件看一下online sit 的 com.bob.jzh.module.service.domain.listadmit.entity.CharaterDataReqEntity')
  assert.equal(result.status, 'need_branch')
  assert.equal(result.ask.options[0].label, 'SIT/sit_focus')
  assert.match(result.ask.question, /NL_online/)
  const done = await resolver.resolve({resolutionId: result.resolutionId, optionValue: result.ask.options[0].value})
  assert.equal(done.status, 'ready')
  assert.equal(done.repo.name, 'NL_online')
  assert.equal(done.branch, 'SIT/sit_focus')
})

test('a typo repository still carries the spoken branch into the branch card', async () => {
  const repositories = [{repoId, gitUrl: 'https://git.bj.bob.test/osc/IS-252/NL_online.git', name: 'NL_online'}]
  const resolver = new Resolver(async (path, input) => {
    if (path === '/repos') return {repositories}
    if (path === '/branches') {
      const branches = input.keyword === 'sit'
        ? [{name: 'refs/heads/SIT/sit_focus'}]
        : [{name: 'refs/heads/master'}]
      return {branches, total: branches.length}
    }
    throw new Error(`unexpected ${path}`)
  }, () => [])

  // 仓库名带拼写错误，先让用户确认仓库；原话里的 sit 不能丢。
  const repoCard = await resolver.resolveText('onlion sit')
  assert.equal(repoCard.status, 'need_repo')
  assert.equal(repoCard.ask.options[0].label, 'NL_online')

  const branchCard = await resolver.resolve({resolutionId: repoCard.resolutionId, optionValue: repoCard.ask.options[0].value})
  assert.equal(branchCard.status, 'need_branch')
  assert.equal(branchCard.ask.options[0].label, 'SIT/sit_focus')
  assert.match(branchCard.ask.question, /NL_online/)

  const done = await resolver.resolve({resolutionId: branchCard.resolutionId, optionValue: branchCard.ask.options[0].value})
  assert.equal(done.status, 'ready')
  assert.equal(done.branch, 'SIT/sit_focus')
})

test('an unmatched phrase falls back to the full repository list', async () => {
  const repositories = Array.from({length: 12}, (_, index) => ({
    repoId: index.toString().padStart(64, '0'),
    gitUrl: `https://git.example/team/repo-${index}`,
    name: `repo-${index}`,
  }))
  const resolver = new Resolver(async path => path === '/repos' ? {repositories} : {branches: []}, () => [])
  const result = await resolver.resolveText('完全看不懂的一句话')
  assert.equal(result.status, 'need_repo')
  assert.equal(result.total, 12)
  assert.equal(result.ask.options.length, 10)
})

test('a transport error on the keyword query is not retried against another endpoint', async () => {
  const {resolver, calls} = serverSetup({
    repos: () => { throw new DiagnosticError(diagnostic('DEPENDENCY_UNAVAILABLE', 'TIMEOUT', 'node')) },
  })
  await assert.rejects(resolver.resolve({intent: 'pay-center'}), error => error.diagnostic?.reason === 'TIMEOUT')
  assert.equal(calls.length, 1)
})

test('an unmatched phrase pages through every repository before picking a branch', async () => {
  const repositories = Array.from({length: 25}, (_, index) => ({
    repoId: index.toString().padStart(64, '0'),
    gitUrl: `https://git.example/team/repo-${index}`,
    name: `repo-${index}`,
  }))
  const resolver = new Resolver(async (path, input) => {
    if (path === '/repos') return {repositories: input.keyword ? [] : repositories}
    if (path === '/branches') return {branches: [{name: 'refs/heads/master'}]}
    throw new Error(`unexpected ${path}`)
  }, () => [])
  const first = await resolver.resolve({intent: 'zzz'})
  assert.equal(first.status, 'need_repo')
  assert.equal(first.total, 25)
  assert.equal(first.ask.options.length, 10)
  assert.equal(first.hasMore, true)
  assert.match(first.next, /page=2/)

  const second = await resolver.resolve({resolutionId: first.resolutionId, page: 2})
  assert.equal(second.ask.options.length, 10)
  assert.equal(second.ask.options[0].label, 'repo-10')

  const third = await resolver.resolve({resolutionId: first.resolutionId, page: 3})
  assert.equal(third.ask.options.length, 5)
  const picked = await resolver.resolve({resolutionId: first.resolutionId, optionValue: third.ask.options[0].value})
  assert.equal(picked.status, 'need_branch')
})

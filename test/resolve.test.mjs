import {test} from 'node:test'
import assert from 'node:assert/strict'
import {rankRepos, rankBranches, suggestBranches, rankAliases, branchUpdatedAt, ResolutionStore} from '../src/resolve.ts'

const repoId = 'a'.repeat(64)
const otherId = 'b'.repeat(64)
const repos = [
  {repoId, gitUrl: 'https://git.example/team/pay-center', branches: [
    {name: 'refs/heads/master', lastUpdated: '1700000000 +0000'},
    {name: 'refs/heads/release/1.0', lastUpdated: '1690000000 +0000'},
  ]},
  {repoId: otherId, gitUrl: 'https://git.example/team/pay-gateway', branches: [{name: 'refs/heads/main'}]},
  {repoId: 'c'.repeat(64), gitUrl: 'https://git.example/team/user-service', branches: []},
]

test('repositories rank by name before path and keep the best first', () => {
  const exact = rankRepos('pay-center', repos)
  assert.equal(exact.length, 1)
  assert.equal(exact[0].displayName, 'pay-center')
  assert.equal(exact[0].score, 1000)
  assert.equal(exact[0].matchedBy, '完全匹配')
  const prefix = rankRepos('pay', repos)
  assert.deepEqual(prefix.map(item => item.displayName), ['pay-center', 'pay-gateway'])

  assert.deepEqual(rankRepos('服务', repos), [])
  assert.deepEqual(rankRepos('', repos), [])
})

test('task words in the intent do not hide the repository name', () => {
  const ranked = rankRepos('pay-center 项目（pay-center_test 工作目录），查找服务续期相关代码', repos)
  assert.equal(ranked[0].displayName, 'pay-center')
  assert.equal(ranked[0].score, 1000)
})

test('a one-character typo still ranks the repository', () => {
  const typo = [{repoId, gitUrl: 'https://git.example/team/nl_onilon', branches: []}]
  const ranked = rankRepos('nl_onilom', typo)
  assert.equal(ranked[0]?.displayName, 'nl_onilon')
  assert.equal(ranked[0]?.matchedBy, '近似匹配')

  const dropped = rankRepos('onilon', typo)
  assert.equal(dropped[0]?.displayName, 'nl_onilon')
})

test('a dropped prefix and two typos still find NL_online', () => {
  const repos = [{repoId, gitUrl: 'https://git.bj.bob.test/osc/IS-252/NL_online.git', branches: []}]
  const ranked = rankRepos('onlion', repos)
  assert.equal(ranked[0]?.displayName, 'NL_online')
  assert.equal(ranked[0]?.matchedBy, '近似匹配')
})

test('repositories respect the result limit and ignore broken entries', () => {
  const many = Array.from({length: 8}, (_, index) => ({
    repoId: String(index).repeat(64).slice(0, 64),
    gitUrl: `https://git.example/team/pay-${index}`,
    branches: [],
  }))
  many.push({repoId: '', gitUrl: 'https://git.example/team/pay-broken', branches: []})
  const ranked = rankRepos('pay', many, 5)
  assert.equal(ranked.length, 5)
  assert.equal(ranked.every(item => item.repoId.length === 64), true)
})

test('a fully qualified class name does not pull in unrelated repositories', () => {
  const noisy = [{repoId, gitUrl: 'https://git.bj.bob.test/osc/lingshouxiandaiyanfatuandui/IS-402/BJBANK_CFS.git', branches: []}]
  assert.deepEqual(rankRepos('com.bob.jzh.module.service.domain.listadmit.entity.CharaterDataReqEntity', noisy), [])
})

test('branch matching prefers exact names, then prefix and substring', () => {
  const branches = [
    {name: 'refs/heads/release/1.0'},
    {name: 'refs/heads/master'},
    {name: 'refs/heads/main'},
  ]
  const exact = rankBranches('master', branches)
  assert.equal(exact[0].name, 'refs/heads/master')
  assert.equal(exact[0].score, 1000)

  const prefix = rankBranches('ma', branches)
  assert.deepEqual(prefix.map(item => item.name), ['refs/heads/main', 'refs/heads/master'])

  const partial = rankBranches('release', branches)
  assert.equal(partial[0].name, 'refs/heads/release/1.0')

  assert.deepEqual(rankBranches('nope', branches), [])
})

test('branch input accepts origin and refs prefixes', () => {
  const branches = [
    {name: 'refs/heads/master'},
    {name: 'refs/heads/release/1.0'},
  ]
  assert.equal(rankBranches('origin/master', branches)[0].name, 'refs/heads/master')
  assert.equal(rankBranches('refs/heads/release/1.0', branches)[0].name, 'refs/heads/release/1.0')
  assert.equal(rankBranches('heads/master', branches)[0].name, 'refs/heads/master')
})

test('branch suggestions put master, main and develop first, then recent updates', () => {
  const branches = [
    {name: 'refs/heads/feature/x', lastUpdated: '1750000000 +0000'},
    {name: 'refs/heads/develop'},
    {name: 'refs/heads/main'},
    {name: 'refs/heads/master', lastUpdated: '1600000000 +0000'},
  ]
  assert.deepEqual(suggestBranches(branches).map(item => item.name), [
    'refs/heads/master',
    'refs/heads/main',
    'refs/heads/develop',
    'refs/heads/feature/x',
  ])
  assert.equal(suggestBranches(branches)[0].matchedBy, '建议')
})

test('spoken names match by alias or repository name', () => {
  const aliases = [
    {name: '支付中心', repoId, gitUrl: 'https://git.example/team/pay-center'},
    {name: '支付网关', repoId: otherId, gitUrl: 'https://git.example/team/pay-gateway'},
  ]
  assert.deepEqual(rankAliases('支付', aliases).map(item => item.name).sort(), ['支付网关', '支付中心'].sort())
  assert.equal(rankAliases('支付中心', aliases)[0].score, 1000)
  assert.equal(rankAliases('pay-gateway', aliases)[0].name, '支付网关')
  assert.deepEqual(rankAliases('不存在', aliases), [])
})

test('a Chinese task sentence still finds an alias or repository name inside it', () => {
  const aliases = [{name: '支付中心', repoId, gitUrl: 'https://git.example/team/pay-center'}]
  assert.equal(rankAliases('帮我查一下支付中心的续费逻辑', aliases)[0].name, '支付中心')
  assert.deepEqual(rankAliases('续费逻辑', aliases), [])

  const chineseRepo = [{repoId, gitUrl: 'https://git.example/team/支付中心', branches: []}]
  assert.equal(rankRepos('帮我查一下支付中心的续费逻辑', chineseRepo).length, 1)
  assert.equal(rankRepos('pay-center 的续费逻辑', repos)[0].displayName, 'pay-center')
})

test('branch timestamps accept both RFC3339 and git raw formats', () => {
  assert.equal(branchUpdatedAt({lastUpdated: '2026-01-02T00:00:00Z'}), Math.floor(Date.parse('2026-01-02T00:00:00Z') / 1000))
  assert.equal(branchUpdatedAt({lastUpdated: '1700000000 +0000'}), 1700000000)
  assert.equal(branchUpdatedAt({}), 0)
  assert.equal(branchUpdatedAt({lastUpdated: 'not-a-date'}), 0)
})

test('resolution entries expire and stay within their capacity', () => {
  let clock = 1000
  const store = new ResolutionStore(100, 2, () => clock)
  const first = store.create({stage: 'repo', intent: 'a', repoCandidates: [], branchCandidates: []})
  assert.equal(store.size(), 1)
  clock += 101
  assert.equal(store.get(first.id), undefined)
  assert.equal(store.size(), 0)

  const one = store.create({stage: 'repo', intent: 'a', repoCandidates: [], branchCandidates: []})
  store.create({stage: 'repo', intent: 'b', repoCandidates: [], branchCandidates: []})
  store.create({stage: 'repo', intent: 'c', repoCandidates: [], branchCandidates: []})
  assert.equal(store.size(), 2)
  assert.equal(store.get(one.id), undefined)
})

test('updating candidates does not renew a resolution lease', () => {
  let clock = 1000
  const store = new ResolutionStore(100, 10, () => clock)
  const created = store.create({stage: 'repo', intent: 'a', repoCandidates: [], branchCandidates: []})
  clock = 1080
  assert.ok(store.update(created.id, {stage: 'branch', intent: 'a', repoCandidates: [], branchCandidates: []}))
  clock = 1100
  assert.equal(store.get(created.id), undefined, '到期仍按创建时刻算')
})

test('a read does not move a resolution ahead in the eviction order', () => {
  let clock = 1000
  const store = new ResolutionStore(100, 2, () => clock)
  const first = store.create({stage: 'repo', intent: 'a', repoCandidates: [], branchCandidates: []})
  store.create({stage: 'repo', intent: 'b', repoCandidates: [], branchCandidates: []})
  assert.ok(store.get(first.id))
  store.create({stage: 'repo', intent: 'c', repoCandidates: [], branchCandidates: []})
  assert.equal(store.get(first.id), undefined, '读过的第一张卡仍按创建顺序淘汰')
})

import {test} from 'node:test'
import assert from 'node:assert/strict'
import {loadProjectTree, ProjectTree} from '../src/workset-field.ts'

const repoA = 'a'.repeat(64)
const repoB = 'b'.repeat(64)

function repo(id, name, url = `https://git.example/team/${name ?? id}.git`) {
  return {repoId: id, gitUrl: url, ...(name === undefined ? {} : {name})}
}

function branch(name, lastUpdated) {
  return lastUpdated ? {name: `refs/heads/${name}`, lastUpdated} : {name: `refs/heads/${name}`}
}

function page(branches, total = branches.length, hasMore = false) {
  return {branches, total, page: 1, pageSize: 100, hasMore}
}

test('projects are groups and branches carry the downloaded state', async () => {
  const call = async (path, input) => {
    if (path === '/repos') return {repositories: [repo(repoA, 'pay-center'), repo(repoB, 'pay-gateway')]}
    if (path === '/branches') {
      if (input.repoId === repoA) return page([branch('master', '1720000000 +0000'), branch('feature/x')])
      return page([])
    }
    throw new Error(`unexpected ${path}`)
  }
  const tree = await loadProjectTree(call)
  assert.equal(tree.length, 2)
  assert.equal(tree[0].label, 'pay-center')
  assert.equal(tree[0].selectable, false)
  assert.deepEqual(tree[0].children.map(item => item.label), ['master · 已下载', 'feature/x · 未下载'])
  assert.deepEqual(tree[0].children.map(item => item.value), ['pay-center/master', 'pay-center/feature/x'])
  assert.equal(tree[1].children[0].label, '（暂无分支）')
  assert.equal(tree[1].children[0].disabled, true)
})

test('duplicate project names are disambiguated by repoId prefix', async () => {
  const call = async path => path === '/repos'
    ? {repositories: [repo(repoA, 'pay-center'), repo(repoB, 'pay-center')]}
    : page([branch('master', '1720000000 +0000')])
  const tree = await loadProjectTree(call)
  assert.deepEqual(tree.map(item => item.label), ['pay-center（aaaaaaaa）', 'pay-center（bbbbbbbb）'])
  const values = tree.flatMap(item => item.children.map(child => child.value))
  assert.equal(new Set(values).size, values.length)
})

test('a failing branch list only marks that project, the rest of the tree survives', async () => {
  const call = async (path, input) => {
    if (path === '/repos') return {repositories: [repo(repoA, 'pay-center'), repo(repoB, 'pay-gateway')]}
    if (input.repoId === repoA) throw new Error('DEPENDENCY_UNAVAILABLE')
    return page([branch('main', '1720000000 +0000')])
  }
  const tree = await loadProjectTree(call)
  assert.equal(tree[0].children[0].disabled, true)
  assert.match(tree[0].children[0].label, /分支读取失败/)
  assert.equal(tree[1].children[0].label, 'main · 已下载')
})

test('branches beyond the page limit end with a disabled hint', async () => {
  const first = Array.from({length: 100}, (_, index) => branch(`b${index}`, '1720000000 +0000'))
  let branchCalls = 0
  const call = async path => {
    if (path === '/repos') return {repositories: [repo(repoA, 'pay-center')]}
    branchCalls += 1
    return branchCalls === 1 ? page(first, 150, true) : page(Array.from({length: 20}, (_, index) => branch(`c${index}`, '1720000000 +0000')), 150, true)
  }
  const tree = await loadProjectTree(call)
  assert.equal(branchCalls, 2)
  assert.equal(tree[0].children.length, 121)
  assert.equal(tree[0].children[120].label, '还有 30 个分支未显示')
  assert.equal(tree[0].children[120].disabled, true)
})

test('no node configured is reported as a readable error', async () => {
  const call = async () => { throw new Error('NOT_CONFIGURED') }
  await assert.rejects(loadProjectTree(call), /还没有配置节点地址/)
})

test('concurrent loads share one node read', async () => {
  let repos = 0
  const call = async path => {
    if (path !== '/repos') return page([branch('master', '1720000000 +0000')])
    repos += 1
    await new Promise(resolve => setTimeout(resolve, 10))
    return {repositories: [repo(repoA, 'pay-center')]}
  }
  const tree = new ProjectTree(call)
  const [left, right] = await Promise.all([tree.load(), tree.load()])
  assert.equal(repos, 1)
  assert.deepEqual(left, right)
  // 上一轮结束后再刷新会重新取数，不吃缓存。
  await tree.load()
  assert.equal(repos, 2)
})
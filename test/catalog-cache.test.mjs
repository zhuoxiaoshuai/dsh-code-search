import {test} from 'node:test'
import assert from 'node:assert/strict'
import {CATALOG_TTL_MS, CatalogCache} from '../src/catalog-cache.ts'
import {Resolver} from '../src/resolver.ts'

test('a cached value is returned without calling the producer again', async () => {
  let calls = 0
  const cache = new CatalogCache()
  const load = async () => {
    calls += 1
    return ['pay-center']
  }
  await cache.get('repos:', load)
  await cache.get('repos:', load)
  assert.equal(calls, 1)
  const stats = cache.stats()
  assert.equal(stats.hit, 1)
  assert.equal(stats.miss, 1)
})

test('concurrent misses share one in-flight request', async () => {
  let calls = 0
  const cache = new CatalogCache()
  const load = async () => {
    calls += 1
    await new Promise(resolve => setTimeout(resolve, 10))
    return ['pay-center']
  }
  const [left, right] = await Promise.all([cache.get('branches', load), cache.get('branches', load)])
  assert.deepEqual(left, ['pay-center'])
  assert.deepEqual(right, ['pay-center'])
  assert.equal(calls, 1)
})

test('undefined results and failures are not cached', async () => {
  const cache = new CatalogCache()
  let calls = 0
  const missing = async () => {
    calls += 1
    return undefined
  }
  await cache.get('x', missing)
  await cache.get('x', missing)
  assert.equal(calls, 2)

  const failing = async () => {
    calls += 1
    throw new Error('boom')
  }
  await assert.rejects(cache.get('y', failing))
  await assert.rejects(cache.get('y', failing))
  assert.equal(calls, 4)
})

test('entries expire after their TTL and the cache stays bounded', async () => {
  let now = 0
  const cache = new CatalogCache(CATALOG_TTL_MS, 2, () => now)
  let calls = 0
  const load = async () => {
    calls += 1
    return calls
  }
  await cache.get('a', load)
  now = CATALOG_TTL_MS
  assert.equal(await cache.get('a', load), 2, '过期后应重新拉取')

  await cache.get('b', load)
  await cache.get('c', load)
  assert.ok(cache.stats().size <= 2)
})

test('the production resolver reuses one /repos response inside the cache window', async () => {
  const calls = []
  const call = async path => {
    calls.push(path)
    return {repositories: [{repoId: 'a'.repeat(64), gitUrl: 'https://git.example/team/pay-center', name: 'pay-center'}]}
  }
  const resolver = new Resolver((path, input) => call(path), () => [], new CatalogCache())
  const first = await resolver.browse()
  const second = await resolver.browse()
  assert.equal(calls.filter(path => path === '/repos').length, 1)
  assert.equal(second.status, first.status)
  assert.deepEqual(second.ask.options, first.ask.options)
  assert.notEqual(second.resolutionId, first.resolutionId, '每次浏览仍给出新的卡片编号')

  // 不开缓存时保持旧行为：每次 browse 都问节点。
  const plainCalls = []
  const plain = new Resolver(async path => {
    plainCalls.push(path)
    return {repositories: []}
  }, () => [])
  await plain.browse()
  await plain.browse()
  assert.equal(plainCalls.filter(path => path === '/repos').length, 2)
})

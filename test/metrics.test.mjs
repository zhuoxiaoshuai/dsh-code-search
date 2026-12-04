import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Metrics} from '../src/metrics.ts'

test('metrics counts statuses and failure reasons without keeping payloads', () => {
  const metrics = new Metrics()
  metrics.record('ready')
  metrics.record('ready')
  metrics.record('invalid')
  metrics.record('something-new')
  metrics.record('unavailable', 'TIMEOUT')
  metrics.record('error', 'SERVICE_FAULT')
  metrics.record('error', 'SERVICE_FAULT')

  const snapshot = metrics.snapshot()
  assert.equal(snapshot.calls, 7)
  assert.equal(snapshot.status.ready, 2)
  assert.equal(snapshot.status.invalid, 1)
  assert.equal(snapshot.status.unknown, 1, '未知状态归到 unknown，不新增键')
  assert.equal(snapshot.status.unavailable, 1)
  assert.equal(snapshot.status.error, 2)
  assert.equal(snapshot.reasons.TIMEOUT, 1)
  assert.equal(snapshot.reasons.SERVICE_FAULT, 2)
  assert.equal(snapshot.cache.hit, 0)
})

test('cache hit and miss are counted separately', () => {
  const metrics = new Metrics()
  metrics.cache(true)
  metrics.cache(false)
  metrics.cache(false)
  const snapshot = metrics.snapshot()
  assert.deepEqual(snapshot.cache, {hit: 1, miss: 2})
})

test('reason keys are capped so a hostile node cannot grow memory', () => {
  const metrics = new Metrics()
  for (let index = 0; index < 80; index += 1) metrics.record('error', `REASON_${index}`)
  const snapshot = metrics.snapshot()
  assert.ok(Object.keys(snapshot.reasons).length <= 40)
  assert.equal(Object.keys(snapshot.reasons).length, 40)
  assert.equal(metrics.record('error', 'REASON_0'), undefined)
})

test('a snapshot is a copy, so later counts do not rewrite history', () => {
  const metrics = new Metrics()
  metrics.record('ready')
  const first = metrics.snapshot()
  metrics.record('ready')
  assert.equal(first.status.ready, 1)
  assert.equal(metrics.snapshot().status.ready, 2)
})

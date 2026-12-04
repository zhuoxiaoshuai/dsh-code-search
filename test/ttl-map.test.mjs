import {test} from 'node:test'
import assert from 'node:assert/strict'
import {TtlMap} from '../src/ttl-map.ts'

test('a read refreshes the entry so a hot key survives capacity pressure', () => {
  const map = new TtlMap(1000, 2)
  map.put('a', 1)
  map.put('b', 2)
  assert.equal(map.get('a'), 1, '读一次把 a 前移')
  map.put('c', 3)
  assert.equal(map.get('b'), undefined, '被淘汰的是最久未用的 b')
  assert.equal(map.get('a'), 1)
  assert.equal(map.get('c'), 3)
})

test('expired entries disappear on read and on prune', () => {
  let now = 0
  const map = new TtlMap(10, 10, () => now)
  map.put('a', 1)
  now = 9
  assert.equal(map.get('a'), 1)
  now = 10
  assert.equal(map.get('a'), undefined)
  map.put('b', 2)
  now = 25
  assert.equal(map.size(), 0)
})

test('get returns the stored reference so callers can attach derived data', () => {
  const map = new TtlMap(1000, 10)
  map.put('k', {count: 1})
  const value = map.get('k')
  value.count += 1
  assert.equal(map.get('k').count, 2)
})

test('put over an existing key replaces the value and refreshes the clock', () => {
  let now = 0
  const map = new TtlMap(10, 10, () => now)
  map.put('k', 'old')
  now = 8
  map.put('k', 'new')
  now = 12
  assert.equal(map.get('k'), 'new', '覆盖后从新的写入时间重新计时')
})

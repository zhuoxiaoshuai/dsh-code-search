import test from 'node:test'
import assert from 'node:assert/strict'
import {ResultStore} from '../src/result-store.ts'

const base = {
  repoId: 'a'.repeat(64),
  gitUrl: 'https://git.example/team/pay-center',
  branch: 'master',
  commit: 'b'.repeat(40),
  path: 'src/pay.ts',
  line: 3,
  taskId: 'task-20261202-store',
}

test('should keep the task id with the hit', () => {
  const store = new ResultStore()
  const ref = store.put(base)
  assert.equal(store.read(ref).taskId, 'task-20261202-store')
  assert.equal(store.read('missing'), undefined)
})

test('should expire a hit after the ttl', () => {
  let now = 1_000
  const store = new ResultStore(500, 10, () => now)
  const ref = store.put(base)
  now = 1_499
  assert.ok(store.read(ref))
  now = 1_500
  assert.equal(store.read(ref), undefined)
})

test('should evict the oldest hit at the capacity limit', () => {
  const store = new ResultStore(60_000, 2)
  const first = store.put(base)
  store.put({...base, path: 'src/other.ts'})
  store.put({...base, path: 'src/third.ts'})
  assert.equal(store.size(), 2)
  assert.equal(store.read(first), undefined)
})

import {test} from 'node:test'
import assert from 'node:assert/strict'
import {
  SEARCH_PAGE_SIZE,
  SEARCH_PAGE_LIMIT,
  SEARCH_PAGE_TTL_MS,
  SearchPageStore,
} from '../src/search-page.ts'

function record(count, offset = 0) {
  return {
    repoId: 'a'.repeat(64),
    gitUrl: 'https://git.example/team/pay-center',
    branch: 'refs/heads/main',
    taskId: 'task-20261205-abcdef12',
    query: 'count',
    total: count,
    hits: Array.from({length: count}, (_, index) => ({
      commit: 'b'.repeat(40),
      path: `src/file-${index}.ts`,
      line: index + 1,
      preview: `hit ${index}`,
    })),
    offset,
    truncatedByNode: false,
  }
}

test('a page cursor slices one immutable window and derives the next cursor once', () => {
  const store = new SearchPageStore()
  const cursor = store.create(record(45))
  assert.match(cursor, /^q_[0-9a-f]{8}$/)

  const first = store.read(cursor)
  assert.equal(first.hits.length, SEARCH_PAGE_SIZE)
  assert.equal(first.hits[0].path, 'src/file-0.ts')
  assert.equal(first.remaining, 25)
  assert.match(first.nextCursor, /^q_[0-9a-f]{8}$/)

  // 同一个令牌重复读取不推进游标，也不再生新令牌。
  const again = store.read(cursor)
  assert.equal(again.nextCursor, first.nextCursor)
  assert.equal(store.size(), 2)

  const second = store.read(first.nextCursor)
  assert.equal(second.hits.length, 20)
  assert.equal(second.hits[0].path, 'src/file-20.ts')
  assert.equal(second.remaining, 5)

  const third = store.read(second.nextCursor)
  assert.equal(third.hits.length, 5)
  assert.equal(third.remaining, 0)
  assert.equal(third.nextCursor, undefined)
})

test('an expired or unknown cursor reads as missing instead of throwing', () => {
  let now = 0
  const store = new SearchPageStore(SEARCH_PAGE_TTL_MS, SEARCH_PAGE_LIMIT, () => now)
  const cursor = store.create(record(30))
  now = SEARCH_PAGE_TTL_MS - 1
  assert.ok(store.read(cursor))
  now = SEARCH_PAGE_TTL_MS
  assert.equal(store.read(cursor), undefined)
  assert.equal(store.read('q_00000000'), undefined)
  assert.equal(store.read(''), undefined)
  assert.equal(store.read(undefined), undefined)
})

test('the store keeps at most its limit of cursors by dropping the oldest', () => {
  const store = new SearchPageStore(SEARCH_PAGE_TTL_MS, 3)
  const cursors = [store.create(record(10)), store.create(record(11)), store.create(record(12))]
  const fourth = store.create(record(13))
  assert.equal(store.size(), 3)
  assert.equal(store.read(cursors[0]), undefined)
  assert.equal(store.read(cursors[1])?.record.total, 11)
  assert.equal(store.read(fourth)?.record.total, 13)
})

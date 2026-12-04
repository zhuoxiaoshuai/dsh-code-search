/**
 * 对外契约的锁：这些值变了就会改变模型行为或证据语义，必须有意识地改这里。
 * 与行为测试互补：行为测试证明「怎么走」，这里证明「不许悄悄变」。
 */
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {STATUS_LABELS, TRANSPORT_REASONS, allowsGatewayFallback} from '../src/status.ts'
import {
  CODE_PARAMETERS, MAX_OPEN_REFS, OPEN_BEFORE, OPEN_LINES, OPEN_MAX_LINES, SEARCH_LIMIT,
} from '../src/code-tool.ts'
import {CATALOG_LIMIT, CATALOG_TTL_MS} from '../src/catalog-cache.ts'
import {searchTimeoutMs, syncTimeoutMs} from '../src/core.ts'
import {readBranchPage, readRepoCandidates, readRepoEntries, readRepoList} from '../src/protocol.ts'

const STATUSES = [
  'ready', 'ok', 'indexing', 'need_repo', 'need_branch', 'unknown', 'invalid', 'expired',
  'not_found', 'denied', 'unavailable', 'error', 'aborted',
]

test('status vocabulary stays at the 13 documented values', () => {
  assert.deepEqual(Object.keys(STATUS_LABELS).sort(), [...STATUSES].sort())
  for (const status of STATUSES) assert.equal(typeof STATUS_LABELS[status], 'string')
})

test('code tool parameters stay a closed set', () => {
  assert.deepEqual(Object.keys(CODE_PARAMETERS).sort(), [
    'after', 'before', 'branch', 'cursor', 'optionValue', 'page', 'pageSize', 'query',
    'ref', 'refs', 'repo', 'resolutionId', 'taskId', 'text',
  ])
})

test('search and open windows keep their documented defaults', () => {
  assert.equal(SEARCH_LIMIT, 20)
  assert.equal(OPEN_BEFORE, 20)
  assert.equal(OPEN_LINES, 100)
  assert.equal(OPEN_MAX_LINES, 300)
  assert.equal(MAX_OPEN_REFS, 3)
})

test('node budgets stay bounded', () => {
  assert.equal(searchTimeoutMs, 65_000)
  assert.equal(syncTimeoutMs, 90_000)
})

test('catalog cache keeps a short TTL and a fixed cap', () => {
  assert.equal(CATALOG_TTL_MS, 60_000)
  assert.equal(CATALOG_LIMIT, 64)
})

test('gateway fallback is limited to unconfigured nodes and transport failures', () => {
  assert.equal(allowsGatewayFallback('NOT_CONFIGURED'), true)
  for (const reason of TRANSPORT_REASONS) assert.equal(allowsGatewayFallback(reason), true)
  for (const reason of ['SERVICE_FAULT', 'HTTP_ERROR', 'ACCESS_DENIED', 'INDEX_PENDING', 'RESOLVE_INVALID']) {
    assert.equal(allowsGatewayFallback(reason), false, reason)
  }
})

test('/repos is parsed by one implementation for candidates and entries', () => {
  const payload = {
    repositories: [
      {repoId: 'a'.repeat(64), gitUrl: 'https://git.example/team/pay-center.git', name: 'pay-center', branches: [
        {name: 'refs/heads/master'},
        {name: 'not-a-ref', lastUpdated: '2026-01-01T00:00:00Z'},
      ]},
      {repoId: 'b'.repeat(64), gitUrl: 'https://git.example/team/legacy.git'},
      {gitUrl: 'https://git.example/team/no-id.git'},
    ],
  }
  const list = readRepoList(payload)
  assert.equal(list.length, 2)
  assert.deepEqual(list[0].branches.map(branch => branch.name), ['refs/heads/master'])

  const entries = readRepoEntries(payload)
  const candidates = readRepoCandidates(payload)
  assert.deepEqual(entries.map(repo => repo.repoId), candidates.map(repo => repo.repoId))
  assert.equal(candidates[0].displayName, 'pay-center')
  assert.equal(candidates[1].displayName, 'legacy')
  assert.deepEqual(candidates[0].branches, [])
  assert.equal(candidates[0].score > candidates[1].score, true)
})

test('/repos without a repositories array is reported as absent, not as empty', () => {
  assert.equal(readRepoList({}), undefined)
  assert.equal(readRepoList({repositories: 'nope'}), undefined)
  assert.equal(readRepoList(undefined), undefined)
  assert.deepEqual(readRepoEntries({repositories: []}), [])
})

test('/branches falls back to the documented page defaults', () => {
  const page = readBranchPage({branches: [{name: 'refs/heads/master'}]}, '')
  assert.equal(page.total, 1)
  assert.equal(page.page, 1)
  assert.equal(page.pageSize, 5)
  assert.equal(page.hasMore, false)
  assert.equal(readBranchPage({}, 'x'), undefined)
})

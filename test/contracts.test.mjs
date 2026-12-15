/**
 * 对外契约的锁：这些值变了就会改变模型行为或证据语义，必须有意识地改这里。
 * 与行为测试互补：行为测试证明「怎么走」，这里证明「不许悄悄变」。
 */
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {STATUSES as STATUS_SOURCE, STATUS_LABELS, TRANSPORT_REASONS, allowsGatewayFallback} from '../src/status.ts'
import {
  CODE_PARAMETERS, MAX_OPEN_REFS, OPEN_BEFORE, OPEN_LINES, OPEN_MAX_LINES, SEARCH_LIMIT,
} from '../src/code-tool.ts'
import {CATALOG_LIMIT, CATALOG_TTL_MS} from '../src/catalog-cache.ts'
import {
  blockingRetryTimeoutMs, blockingSearchTimeoutMs, blockingSyncTimeoutMs, searchTimeoutMs, syncTimeoutMs, toolTimeoutMs,
} from '../src/core.ts'
import {LOCAL_GIT_CACHE_TTL_MS} from '../src/local-git.ts'
import {readBranchPage, readRepoCandidates, readRepoEntries, readRepoList} from '../src/protocol.ts'
import {EXECUTION_BUDGET_MS, MIN_REQUEST_MS, TOOL_BUDGET_RESERVE_MS} from '../src/budget.ts'

const STATUSES = [
  'ready', 'ok', 'indexing', 'need_repo', 'need_branch', 'unknown', 'invalid', 'expired',
  'not_found', 'denied', 'unavailable', 'error', 'aborted',
]

test('status vocabulary stays at the 13 documented values', () => {
  // STATUSES 是唯一来源：计数、卡片、契约都从它派生；这里同时钉住值本身。
  assert.deepEqual([...STATUS_SOURCE].sort(), [...STATUSES].sort())
  assert.equal(STATUS_SOURCE.length, 13)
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
  assert.equal(searchTimeoutMs, 120_000)
  assert.equal(syncTimeoutMs, 180_000)
})

test('the host budget stays longer than every awaited inner request', () => {
  // 内层先超时，调用方才能拿到 TIMEOUT / indexing；倒挂的话只会看到宿主给的 aborted。
  assert.equal(toolTimeoutMs, 130_000)
  assert.ok(toolTimeoutMs - searchTimeoutMs >= 10_000, '检索请求之后要留收尾余量')
  assert.ok(blockingSyncTimeoutMs < searchTimeoutMs, '同步模式的 /sync 必须短于单次请求预算')
  assert.ok(blockingSyncTimeoutMs + blockingRetryTimeoutMs < toolTimeoutMs, '同步 + 重试之和必须短于工具预算')
  assert.equal(blockingSearchTimeoutMs + blockingSyncTimeoutMs + blockingRetryTimeoutMs, 115_000)
})

test('one execution budget covers every request of one call', () => {
  // 一次 code 调用可能串行两次 /repos（keyword + 全量），各自 120 秒会超过宿主预算。
  assert.equal(EXECUTION_BUDGET_MS + TOOL_BUDGET_RESERVE_MS, toolTimeoutMs)
  assert.ok(EXECUTION_BUDGET_MS >= searchTimeoutMs, '单次检索拿满 120 秒')
  assert.ok(EXECUTION_BUDGET_MS >= blockingSearchTimeoutMs + blockingSyncTimeoutMs + blockingRetryTimeoutMs, '同步模式三段（首搜 + /sync + 重试）仍装得下')
  assert.ok(MIN_REQUEST_MS > 0 && MIN_REQUEST_MS < EXECUTION_BUDGET_MS)
})

test('catalog cache keeps a short TTL and a fixed cap', () => {
  assert.equal(CATALOG_TTL_MS, 60_000)
  assert.equal(CATALOG_LIMIT, 64)
})

test('local git cache keeps the five-minute production TTL', () => {
  assert.equal(LOCAL_GIT_CACHE_TTL_MS, 300_000)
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

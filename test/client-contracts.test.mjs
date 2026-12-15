import {test} from 'node:test'
import assert from 'node:assert/strict'
import {
  asCodeResult,
  isBridgeResponse,
  joinTarget,
  optionsOf,
  shortHash,
  statusText,
  statusTone,
  tlsText,
} from '../src/client/contracts.ts'
import {firstOption, mergeSearchMatches, targetFromResult} from '../src/client/state/target-session.ts'

test('bridge payloads are accepted only when they carry ok, tool and ms', () => {
  assert.equal(isBridgeResponse({ok: true, tool: 'code', ms: 3, result: {}}), true)
  assert.equal(isBridgeResponse({ok: false, tool: 'code_server', ms: 1, error: {}}), true)
  assert.equal(isBridgeResponse({ok: true, tool: 'unknown', ms: 3}), false)
  assert.equal(isBridgeResponse({ok: 'yes', tool: 'code', ms: 3}), false)
  assert.equal(isBridgeResponse({ok: true, tool: 'code', ms: '3'}), false)
  assert.equal(isBridgeResponse(null), false)
  assert.deepEqual(asCodeResult({status: 'ready'}), {status: 'ready'})
  assert.equal(asCodeResult('ready'), null)
})

test('candidate options keep only valid labels and values', () => {
  const result = {ask: {options: [
    {value: 'repo:a', label: 'a'},
    {value: 'repo:b', label: 'b', recommended: true},
    {value: 3, label: 'bad'},
    {value: 'repo:c'},
    null,
  ]}}
  assert.deepEqual(optionsOf(result), [
    {value: 'repo:a', label: 'a'},
    {value: 'repo:b', label: 'b', recommended: true},
  ])
  assert.equal(firstOption([]), undefined)
})

test('status words keep one text and one tone per category', () => {
  assert.equal(statusText('need_repo'), '等待选择仓库')
  assert.equal(statusText('expired'), '引用已过期')
  assert.equal(statusText(undefined), '等待调用')
  assert.equal(statusTone('ready'), 'good')
  assert.equal(statusTone('ok'), 'good')
  assert.equal(statusTone('need_branch'), 'warn')
  assert.equal(statusTone('denied'), 'bad')
  assert.equal(statusTone(undefined), 'neutral')
})

test('tls mode comes from the two known words, never from truthiness', () => {
  // 回包是 'verify' | 'insecure'。按布尔判断会让默认的 insecure 显示成「校验证书」。
  assert.equal(tlsText('verify'), '校验证书')
  assert.equal(tlsText('insecure'), '不校验证书')
  assert.equal(tlsText(undefined), undefined)
  assert.equal(tlsText(true), undefined)
  assert.equal(tlsText('VERIFY'), undefined)
})

test('target and search merge keep the confirmed identity and dedupe by ref', () => {
  const target = targetFromResult({
    status: 'ready',
    taskId: 'task-1',
    resolutionId: 'r_1',
    repo: {name: 'repo', gitUrl: 'https://example/repo.git'},
    branch: 'main',
    ticket: 'ticket-1',
    announce: 'ready',
  }, {})
  assert.equal(target.taskId, 'task-1')
  assert.equal(target.branch, 'main')
  assert.equal(joinTarget(target.repo, target.branch), 'repo / main')
  assert.equal(shortHash('e01c4fc14235cad6fa0b0873d0b01870919d1642'), 'e01c4fc1')

  const merged = mergeSearchMatches(
    [{ref: 'f_a', path: 'a', line: 1, commit: 'a'.repeat(40)}],
    [{ref: 'f_b', path: 'b', line: 2, commit: 'b'.repeat(40)}, {ref: 'f_a', path: 'a', line: 1, commit: 'a'.repeat(40)}],
  )
  assert.deepEqual(merged.map(match => match.ref), ['f_a', 'f_b'])
})

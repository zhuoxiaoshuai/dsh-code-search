import {test} from 'node:test'
import assert from 'node:assert/strict'
import {orderMatches} from '../src/matches.ts'
import {searchTimeoutMs, syncTimeoutMs} from '../src/core.ts'

test('search keeps a later file when the first file fills the default window', () => {
  const matches = []
  for (let line = 1; line <= 40; line++) matches.push({path: 'tests/acp/test_server.py', line})
  matches.push({path: 'tests/acp/test_mcp_e2e.py', line: 40})
  const ordered = orderMatches(matches)
  const window = ordered.slice(0, 20)
  assert.equal(ordered.length > window.length, true)
  assert.equal(window[0].path, 'tests/acp/test_server.py')
  assert.equal(window[1].path, 'tests/acp/test_mcp_e2e.py')
  assert.equal(window[1].line, 40)
})

test('search leaves short results in their original order', () => {
  const matches = [{path: 'a.py', line: 1}, {path: 'a.py', line: 2}, {path: 'b.py', line: 3}]
  const ordered = orderMatches(matches)
  assert.equal(ordered.length, 3)
  assert.deepEqual(ordered.map(item => item.line), [1, 3, 2])
})

test('ordering puts one hit from each file first and keeps the rest in source order', () => {
  const matches = []
  for (let line = 1; line <= 40; line++) matches.push({path: 'tests/acp/test_server.py', line})
  matches.push({path: 'tests/acp/test_mcp_e2e.py', line: 40})
  const ordered = orderMatches(matches)
  assert.equal(ordered[0].path, 'tests/acp/test_server.py')
  assert.equal(ordered[1].path, 'tests/acp/test_mcp_e2e.py')
  assert.equal(ordered.length, matches.length)
  const window = ordered.slice(0, 20)
  assert.equal(window[1].path, 'tests/acp/test_mcp_e2e.py')
  assert.equal(window[1].line, 40)
})

test('sync is bounded instead of waiting for a first clone', () => {
  assert.equal(syncTimeoutMs, 180_000)
  assert.equal(searchTimeoutMs, 120_000)
})

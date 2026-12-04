import {test} from 'node:test'
import assert from 'node:assert/strict'
import {limitMatches, orderMatches} from '../src/matches.ts'
import {searchTimeoutMs, syncTimeoutMs} from '../src/core.ts'

test('search keeps a later file when the first file fills the default window', () => {
  const matches = []
  for (let line = 1; line <= 40; line++) matches.push({path: 'tests/acp/test_server.py', line})
  matches.push({path: 'tests/acp/test_mcp_e2e.py', line: 40})
  const got = limitMatches(matches, 20)
  assert.equal(got.truncated, true)
  assert.equal(got.matches.length, 20)
  assert.equal(got.matches[0].path, 'tests/acp/test_server.py')
  assert.equal(got.matches[1].path, 'tests/acp/test_mcp_e2e.py')
  assert.equal(got.matches[1].line, 40)
})

test('search leaves short results in their original order', () => {
  const matches = [{path: 'a.py', line: 1}, {path: 'a.py', line: 2}, {path: 'b.py', line: 3}]
  const got = limitMatches(matches, 20)
  assert.equal(got.truncated, false)
  assert.equal(got.matches, matches)
})

test('ordering puts one hit from each file first and keeps the rest in source order', () => {
  const matches = []
  for (let line = 1; line <= 40; line++) matches.push({path: 'tests/acp/test_server.py', line})
  matches.push({path: 'tests/acp/test_mcp_e2e.py', line: 40})
  const ordered = orderMatches(matches)
  assert.equal(ordered[0].path, 'tests/acp/test_server.py')
  assert.equal(ordered[1].path, 'tests/acp/test_mcp_e2e.py')
  assert.equal(ordered.length, matches.length)
  const got = limitMatches(matches, 20)
  assert.equal(got.truncated, true)
  assert.equal(got.matches[1].path, 'tests/acp/test_mcp_e2e.py')
  assert.equal(got.matches[1].line, 40)
})

test('sync is bounded instead of waiting for a first clone', () => {
  assert.equal(syncTimeoutMs, 90_000)
  assert.equal(searchTimeoutMs, 65_000)
})

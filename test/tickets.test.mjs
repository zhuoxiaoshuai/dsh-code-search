import {test} from 'node:test'
import assert from 'node:assert/strict'
import {TicketStore} from '../src/tickets.ts'

const record = {repoId: 'a'.repeat(64), gitUrl: 'https://git.example/team/pay-center', branch: 'refs/heads/master'}

test('a ticket carries the confirmed repository and branch', () => {
  const store = new TicketStore()
  const ticket = store.issue(record)
  assert.match(ticket, /^t_[a-f0-9]{20}$/)
  assert.deepEqual(store.read(ticket), record)
  assert.equal(store.read('t_missing'), undefined)
  assert.equal(store.read(undefined), undefined)
  assert.equal(store.read(''), undefined)
})

test('a ticket cannot be reused after it expires', () => {
  let clock = 10
  const store = new TicketStore(50, 200, () => clock)
  const ticket = store.issue(record)
  clock += 49
  assert.deepEqual(store.read(ticket), record)
  clock += 1
  assert.equal(store.read(ticket), undefined)
  assert.equal(store.size(), 0)
})

test('the ticket store evicts the oldest entry at capacity', () => {
  const store = new TicketStore(1000, 2)
  const first = store.issue(record)
  const second = store.issue({...record, branch: 'refs/heads/main'})
  const third = store.issue({...record, branch: 'refs/heads/develop'})
  assert.equal(store.size(), 2)
  assert.equal(store.read(first), undefined)
  assert.equal(store.read(second).branch, 'refs/heads/main')
  assert.equal(store.read(third).branch, 'refs/heads/develop')
})

test('callers cannot mutate the stored record', () => {
  const store = new TicketStore()
  const ticket = store.issue(record)
  const got = store.read(ticket)
  got.branch = 'refs/heads/other'
  assert.equal(store.read(ticket).branch, 'refs/heads/master')
})

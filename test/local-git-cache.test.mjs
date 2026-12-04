import {test} from 'node:test'
import assert from 'node:assert/strict'
import {LocalGitCache} from '../src/local-git.ts'
import {DiagnosticError} from '../src/diagnostics.ts'

const responses = {
  'remote get-url origin': 'git@git.example:team/pay-center.git\n',
  'symbolic-ref --short -q HEAD': 'master\n',
  'for-each-ref --format=%(refname:short) refs/heads': 'master\nrelease/1.0\n',
}

function countingGit(answers = responses) {
  const calls = []
  const git = async (_cwd, args) => {
    calls.push(args.join(' '))
    return answers[args.join(' ')]
  }
  return {calls, git}
}

test('the same checkout is probed once inside the TTL and re-probed after it', async () => {
  let clock = 1_000
  const {calls, git} = countingGit()
  const cache = new LocalGitCache(30_000, git, () => clock)

  const first = await cache.read('G:/work/pay-center')
  assert.equal(calls.length, 3)
  assert.equal(first.gitUrl, 'git@git.example:team/pay-center.git')
  assert.deepEqual(first.branches, ['master', 'release/1.0'])

  const second = await cache.read('G:/work/pay-center')
  assert.equal(calls.length, 3, 'a repeat lookup inside the TTL must not spawn git again')
  assert.deepEqual(second, first)

  clock += 30_001
  await cache.read('G:/work/pay-center')
  assert.equal(calls.length, 6, 'the entry must expire with the TTL')
})

test('a directory without a checkout is cached as a miss', async () => {
  const {calls, git} = countingGit({})
  const cache = new LocalGitCache(30_000, git, () => 1_000)
  assert.equal(await cache.read('G:/work/none'), undefined)
  assert.equal(await cache.read('G:/work/none'), undefined)
  assert.equal(calls.length, 3, 'a failed probe is reused instead of paying another three processes')
})

test('an aborted probe does not poison the cache', async () => {
  const {calls, git} = countingGit()
  const cache = new LocalGitCache(30_000, git, () => 1_000)
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    cache.read('G:/work/pay-center', controller.signal),
    error => error instanceof DiagnosticError && error.diagnostic.reason === 'ABORTED',
  )
  assert.equal(calls.length, 0)
  const value = await cache.read('G:/work/pay-center')
  assert.equal(value.gitUrl, 'git@git.example:team/pay-center.git')
  assert.equal(calls.length, 3)
})

test('an empty cwd is not probed at all', async () => {
  const {calls, git} = countingGit()
  const cache = new LocalGitCache(30_000, git, () => 1_000)
  assert.equal(await cache.read(''), undefined)
  assert.equal(calls.length, 0)
})

test('the cache is bounded and evicts the oldest checkout', async () => {
  let probes = 0
  const git = async () => {
    probes += 1
    return undefined
  }
  const cache = new LocalGitCache(30_000, git, () => 1_000, 2)
  await cache.read('G:/a')
  await cache.read('G:/b')
  const afterTwo = probes
  assert.equal(afterTwo, 6)

  await cache.read('G:/a')
  assert.equal(probes, afterTwo, 'the recently used entry stays cached')

  await cache.read('G:/c')
  assert.equal(probes, afterTwo + 3, 'adding a third checkout evicts the oldest')

  await cache.read('G:/a')
  assert.equal(probes, afterTwo + 3, 'the recently used entry survived eviction')
  await cache.read('G:/b')
  assert.equal(probes, afterTwo + 6, 'the evicted entry is probed again')
})

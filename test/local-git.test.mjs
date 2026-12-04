import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readLocalGit, normalizeGitUrl, sameRepo} from '../src/local-git.ts'

function fakeGit(responses) {
  return async (_cwd, args) => responses[args.join(' ')]
}

test('a workspace checkout yields origin, current branch and local branches', async () => {
  const git = fakeGit({
    'remote get-url origin': 'git@git.example:team/nl_onilon.git\n',
    'symbolic-ref --short -q HEAD': 'SIT/sit_focus\n',
    'for-each-ref --format=%(refname:short) refs/heads': 'master\nSIT/sit_focus\n',
  })
  const local = await readLocalGit('G:/work/nl_onilon', git)
  assert.equal(local.gitUrl, 'git@git.example:team/nl_onilon.git')
  assert.equal(local.branch, 'SIT/sit_focus')
  assert.deepEqual(local.branches, ['master', 'SIT/sit_focus'])
})

test('a missing origin or a failing git command is ignored', async () => {
  assert.equal(await readLocalGit('G:/work/none', fakeGit({})), undefined)
  assert.equal(await readLocalGit('', fakeGit({})), undefined)
  const partial = await readLocalGit('G:/work/repo', fakeGit({
    'remote get-url origin': 'https://git.example/team/pay.git',
  }))
  assert.deepEqual(partial, {gitUrl: 'https://git.example/team/pay.git', branches: []})
})

test('http, ssh and scp addresses normalize to the same repository', () => {
  const url = 'https://git.example/team/pay-center'
  assert.equal(normalizeGitUrl('http://git.example/team/pay-center.git'), 'git.example/team/pay-center')
  assert.equal(normalizeGitUrl('git@git.example:team/pay-center.git'), 'git.example/team/pay-center')
  assert.equal(sameRepo('ssh://git@git.example:22/team/pay-center.git', url), true)
  assert.equal(sameRepo('https://git.example/team/other', url), false)
  assert.equal(sameRepo('', url), false)
})

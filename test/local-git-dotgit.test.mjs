/**
 * 直读 `.git` 的探测：只做名称加速，布局不认识必须回退 git 进程。
 * 这里用真实临时目录构造布局，不 mock fs——解析对象就是磁盘上的真实文件。
 */
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {readGitMetadata, readLocalGit} from '../src/local-git.ts'

const sha = 'b'.repeat(40)

function scratch(build) {
  const dir = mkdtempSync(join(tmpdir(), 'code-search-dotgit-'))
  try {
    build(dir)
  } catch (error) {
    rmSync(dir, {recursive: true, force: true})
    throw error
  }
  return dir
}

function writeRef(dir, ref, content = `${sha}\n`) {
  const file = join(dir, 'refs', 'heads', ...ref.split('/'))
  mkdirSync(dirname(file), {recursive: true})
  writeFileSync(file, content)
}

function writeConfig(gitDir, body) {
  writeFileSync(join(gitDir, 'config'), body)
}

/** 普通仓库：`.git` 是目录，HEAD 指向 refs/heads/<branch>。 */
function plainRepo(dir, {head = 'ref: refs/heads/master', branches = ['master', 'release/1.0']} = {}) {
  const gitDir = join(dir, '.git')
  mkdirSync(gitDir, {recursive: true})
  writeFileSync(join(gitDir, 'HEAD'), `${head}\n`)
  writeConfig(gitDir, '[core]\n\tbare = false\n[remote "origin"]\n\turl = https://git.example/team/pay-center.git\n')
  for (const branch of branches) writeRef(gitDir, branch)
  return gitDir
}

function countingGit(answers = {}) {
  const calls = []
  const git = async (_cwd, args) => {
    calls.push(args.join(' '))
    return answers[args.join(' ')]
  }
  return {calls, git}
}

test('a plain checkout is read straight from .git without spawning git', async () => {
  const dir = scratch(dir => plainRepo(dir))
  try {
    const metadata = readGitMetadata(dir)
    assert.equal(metadata.gitUrl, 'https://git.example/team/pay-center.git')
    assert.equal(metadata.branch, 'master')
    assert.deepEqual([...metadata.branches].sort(), ['master', 'release/1.0'])

    const {calls, git} = countingGit()
    const viaProbe = await readLocalGit(dir, git)
    assert.equal(calls.length, 0, '直读命中时不应再启动 git 进程')
    assert.deepEqual(viaProbe, metadata)
  } finally {
    rmSync(dir, {recursive: true, force: true})
  }
})

test('a detached HEAD keeps the branches but reports no current branch', () => {
  const dir = scratch(dir => plainRepo(dir, {head: sha}))
  try {
    const metadata = readGitMetadata(dir)
    assert.equal('branch' in metadata, false)
    assert.deepEqual([...metadata.branches].sort(), ['master', 'release/1.0'])
  } finally {
    rmSync(dir, {recursive: true, force: true})
  }
})

test('a worktree reads HEAD from its gitdir and branches from commondir', () => {
  const dir = scratch(dir => {
    const gitDir = plainRepo(join(dir, 'main'), {branches: ['master']})
    const worktreeGit = join(gitDir, 'worktrees', 'wt')
    mkdirSync(worktreeGit, {recursive: true})
    writeFileSync(join(worktreeGit, 'HEAD'), 'ref: refs/heads/feat\n')
    writeFileSync(join(worktreeGit, 'commondir'), '../..\n')
    mkdirSync(join(dir, 'wt'), {recursive: true})
    writeFileSync(join(dir, 'wt', '.git'), `gitdir: ${worktreeGit}\n`)
  })
  try {
    const metadata = readGitMetadata(join(dir, 'wt'))
    assert.equal(metadata.gitUrl, 'https://git.example/team/pay-center.git')
    assert.equal(metadata.branch, 'feat')
    assert.deepEqual(metadata.branches, ['master'])
  } finally {
    rmSync(dir, {recursive: true, force: true})
  }
})

test('branches packed into packed-refs are listed alongside loose refs', () => {
  const dir = scratch(dir => {
    const gitDir = plainRepo(dir, {branches: ['master']})
    writeFileSync(join(gitDir, 'packed-refs'), [
      '# pack-refs with: peeled fully-peeled sorted ',
      `${'1'.repeat(40)} refs/heads/packed/one`,
      `${'2'.repeat(40)} refs/heads/packed/two`,
      `^${'3'.repeat(40)}`,
      '',
    ].join('\n'))
  })
  try {
    const metadata = readGitMetadata(dir)
    assert.deepEqual(
      [...metadata.branches].sort(),
      ['master', 'packed/one', 'packed/two'],
    )
  } finally {
    rmSync(dir, {recursive: true, force: true})
  }
})

test('a directory without a checkout falls back to the three git processes', async () => {
  const dir = scratch(() => {})
  try {
    assert.equal(readGitMetadata(dir), undefined)
    const {calls, git} = countingGit({
      'remote get-url origin': 'git@git.example:team/pay-center.git\n',
      'symbolic-ref --short -q HEAD': 'master\n',
      'for-each-ref --format=%(refname:short) refs/heads': 'master\n',
    })
    const value = await readLocalGit(dir, git)
    assert.equal(calls.length, 3)
    assert.equal(value.gitUrl, 'git@git.example:team/pay-center.git')
    assert.equal(value.branch, 'master')
  } finally {
    rmSync(dir, {recursive: true, force: true})
  }
})

test('a checkout without an origin url is left to git instead of guessing', async () => {
  const dir = scratch(dir => {
    const gitDir = plainRepo(dir)
    writeConfig(gitDir, '[core]\n\tbare = false\n')
  })
  try {
    assert.equal(readGitMetadata(dir), undefined)
    const {calls, git} = countingGit({
      'remote get-url origin': 'https://git.example/team/pay-center.git\n',
      'symbolic-ref --short -q HEAD': 'master\n',
      'for-each-ref --format=%(refname:short) refs/heads': 'master\n',
    })
    const value = await readLocalGit(dir, git)
    assert.equal(calls.length, 3, '没有 origin 时必须回退，不能自己拼地址')
    assert.equal(value.branch, 'master')
  } finally {
    rmSync(dir, {recursive: true, force: true})
  }
})

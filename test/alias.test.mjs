import {test} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {aliasFile, aliasLimit, dispatchAlias} from '../src/alias.ts'

const repoId = 'a'.repeat(64)
const otherId = 'b'.repeat(64)
const gitUrl = 'https://git.example/team/pay'
const otherUrl = 'https://git.example/team/other'

function homeDir() {
  return mkdtempSync(join(tmpdir(), 'code-search-alias-'))
}

function thrown(run) {
  try { run() } catch (error) { return error }
  assert.fail('expected an error')
}

test('spoken names resolve to one repository or branch', () => {
  const home = homeDir()
  try {
    assert.equal(existsSync(aliasFile(home)), false)
    assert.deepEqual(dispatchAlias({}, home), {aliases: []})
    assert.equal(existsSync(aliasFile(home)), false)

    const project = dispatchAlias({name: '  Pay  ', repoId, gitUrl}, home)
    assert.deepEqual(project, {name: 'pay', repoId, gitUrl})
    assert.equal('branch' in project, false)
    assert.deepEqual(dispatchAlias({name: 'PAY'}, home), {found: true, name: 'pay', repoId, gitUrl})
    assert.deepEqual(dispatchAlias({name: '支付', repoId, gitUrl}, home).name, '支付')
    assert.deepEqual(dispatchAlias({name: '支付'}, home), {found: true, name: '支付', repoId, gitUrl})
    assert.deepEqual(dispatchAlias({name: '支  付'}, home), {found: false, name: '支 付'})

    const branch = dispatchAlias({name: '支付主干', repoId, gitUrl, branch: 'master'}, home)
    assert.deepEqual(branch, {name: '支付主干', repoId, gitUrl, branch: 'refs/heads/master'})
    assert.deepEqual(dispatchAlias({name: '支付主干', repoId, gitUrl, branch: 'refs/heads/master'}, home), branch)
    assert.deepEqual(dispatchAlias({name: '支付主干', repoId, gitUrl, branch: 'origin/master'}, home), branch)
    const listed = dispatchAlias({}, home).aliases.map(item => item.name)
    assert.deepEqual(listed, ['pay', '支付', '支付主干'])

    const again = JSON.parse(readFileSync(aliasFile(home), 'utf8'))
    assert.equal(again.aliases[2].branch, 'refs/heads/master')
    assert.deepEqual(dispatchAlias({name: '支付主干'}, home).branch, 'refs/heads/master')
  } finally {
    rmSync(home, {recursive: true, force: true})
  }
})

test('an existing spoken name changes target only when replace is set', () => {
  const home = homeDir()
  try {
    dispatchAlias({name: '支付', repoId, gitUrl, branch: 'master'}, home)
    const before = readFileSync(aliasFile(home), 'utf8')
    const conflict = dispatchAlias({name: '支付', repoId: otherId, gitUrl: otherUrl}, home)
    assert.equal(conflict.conflict, true)
    assert.equal(conflict.repoId, repoId)
    assert.equal(conflict.branch, 'refs/heads/master')
    assert.equal(readFileSync(aliasFile(home), 'utf8'), before)

    const replaced = dispatchAlias({name: '支付', repoId: otherId, gitUrl: otherUrl, replace: true}, home)
    assert.deepEqual(replaced, {name: '支付', repoId: otherId, gitUrl: otherUrl})
    assert.equal(dispatchAlias({name: '支付', remove: true}, home).removed, true)
    assert.deepEqual(dispatchAlias({name: '支付', remove: true}, home), {removed: false, name: '支付'})
    assert.deepEqual(dispatchAlias({}, home), {aliases: []})
  } finally {
    rmSync(home, {recursive: true, force: true})
  }
})

test('invalid alias input and a corrupt book do not overwrite the file', () => {
  const home = homeDir()
  try {
    dispatchAlias({name: '支付', repoId, gitUrl}, home)
    const before = readFileSync(aliasFile(home), 'utf8')
    for (const args of [
      {name: '支付', repoId, gitUrl, remove: true},
      {name: '  ', repoId, gitUrl},
      {name: '支付', repoId: 'nope', gitUrl},
      {name: '支付', repoId, gitUrl: 'https://user:secret-canary@git.example/team/pay'},
      {name: '支付', repoId, gitUrl, branch: 'HEAD'},
      {name: '支付', replace: 'true'},
    ]) {
      const error = thrown(() => dispatchAlias(args, home))
      assert.equal(error.diagnostic.reason, 'ALIAS_INVALID')
      assert.equal(JSON.stringify(error.diagnostic).includes('secret-canary'), false)
    }
    assert.equal(readFileSync(aliasFile(home), 'utf8'), before)

    writeFileSync(aliasFile(home), '{ "token": "secret-canary" }', 'utf8')
    const failed = thrown(() => dispatchAlias({name: '别的', repoId, gitUrl}, home))
    assert.equal(failed.diagnostic.reason, 'CONFIG_READ_FAILED')
    assert.equal(JSON.stringify(failed.diagnostic).includes('secret-canary'), false)
    assert.equal(readFileSync(aliasFile(home), 'utf8'), '{ "token": "secret-canary" }')
  } finally {
    rmSync(home, {recursive: true, force: true})
  }
})

test('unreadable rows are skipped and counted, while writes stay blocked', () => {
  const home = homeDir()
  try {
    dispatchAlias({name: '支付', repoId, gitUrl}, home)
    const book = JSON.parse(readFileSync(aliasFile(home), 'utf8'))
    book.aliases.push({name: '损坏', repoId: 'nope', gitUrl})
    book.aliases.push({name: '支付', repoId: otherId, gitUrl: otherUrl})
    writeFileSync(aliasFile(home), JSON.stringify(book), 'utf8')

    const listed = dispatchAlias({}, home)
    assert.deepEqual(listed.aliases.map(item => item.name), ['支付'])
    assert.equal(listed.skipped, 2, '非法条目与重名条目都要计数')
    // 查询指向好条目时照常可用，不受坏行影响。
    assert.equal(dispatchAlias({name: '支付'}, home).found, true)

    for (const args of [
      {name: '别的', repoId, gitUrl},
      {name: '支付', remove: true},
    ]) {
      const error = thrown(() => dispatchAlias(args, home))
      assert.equal(error.diagnostic.reason, 'CONFIG_READ_FAILED', '写操作不能顺手删掉没读懂的行')
    }
    assert.equal(JSON.parse(readFileSync(aliasFile(home), 'utf8')).aliases.length, 3, '文件原样保留')
  } finally {
    rmSync(home, {recursive: true, force: true})
  }
})

test('the alias book stops at its limit and keeps the names already stored', () => {
  const home = homeDir()
  try {
    for (let i = 0; i < aliasLimit; i++) {
      dispatchAlias({name: `name-${i}`, repoId, gitUrl}, home)
    }
    assert.equal(thrown(() => dispatchAlias({name: 'one-more', repoId, gitUrl}, home)).diagnostic.reason, 'ALIAS_LIMIT')
    assert.equal(dispatchAlias({}, home).aliases.length, aliasLimit)
    assert.equal(dispatchAlias({name: 'name-0', repoId, gitUrl, branch: 'dev', replace: true}, home).branch, 'refs/heads/dev')
  } finally {
    rmSync(home, {recursive: true, force: true})
  }
})

import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {writeJsonAtomic} from '../src/atomic-file.ts'

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'code-search-atomic-'))
  try {
    return fn(dir)
  } finally {
    rmSync(dir, {recursive: true, force: true})
  }
}

test('atomic write leaves a complete, readable JSON file', () => {
  withDir(dir => {
    const file = join(dir, 'code-search', 'node.json')
    writeJsonAtomic(file, {nodeUrl: 'https://node.example:7443'})
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), {nodeUrl: 'https://node.example:7443'})
    // 目录会自动创建，且不留下临时文件。
    assert.deepEqual(readdirSync(join(dir, 'code-search')), ['node.json'])
  })
})

test('an existing file is replaced without a window of partial content', () => {
  withDir(dir => {
    const file = join(dir, 'aliases.json')
    writeFileSync(file, '{"aliases":[{"name":"old"}]}\n')
    writeJsonAtomic(file, {aliases: [{name: 'new'}]})
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), {aliases: [{name: 'new'}]})
  })
})

test('a failed rename keeps the previous file and removes the temp file', () => {
  withDir(dir => {
    const target = join(dir, 'node.json')
    mkdirSync(target)
    writeFileSync(join(target, 'keep.txt'), 'x')
    assert.throws(() => writeJsonAtomic(target, {nodeUrl: 'https://x'}))
    assert.ok(readdirSync(dir).includes('node.json'))
    const dangling = readdirSync(dir).filter(name => name.endsWith('.tmp'))
    assert.deepEqual(dangling, [])
  })
})

test('non-ASCII content round-trips as UTF-8', () => {
  withDir(dir => {
    const file = join(dir, 'x.json')
    writeJsonAtomic(file, {name: '支付中心 · pay'})
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).name, '支付中心 · pay')
  })
})

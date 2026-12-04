import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {loadNodeAddress, saveNodeAddress} from '../src/node-address.ts'

test('saved node address survives a reload and overrides the patch', () => {
  const home = mkdtempSync(join(tmpdir(), 'code-search-node-'))
  try {
    const saved = saveNodeAddress({nodeUrl: 'https://192.168.1.19:8443'}, home)
    assert.equal(saved.nodeUrl, 'https://192.168.1.19:8443')
    assert.deepEqual(loadNodeAddress(home), saved)
    writeFileSync(join(home, 'code-search', 'node.json'), '{', 'utf8')
    assert.equal(loadNodeAddress(home), undefined)
  } finally {
    rmSync(home, {recursive: true, force: true})
  }
})

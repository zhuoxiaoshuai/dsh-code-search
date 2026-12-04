import assert from 'node:assert/strict'
import test from 'node:test'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { dshHome, homeFromModuleUrl } from '../src/node-address.ts'

function moduleUrlUnderHome(home) {
  return pathToFileURL(join(home, 'profiles', 'web', 'node_modules', 'dsh-code-search', 'lib', 'index.js')).href
}

test('dshHome prefers $DSH_HOME', () => {
  assert.equal(dshHome({ DSH_HOME: join(tmpdir(), 'custom-home') }, 'file:///nowhere/index.js'), join(tmpdir(), 'custom-home'))
})

test('dshHome derives the host home from the installed profile path', () => {
  const home = join(tmpdir(), 'host-home')
  const url = moduleUrlUnderHome(home)
  assert.equal(homeFromModuleUrl(url), home)
  assert.equal(dshHome({ APPDATA: join(tmpdir(), 'appdata') }, url), home)
})

test('dshHome falls back to ~/.dsh outside a profile', () => {
  const url = pathToFileURL(join(tmpdir(), 'plain-src', 'node-address.js')).href
  assert.equal(homeFromModuleUrl(url), undefined)
  assert.equal(dshHome({ APPDATA: join(tmpdir(), 'appdata') }, url), join(homedir(), '.dsh'))
})

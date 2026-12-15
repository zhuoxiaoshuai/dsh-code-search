import {test} from 'node:test'
import assert from 'node:assert/strict'
import {isToolBridgeBody, registerToolBridge} from '../src/tool-bridge.ts'

test('tool bridge accepts only the three registered tool names and an object args', () => {
  for (const name of ['code', 'code_server', 'code_alias']) {
    assert.equal(isToolBridgeBody({name, args: {}}), true)
  }
  assert.equal(isToolBridgeBody({name: 'dsh_hub_code_search', args: {}}), false)
  assert.equal(isToolBridgeBody({name: 'code', args: []}), false)
  assert.equal(isToolBridgeBody({name: 'code', args: null}), false)
  assert.equal(isToolBridgeBody({name: 'code'}), false)
  assert.equal(isToolBridgeBody({name: 'code', args: '{}'}), false)
  assert.equal(isToolBridgeBody(null), false)
})

test('tool bridge registers one exact authenticated route, never a business API', () => {
  let route
  let disposed = 0
  registerToolBridge({
    effect: register => register(),
    webServer: {
      register(value) {
        route = value
        return () => { disposed += 1 }
      },
    },
    tools: {async execute() { return {results: []} } },
  })
  assert.equal(route.kind, 'exact')
  assert.equal(route.path, '/plugins/code-search/tool')
  assert.equal(route.auth, 'required')
  assert.equal(typeof route.handler, 'function')
  assert.equal(disposed, 0)
})

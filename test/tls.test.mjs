import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createServer} from 'node:https'
import {once} from 'node:events'
import {SearchNode} from '../src/core.ts'
import {DiagnosticError} from '../src/diagnostics.ts'

const key = readFileSync(new URL('./fixtures/self-signed-key.pem', import.meta.url))
const cert = readFileSync(new URL('./fixtures/self-signed-cert.pem', import.meta.url))

async function selfSignedNode() {
  const server = createServer({key, cert}, (_req, res) => {
    res.writeHead(200, {'content-type': 'application/json'})
    res.end('{"repositories":[]}')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {server, url: `https://127.0.0.1:${server.address().port}`}
}

async function closeServer(server) {
  server.closeAllConnections()
  server.close()
  await once(server, 'close')
}

test('default mode still talks to a self-signed node', async () => {
  const {server, url} = await selfSignedNode()
  try {
    const node = new SearchNode(url)
    node.setLogger(() => {})
    assert.equal(node.tlsMode(), 'insecure')
    const data = await node.call('/repos', {})
    assert.deepEqual(data.repositories, [])
  } finally {
    await closeServer(server)
  }
})

test('tlsVerify: true rejects a self-signed node with a TLS reason', async () => {
  const {server, url} = await selfSignedNode()
  try {
    const node = new SearchNode(url, true)
    node.setLogger(() => {})
    assert.equal(node.tlsMode(), 'verify')
    await assert.rejects(
      node.call('/repos', {}),
      error => error instanceof DiagnosticError && error.diagnostic.reason.startsWith('TLS'),
    )
  } finally {
    await closeServer(server)
  }
})

test('setTlsVerify toggles the next request without rebuilding the endpoint', async () => {
  const {server, url} = await selfSignedNode()
  try {
    const node = new SearchNode(url, true)
    node.setLogger(() => {})
    node.setTlsVerify(false)
    assert.equal(node.tlsMode(), 'insecure')
    const data = await node.call('/repos', {})
    assert.deepEqual(data.repositories, [])
    node.setTlsVerify(true)
    await assert.rejects(node.call('/repos', {}), error => error instanceof DiagnosticError)
  } finally {
    await closeServer(server)
  }
})

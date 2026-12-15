/**
 * 把 ui/fixtures 的演示节点暴露成 DSH 能访问的 HTTP 节点。
 * 只用于本地联调：监听 127.0.0.1，不落任何文件。
 */
import { createServer } from 'node:http'
import { createDemoNode } from './fixtures.mjs'

const PORT = Number(process.env.FAKE_NODE_PORT || 4319)
const node = createDemoNode()
const BODY_LIMIT = 2 * 1024 * 1024

function send(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  })
  res.end(body)
}

const server = createServer(async (req, res) => {
  if (req.method !== 'POST') {
    send(res, 405, {error: 'METHOD_NOT_ALLOWED'})
    return
  }
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > BODY_LIMIT) {
      send(res, 413, {error: 'BODY_TOO_LARGE'})
      return
    }
    chunks.push(chunk)
  }
  let input = {}
  if (chunks.length) {
    try {
      input = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {
      send(res, 400, {error: 'INVALID_JSON'})
      return
    }
  }
  try {
    const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
    const data = await node.call(path, input)
    send(res, 200, data)
  } catch (error) {
    const reason = error?.diagnostic?.reason || error?.code || 'SERVICE_FAULT'
    const message = error?.message || '演示节点失败'
    send(res, 500, {error: reason, reason, message, stage: 'node'})
  }
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`fixture node http://127.0.0.1:${PORT}`)
})

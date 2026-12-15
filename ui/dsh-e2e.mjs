/**
 * 把 DSH `--json` 事件流整理成页面可读的联调证据。
 *
 * 用法：
 *   dsh --profile code-search-e2e --json "<prompt>" *> "$env:TEMP\dsh-e2e.jsonl"
 *   node ui/dsh-e2e.mjs "$env:TEMP\dsh-e2e.jsonl"
 */
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const input = process.argv[2]
if (!input) throw new Error('用法：node ui/dsh-e2e.mjs <dsh --json 输出文件>')

const lines = readFileSync(input, 'utf8').split(/\r?\n/)
const events = []
for (const line of lines) {
  const text = line.trim()
  if (!text.startsWith('{')) continue
  try {
    events.push(JSON.parse(text))
  } catch {
    // dsh 的 stderr 可能混进来；只保留能解析的事件。
  }
}

const calls = []
const results = new Map()
let final = null
let usage = null
for (const event of events) {
  if (event.type === 'tool_call') {
    calls.push({id: event.callId, tool: event.tool, input: event.input, result: null, status: null})
  } else if (event.type === 'tool_result') {
    results.set(event.callId, event.result)
  } else if (event.type === 'final') {
    final = event
  } else if (event.type === 'status' && event.usage) {
    usage = event.usage
  }
}

for (const call of calls) {
  const raw = results.get(call.id)
  if (typeof raw !== 'string') {
    call.result = {error: 'missing tool result'}
    call.status = 'unknown'
    continue
  }
  try {
    call.result = JSON.parse(raw)
    call.status = call.result.status || 'ok'
  } catch {
    call.result = {raw}
    call.status = 'unknown'
  }
}

const server = calls.find(call => call.tool === 'code_server')?.result
const output = {
  generatedAt: new Date().toISOString(),
  source: basename(input),
  profile: process.env.DSH_E2E_PROFILE || 'code-search-e2e',
  model: process.env.DSH_E2E_MODEL || 'DeepSeek-V4.1-Flash-1017',
  nodeUrl: server?.nodeUrl || '',
  sessionId: final?.sessionId || '',
  final: final?.text || '',
  usage,
  calls,
}
const target = join(HERE, 'dsh-e2e.json')
writeFileSync(target, `${JSON.stringify(output, null, 2)}\n`)
console.log(`${target}: ${calls.length} calls, ${statSync(target).size} bytes`)

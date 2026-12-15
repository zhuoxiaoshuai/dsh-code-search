/**
 * 回包体积预算：防止节点返回的长行/长文件把一次 code 调用撑成几十万字符。
 * 这里用构造的最坏输入测字符量，不依赖真实节点。
 */
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {CodeTool} from '../src/code-tool.ts'
import {Resolver} from '../src/resolver.ts'
import {OPEN_CONTENT_CHARS, OPEN_TOTAL_CHARS} from '../src/limits.ts'

const repoId = 'a'.repeat(64)
const gitUrl = 'https://git.example/team/pay-center'
const commit = 'b'.repeat(40)

function harness(open) {
  const call = async (path, input) => {
    if (path === '/repos') return {repositories: [{repoId, gitUrl, name: 'pay-center'}]}
    if (path === '/branches') return {branches: [{name: 'refs/heads/main'}]}
    if (path === '/search') {
      return {
        matches: Array.from({length: 40}, (_, index) => ({
          commit, path: `src/very/long/directory/name/component-${index}.ts`, line: index + 1,
          preview: `命中预览${index}-${'x'.repeat(240)}`,
        })),
      }
    }
    if (path === '/open') return open(input)
    throw new Error(`unexpected ${path}`)
  }
  const resolver = new Resolver((path, input) => call(path, input), () => [])
  return new CodeTool(resolver, call, () => 'https://10.0.0.1:7443')
}

function parse(value) {
  return JSON.parse(value)
}

async function confirm(tool) {
  const repo = parse(await tool.execute({repo: 'pay-center'}, {}))
  const branch = parse(await tool.execute({resolutionId: repo.resolutionId, optionValue: repo.ask.options[0].value}, {}))
  return parse(await tool.execute({resolutionId: branch.resolutionId, optionValue: branch.ask.options[0].value}, {}))
}

function longWindow(input) {
  const line = offset => `L${input.startLine + offset}-${'x'.repeat(1_000)}`
  return {
    content: Array.from({length: input.endLine - input.startLine + 1}, (_, offset) => line(offset)).join('\n'),
    commit: input.commit,
    startLine: input.startLine,
    endLine: input.endLine,
  }
}

test('one search window stays under the character budget even with long previews', async () => {
  const tool = harness(longWindow)
  await confirm(tool)
  const result = await tool.execute({query: 'count'}, {})
  assert.ok(result.length <= 9_000, `search 回包 ${result.length} 字符，超过预算`)
  const parsed = JSON.parse(result)
  assert.equal(parsed.matches.length, 20)
  for (const item of parsed.matches) assert.ok([...item.preview].length <= 241)
})

test('a repository card keeps descriptions clipped', async () => {
  const tool = harness(longWindow)
  const result = await tool.execute({repo: 'pay-center'}, {})
  assert.ok(result.length <= 4_000, `仓库卡片 ${result.length} 字符，超过预算`)
  const parsed = JSON.parse(result)
  for (const option of parsed.ask.options) {
    assert.ok([...option.description].length <= 81)
    assert.ok([...option.label].length <= 49)
  }
})

test('a single open clips long lines and keeps the matched line', async () => {
  const tool = harness(longWindow)
  await confirm(tool)
  const searched = parse(await tool.execute({query: 'count'}, {}))
  const opened = parse(await tool.execute({ref: searched.matches[19].ref, before: 20, after: 79}, {}))
  assert.equal(opened.status, 'ok')
  assert.equal(opened.contentTruncated, true)
  assert.ok(opened.contentChars <= OPEN_CONTENT_CHARS)
  const matchedLine = opened.content.split('\n').find(line => line.startsWith(`L${searched.matches[19].line}-`))
  assert.ok(matchedLine, '命中行必须留在裁剪后的内容里')
  assert.ok([...matchedLine].length <= 401)
})

test('refs batch never exceeds the total character budget', async () => {
  const tool = harness(longWindow)
  await confirm(tool)
  const searched = parse(await tool.execute({query: 'count'}, {}))
  const opened = parse(await tool.execute({refs: searched.matches.slice(0, 3).map(item => item.ref)}, {}))
  assert.equal(opened.opened, 3)
  const total = opened.results.reduce((sum, item) => sum + (item.content?.length ?? 0), 0)
  assert.ok(total <= OPEN_TOTAL_CHARS, `批量内容 ${total} 字符，超过预算`)
  for (const item of opened.results) assert.ok(item.contentChars <= OPEN_CONTENT_CHARS)
})

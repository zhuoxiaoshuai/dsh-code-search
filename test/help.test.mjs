import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  CODE_HELP_DESCRIPTION,
  CODE_HELP_PARAMETERS,
  CODE_HELP_QUERY_MAX_MATCHES,
  CODE_HELP_TOPICS,
  CODE_HELP_TOPIC_IDS,
  CODE_HELP_TOOL_SUMMARIES,
  buildCodeHelpReceipt,
  buildCodeHelpToolCatalog,
  dispatchCodeHelp,
  findCodeHelpTopic,
  searchCodeHelp,
} from '../src/help.ts'
import { CODE_SEARCH_AI_TOOL_NAMES } from '../src/index.ts'
import { STATUSES } from '../src/status.ts'

const TOOL_NAMES = [...CODE_SEARCH_AI_TOOL_NAMES, 'code_search_memory']
const MANUAL = readFileSync(fileURLToPath(new URL('../docs/操作手册.md', import.meta.url)), 'utf8')

test('help topics cover capabilities, operations and troubleshooting with stable ids', () => {
  assert.deepEqual(CODE_HELP_TOPIC_IDS, [
    'capabilities',
    'getting-started',
    'node',
    'target',
    'search',
    'open',
    'aliases',
    'page',
    'assistant',
    'statuses',
    'limits',
    'ai-tools',
    'troubleshooting',
  ])
  for (const topic of CODE_HELP_TOPICS) {
    assert.match(topic.id, /^[a-z][a-z-]*$/)
    assert.ok(topic.title.trim() && topic.summary.trim(), `${topic.id} 缺标题或摘要`)
    assert.ok(topic.keywords.length >= 3, `${topic.id} 关键词过少`)
    assert.ok(topic.details.length >= 3, `${topic.id} 说明条目过少`)
    assert.ok(topic.details.every(detail => detail.trim().length > 0), `${topic.id} 有空说明`)
  }
  // 插件是什么、如何操作、客户遇到问题怎么排查，三类问题都要有明确落点。
  const ids = new Set(CODE_HELP_TOPIC_IDS)
  for (const id of ['capabilities', 'getting-started', 'assistant', 'troubleshooting']) {
    assert.ok(ids.has(id), `缺少帮助主题 ${id}`)
  }
})

test('every help topic keeps a matching section in the user manual', () => {
  for (const topic of CODE_HELP_TOPICS) {
    const heading = new RegExp(`^## (?:\\d+\\. )?${topic.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm')
    assert.match(MANUAL, heading, `docs/操作手册.md 缺少主题「${topic.title}」的小节`)
  }
  // 安装包不带截图；手册靠确切文案定位，维护约定必须写明截图 alt 要求。
  assert.match(MANUAL, /alt 文案/)
  for (const tool of TOOL_NAMES) assert.ok(MANUAL.includes(`\`${tool}\``), `操作手册未提到工具 ${tool}`)
  for (const status of STATUSES) assert.ok(MANUAL.includes(`\`${status}\``), `操作手册未提到状态词 ${status}`)
})

test('findCodeHelpTopic matches ids and titles case-insensitively', () => {
  assert.equal(findCodeHelpTopic('search')?.id, 'search')
  assert.equal(findCodeHelpTopic('  SEARCH  ')?.id, 'search')
  assert.equal(findCodeHelpTopic('检索代码并翻页')?.id, 'search')
  assert.equal(findCodeHelpTopic(''), undefined)
  assert.equal(findCodeHelpTopic('no-such-topic'), undefined)
})

test('searchCodeHelp requires all tokens and ranks head matches before body mentions', () => {
  const alias = searchCodeHelp('别名 conflict')
  assert.equal(alias[0]?.id, 'aliases')
  assert.ok(alias.some(topic => topic.id === 'troubleshooting'))
  assert.equal(searchCodeHelp('zzz-不存在的词').length, 0)
  assert.equal(searchCodeHelp('   ').length, 0)
  const node = searchCodeHelp('节点 不可达')
  assert.ok(node.length > 0)
  assert.ok(node.every(topic => {
    const haystack = [topic.id, topic.title, topic.summary, ...topic.keywords, ...topic.details].join('\n').toLowerCase()
    return haystack.includes('节点') && haystack.includes('不可达')
  }))
})

test('buildCodeHelpReceipt returns overview, single topic, query matches and unknown-topic validation', () => {
  const overview = buildCodeHelpReceipt({ toolNames: TOOL_NAMES })
  assert.equal(overview.ok, true)
  assert.equal(overview.topic, 'capabilities')
  assert.match(overview.title, /了解代码检索插件/)
  assert.ok(Array.isArray(overview.details) && overview.details.length > 0)
  assert.deepEqual(overview.tools.map(tool => tool.name), TOOL_NAMES)
  assert.ok(overview.tools.every(tool => typeof tool.summary === 'string' && tool.summary.length > 0))
  assert.deepEqual(overview.topics.map(topic => topic.id), CODE_HELP_TOPIC_IDS)
  assert.match(overview.help, /topic/)

  const single = buildCodeHelpReceipt({ topic: 'open', toolNames: TOOL_NAMES })
  assert.equal(single.ok, true)
  assert.equal(single.topic, 'open')
  assert.equal('tools' in single, false)
  assert.ok(single.details.some(detail => detail.includes('more.next')))

  const unknown = buildCodeHelpReceipt({ topic: 'nope', toolNames: TOOL_NAMES })
  assert.equal(unknown.ok, false)
  assert.equal(unknown.code, 'UNKNOWN_TOPIC')
  assert.deepEqual(unknown.topics, CODE_HELP_TOPIC_IDS)

  const matched = buildCodeHelpReceipt({ query: '续读', toolNames: TOOL_NAMES })
  assert.equal(matched.ok, true)
  assert.equal(matched.matched, true)
  assert.ok(matched.matches.length > 0)
  assert.equal(matched.matches[0].topic, 'open')
  assert.ok(matched.total >= matched.matches.length)

  const none = buildCodeHelpReceipt({ query: 'zzz-不存在的词', toolNames: TOOL_NAMES })
  assert.equal(none.ok, true)
  assert.equal(none.matched, false)
  assert.deepEqual(none.matches, [])
  assert.deepEqual(none.tools.map(tool => tool.name), TOOL_NAMES)
  assert.match(none.help, /没有命中/)
})

test('broad help queries cap topic bodies and report omitted topics', () => {
  const broad = buildCodeHelpReceipt({ query: '插件', toolNames: TOOL_NAMES })
  assert.equal(broad.ok, true)
  assert.ok(broad.matches.length <= CODE_HELP_QUERY_MAX_MATCHES)
  assert.ok(broad.total >= broad.matches.length)
  if (broad.total > broad.matches.length) {
    assert.equal(broad.omitted, broad.total - broad.matches.length)
    assert.match(broad.help, /展示前/)
  }
})

test('buildCodeHelpToolCatalog only lists requested tools and falls back for unknown names', () => {
  const catalog = buildCodeHelpToolCatalog(['code', 'code_help', 'code', 'other_tool'])
  assert.deepEqual(catalog.map(tool => tool.name), ['code', 'code_help', 'other_tool'])
  assert.equal(catalog[0].summary, CODE_HELP_TOOL_SUMMARIES.code)
  assert.match(catalog[2].summary, /具体用法以工具描述为准/)
})

test('dispatchCodeHelp rejects unknown or non-string arguments instead of degrading to overview', () => {
  const rejected = dispatchCodeHelp({ topic: 'open', extra: 1 }, TOOL_NAMES)
  assert.equal(rejected.ok, false)
  assert.equal(rejected.code, 'INVALID_ARGUMENTS')
  assert.deepEqual(rejected.rejected, ['extra'])
  assert.deepEqual(rejected.accepted, ['topic', 'query'])

  const badTopic = dispatchCodeHelp({ topic: 42 }, TOOL_NAMES)
  assert.equal(badTopic.ok, false)
  assert.equal(badTopic.field, 'topic')

  const badQuery = dispatchCodeHelp({ query: ['节点'] }, TOOL_NAMES)
  assert.equal(badQuery.ok, false)
  assert.equal(badQuery.field, 'query')

  const blank = dispatchCodeHelp({ topic: '  ', query: '   ' }, TOOL_NAMES)
  assert.equal(blank.ok, true)
  assert.equal(blank.topic, 'capabilities')

  const trimmed = dispatchCodeHelp({ topic: ' search ' }, TOOL_NAMES)
  assert.equal(trimmed.ok, true)
  assert.equal(trimmed.topic, 'search')
})

test('assistant whitelist includes code_help and the tool catalog names every allowed tool', () => {
  assert.deepEqual([...CODE_SEARCH_AI_TOOL_NAMES], ['code', 'code_server', 'code_alias', 'code_help'])
  const catalog = buildCodeHelpToolCatalog(TOOL_NAMES)
  for (const name of TOOL_NAMES) {
    assert.ok(catalog.some(tool => tool.name === name), `帮助工具目录缺少 ${name}`)
    assert.ok(CODE_HELP_TOOL_SUMMARIES[name], `缺少 ${name} 的说明`)
  }
  assert.ok(CODE_HELP_DESCRIPTION.length <= 160, `code_help 描述过长：${CODE_HELP_DESCRIPTION.length}`)
  assert.match(CODE_HELP_DESCRIPTION, /topic/)
  assert.match(CODE_HELP_DESCRIPTION, /query/)
  assert.deepEqual(Object.keys(CODE_HELP_PARAMETERS), ['topic', 'query'])
})
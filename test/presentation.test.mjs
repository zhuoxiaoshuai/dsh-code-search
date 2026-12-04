import test from 'node:test'
import assert from 'node:assert/strict'
import { codeCallView, codeMeta, codeResultView } from '../src/presentation.ts'

test('codeCallView titles a search with the query and repo', () => {
  assert.equal(codeCallView({ query: 'handleTurn' }).title, '代码搜索 · handleTurn')
  assert.equal(codeCallView({ repo: 'dsh', query: 'x' }).title, '代码搜索 · dsh · x')
})

test('codeCallView titles a node change with the target address', () => {
  assert.equal(codeCallView({ nodeUrl: 'http://10.0.0.5:8080' }).title, '设置代码节点 · http://10.0.0.5:8080')
  // 无参数调用是「查询当前地址」，分不清是哪个工具，交给宿主通用标题。
  assert.equal(codeCallView({}), undefined)
  assert.equal(codeCallView(null), undefined)
})

test('codeMeta keeps only the stable fields and never throws', () => {
  const meta = codeMeta({}, JSON.stringify({ status: 'ready', total: 12, repo: 'dsh', matches: new Array(500).fill({}) }))
  assert.deepEqual(meta, { status: 'ready', total: 12, repo: 'dsh' })
  assert.deepEqual(codeMeta({}, 'not json'), {})
  assert.deepEqual(codeMeta({}, '[1,2]'), {})
  // presentationMeta 契约不允许返回 undefined。
  assert.notEqual(codeMeta({}, undefined), undefined)
})

test('codeMeta tolerates a denied node change and surfaces the reason', () => {
  const meta = codeMeta({}, JSON.stringify({ status: 'denied', nodeUrl: 'http://old:1', reason: '用户未批准' }))
  assert.equal(meta.status, 'denied')
  assert.equal(meta.nodeUrl, 'http://old:1')
  assert.equal(meta.reason, '用户未批准')
})

test('codeResultView turns the status into a human title and keeps the content', () => {
  const content = [{ type: 'text', text: 'found 12' }]
  const view = codeResultView({}, { content, isError: false, meta: { status: 'ready', total: 12, repo: 'dsh' } })
  assert.equal(view.card, 'generic')
  assert.equal(view.title, '已定位仓库 · dsh · 12 处')
  assert.equal(view.content, content)
  assert.equal(codeResultView({}, { content, isError: false }), undefined)
  assert.equal(codeResultView({}, { content, isError: false, meta: { status: 'error' } }).title, '失败')
})

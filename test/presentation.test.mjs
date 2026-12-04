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

test('codeCallView titles paging and batch opens', () => {
  assert.equal(codeCallView({ cursor: 'q_0123abcd' }).title, '代码续页')
  assert.equal(codeCallView({ refs: ['f_1', 'f_2'] }).title, '打开 2 处代码')
  assert.equal(codeCallView({}), undefined)
})

test('codeMeta records the paging cursor and batch size without the payload', () => {
  const meta = codeMeta({}, JSON.stringify({
    status: 'ready', query: 'count', total: 45, more: {cursor: 'q_0123abcd', remaining: 25},
  }))
  assert.deepEqual(meta, {status: 'ready', total: 45, cursor: 'q_0123abcd', remaining: 25})

  const batch = codeMeta({}, JSON.stringify({status: 'ok', count: 3, opened: 2, results: [{}, {}, {}]}))
  assert.equal(batch.refCount, 3)
})

test('every status the tools can emit has a card label', () => {
  const labels = ['ready', 'ok', 'indexing', 'need_repo', 'need_branch', 'unknown', 'invalid', 'expired', 'not_found', 'denied', 'unavailable', 'error', 'aborted']
  for (const status of labels) {
    const view = codeResultView({}, {content: [], isError: false, meta: {status}})
    assert.notEqual(view.title, status, `${status} 缺少中文标签`)
  }
})

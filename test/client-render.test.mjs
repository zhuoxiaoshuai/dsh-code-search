import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {build} from 'esbuild'

const root = fileURLToPath(new URL('..', import.meta.url))

// 客户端是 TSX，`node --experimental-strip-types` 不转 JSX；用与 build-client.mjs 同一套 esbuild
// 现场打成 CJS（react / react-dom 一并打进，不新增依赖，也避免 ESM 里动态 require 内置模块的限制），
// 再交给 react-dom/server 做渲染冒烟。
const ENTRY = `
export {createElement} from 'react'
export {renderToStaticMarkup} from 'react-dom/server'
export {CodeSearchPage} from './src/client/CodeSearchPage.tsx'
export {StatusPill} from './src/client/components/StatusPill.tsx'
export {Exchange} from './src/client/components/Exchange.tsx'
export {LogDrawer} from './src/client/components/LogDrawer.tsx'
`

const temp = mkdtempSync(join(tmpdir(), 'code-search-render-'))
const bundlePath = join(temp, 'client-kit.cjs')
try {
  const output = await build({
    stdin: {contents: ENTRY, resolveDir: root, sourcefile: 'entry.ts', loader: 'ts'},
    bundle: true,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    write: false,
    logLevel: 'silent',
  })
  writeFileSync(bundlePath, output.outputFiles[0].text)
} catch (error) {
  rmSync(temp, {recursive: true, force: true})
  throw error
}
const kit = (await import(pathToFileURL(bundlePath).href)).default
rmSync(temp, {recursive: true, force: true})

const {createElement: h, renderToStaticMarkup} = kit

/** 渲染静态 HTML；收集 console.error，便于区分「预期内的 SSR 提示」与真正的渲染错误。 */
function render(element) {
  const errors = []
  const original = console.error
  console.error = (...args) => { errors.push(args.map(String).join(' ')) }
  try {
    return {html: renderToStaticMarkup(element), errors}
  } finally {
    console.error = original
  }
}

test('CodeSearchPage renders its first screen without a browser', () => {
  const {html, errors} = render(h(kit.CodeSearchPage, {conversationId: 'session-12345678', tabId: 'console'}))
  assert.match(html, />代码检索</)
  for (const label of ['目标', '检索', '文件', '工具', '验收']) {
    assert.ok(html.includes(`>${label}</button>`), `缺少页签：${label}`)
  }
  assert.ok(html.includes('先确认一个仓库和分支'))
  assert.ok(html.includes('读取仓库候选'))
  assert.ok(html.includes('等待调用'))
  assert.ok(html.includes('回包日志'))
  // 首屏只有 usePageRequestScope 的 useLayoutEffect 会在 SSR 下留一条 React 提示，其它错误都不该有。
  assert.deepEqual(errors.filter(line => !line.includes('useLayoutEffect')), [])
})

test('StatusPill renders the shared status word and optional prefix', () => {
  assert.match(render(h(kit.StatusPill, {status: 'need_repo'})).html, /等待选择仓库/)
  assert.match(render(h(kit.StatusPill, {status: 'denied'})).html, /未获授权/)
  assert.match(render(h(kit.StatusPill, {status: undefined})).html, /等待调用/)
  assert.match(render(h(kit.StatusPill, {status: 'ok', prefix: 'code'})).html, /code · 成功/)
})

test('Exchange and LogDrawer render request/response blocks and the empty log state', () => {
  const exchange = render(h(kit.Exchange, {request: {query: 'count'}, response: {status: 'ready'}, maxHeight: 120})).html
  assert.ok(exchange.includes('请求值'))
  assert.ok(exchange.includes('返回值'))
  assert.ok(exchange.includes('query'))
  assert.ok(exchange.includes('ready'))

  const drawer = render(h(kit.LogDrawer, {logs: [], onClear: () => {}})).html
  assert.ok(drawer.includes('回包日志'))
  assert.ok(drawer.includes('最近 0/80 次'))
})
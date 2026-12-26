import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {apply, CODE_SEARCH_AI_TOOL_NAMES} from '../src/index.ts'

function capturedDeclaration() {
  const home = mkdtempSync(join(tmpdir(), 'code-search-workset-declaration-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  let declaration
  try {
    const ctx = {
      logger: {info() {}, warn() {}, error() {}},
      tools: {register() { return () => {}}},
      webServer: {register() { return () => {}}},
      effect(callback) { return callback() },
      reflect: {
        get(name) {
          if (name !== 'worksetEntries') return undefined
          return {register(value) { declaration = value; return () => {}}}
        },
      },
    }
    apply(ctx, {})
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    rmSync(home, {recursive: true, force: true})
  }
  return declaration
}

test('workset declaration lists all four plugin tools so the catalog and record page group them under 代码检索', () => {
  const declaration = capturedDeclaration()
  assert.ok(declaration, '插件应注册工作集声明')
  assert.equal(declaration.plugin, 'dsh-code-search')
  assert.equal(declaration.label, '代码检索')
  // 记录页与预设目录按这里声明的工具名把调用归到插件；缺一个就会被自动发现拆成另一组。
  assert.deepEqual([...declaration.tools], ['code', 'code_server', 'code_alias', 'code_help'])
  assert.deepEqual([...declaration.tools], [...CODE_SEARCH_AI_TOOL_NAMES])
  assert.equal(declaration.tools.includes('code_search_memory'), false, '助手记忆工具不属于插件工具面')
  // 字段级 tools 保持不变：项目与分支字段只作用于 code。
  const field = declaration.fields.find(item => item.key === 'projects')
  assert.deepEqual([...field.tools], ['code'])
})
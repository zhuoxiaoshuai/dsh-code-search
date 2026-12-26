import {test} from 'node:test'
import assert from 'node:assert/strict'
import {CODE_DESCRIPTION, CODE_PARAMETERS} from '../src/code-tool.ts'

const BODY_CHAR_BUDGET = 110
const SCHEMA_CHAR_BUDGET = 240
const SCHEMA_TOKEN_BUDGET = 120

/** 与 dsh-tool-search/catalog.ts 同口径：CJK 1.5 字符/token，其余 4 字符/token。 */
function estimateTokens(value) {
  let cjk = 0
  let other = 0
  for (const char of value) {
    if (/[\u3000-\u9fff\uf900-\ufaff]/.test(char)) cjk += 1
    else other += 1
  }
  return Math.ceil(cjk / 1.5 + other / 4)
}

function parameterDescriptions() {
  return Object.values(CODE_PARAMETERS).map(item => String(item.description ?? ''))
}

test('should keep the code eager schema within budget when descriptions grow', () => {
  const params = parameterDescriptions()
  const chars = [CODE_DESCRIPTION, ...params].reduce((sum, item) => sum + item.length, 0)
  const tokens = [CODE_DESCRIPTION, ...params].reduce((sum, item) => sum + estimateTokens(item), 0)

  assert.equal(params.length, 14, 'code 应有 14 个参数描述（含 cursor/refs/before/after）')
  assert.ok(CODE_DESCRIPTION.length <= BODY_CHAR_BUDGET, `description 本体 ${CODE_DESCRIPTION.length} 字符，超过预算 ${BODY_CHAR_BUDGET}`)
  assert.ok(chars <= SCHEMA_CHAR_BUDGET, `描述文本合计 ${chars} 字符，超过预算 ${SCHEMA_CHAR_BUDGET}`)
  assert.ok(tokens <= SCHEMA_TOKEN_BUDGET, `描述文本估算 ${tokens} token，超过预算 ${SCHEMA_TOKEN_BUDGET}`)
})

test('should keep the single-entry contract when the description is trimmed', () => {
  assert.match(CODE_DESCRIPTION, /仓库/)
  assert.match(CODE_DESCRIPTION, /repo/)
  assert.match(CODE_DESCRIPTION, /branch/)
  assert.match(CODE_DESCRIPTION, /插件完成/, '描述应说明模糊匹配由插件完成')
  assert.match(CODE_DESCRIPTION, /status/)
  assert.match(CODE_DESCRIPTION, /next/, '描述应指向返回值 next，否则流程引导会丢失')
  assert.match(CODE_DESCRIPTION, /taskId/, '描述应说明同一任务原样回传 taskId')
  assert.match(CODE_DESCRIPTION, /有 dsh_hub_project_get_context 先查/, '描述应说明工具列表里有该工具时先查，没装时不能依赖它')
  assert.match(CODE_DESCRIPTION, /代码检索/, '描述应说明这是代码检索入口，而不只是定位工具')
  assert.match(CODE_DESCRIPTION, /打开源码/, '描述应说明打开源码也走本工具')
  assert.match(CODE_DESCRIPTION, /本地仅定位/, '描述应说明本地工具只用于定位仓库/分支，检索与打开走本工具')
  assert.equal(/code_resolve|code_search|code_pull|code_open|ticket/.test(CODE_DESCRIPTION), false, '描述不应再提旧工具或 ticket')
})

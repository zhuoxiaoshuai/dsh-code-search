/**
 * 契约自检：按真实 CodeTool 跑一遍定位 → 确认 → 检索 → 续页 → 打开，
 * 再用无效参数、过期令牌、任务隔离把边界打一遍。
 *
 * 每条检查都留下请求与回包，页面可以直接展开看原始 JSON。
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { dispatchAlias } from '../src/alias.ts'
import { STATUSES } from '../src/status.ts'
import { optionalTaskId } from '../src/task-id.ts'
import { consoleHome, createRuntime, pluginVersion } from './runtime.mjs'
import { repos } from './fixtures.mjs'

const STATUS_SET = new Set(STATUSES)
const TASK_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/
const RESOLUTION_ID = /^r_[0-9a-f]{12}$/
const REF_ID = /^f_[0-9a-f]{8}$/
const CURSOR_ID = /^q_[0-9a-f]{8}$/
const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function selftestHome() {
  return join(consoleHome, `selfcheck-${process.pid}`)
}

function assertStatus(json, expected) {
  assert(json && typeof json === 'object', '回包不是 JSON 对象')
  assert(json.status === expected, `status 应为 ${expected}，实际 ${json.status}`)
}

export async function runSelfCheck({ home } = {}) {
  const started = Date.now()
  const runHome = home ?? selftestHome()
  mkdirSync(join(runHome, 'code-search'), {recursive: true})
  const runtime = createRuntime({mode: 'demo', home: runHome})
  const checks = []
  const calls = []
  let lastCall = null

  async function code(args) {
    const at = Date.now()
    let taskId
    try {
      taskId = optionalTaskId(args.taskId)
    } catch (error) {
      throw new Error(`taskId 校验失败：${error.message}`)
    }
    const raw = await runtime.codeTool.execute(args, {sessionKey: 'selfcheck', taskId})
    let json
    try {
      json = JSON.parse(raw)
    } catch {
      json = {raw}
    }
    lastCall = {args, json, ms: Date.now() - at}
    calls.push(lastCall)
    return json
  }

  async function step(group, name, fn) {
    const at = Date.now()
    try {
      const detail = await fn()
      checks.push({group, name, pass: true, detail, request: lastCall?.args ?? null, response: lastCall?.json ?? null, ms: Date.now() - at})
    } catch (error) {
      checks.push({group, name, pass: false, detail: error?.message ?? String(error), request: lastCall?.args ?? null, response: lastCall?.json ?? null, ms: Date.now() - at})
    }
  }

  const repo = repos.find(item => item.name === 'pay-center')
  let taskId = ''
  let repoCard = null
  let branchCard = null
  let searchResult = null
  let opened = null

  await step('定位', '未指定仓库时回仓库卡片', async () => {
    const json = await code({})
    assertStatus(json, 'need_repo')
    assert(RESOLUTION_ID.test(json.resolutionId ?? ''), 'resolutionId 不是 r_ 加 12 位十六进制')
    assert(TASK_ID.test(json.taskId ?? ''), 'taskId 格式不合法')
    assert(Array.isArray(json.ask?.options) && json.ask.options.length > 0, '仓库卡片没有 options')
    assert(json.ask.options.every(option => typeof option.value === 'string' && option.value.startsWith('repo:')), '仓库选项值不是 repo: 开头')
    taskId = json.taskId
    repoCard = json
    return `need_repo · ${json.ask.options.length} 个候选 · 共 ${json.total} 个仓库 · ${json.resolutionId}`
  })

  await step('定位', '选择仓库后回分支卡片', async () => {
    const option = repoCard.ask.options.find(item => item.label === 'pay-center') ?? repoCard.ask.options[0]
    const json = await code({resolutionId: repoCard.resolutionId, optionValue: option.value, taskId})
    assertStatus(json, 'need_branch')
    assert(Array.isArray(json.ask?.options) && json.ask.options.length > 0, '分支卡片没有 options')
    assert(json.ask.options.every(option => typeof option.value === 'string' && option.value.startsWith('refs/heads/')), '分支选项值不是 refs/heads/ 开头')
    branchCard = json
    return `need_branch · 建议 ${json.ask.options.length} 个分支 · ${json.repo}`
  })

  await step('定位', '选中可见分支后 ready', async () => {
    const branch = branchCard.ask.options.find(item => item.value === 'refs/heads/master') ?? branchCard.ask.options[0]
    const json = await code({resolutionId: branchCard.resolutionId, optionValue: branch.value, taskId})
    assertStatus(json, 'ready')
    assert(json.branch === 'master' || branch.value.endsWith(`/${json.branch}`), 'branch 应为短名')
    assert(json.repo && typeof json.repo.gitUrl === 'string', 'ready 回包缺少 repo')
    assert(typeof json.announce === 'string' && json.announce.length > 0, 'ready 回包缺少 announce')
    return `ready · ${json.repo.name} @ ${json.branch} · ${json.taskId}`
  })

  await step('检索', '检索窗口不超过 20 条', async () => {
    const json = await code({query: 'order', taskId})
    assertStatus(json, 'ready')
    assert(Array.isArray(json.matches) && json.matches.length > 0, '没有命中')
    assert(json.matches.length <= 20, `窗口返回 ${json.matches.length} 条，超过 20`)
    assert(json.total >= json.matches.length, 'total 小于本页命中数')
    assert(json.matches.every(item => REF_ID.test(item.ref ?? '')), '命中里出现非法 ref')
    assert(json.matches.every(item => COMMIT_ID.test(item.commit ?? '')), '命中里出现短哈希或空 commit')
    assert(json.matches.every(item => Number.isSafeInteger(item.line) && item.line >= 1), '命中里出现非法行号')
    assert(json.matches.every(item => typeof item.preview === 'string' && item.preview.length <= 242), 'preview 超过 240 字符')
    if (json.total > 20) {
      assert(json.more && CURSOR_ID.test(json.more.cursor ?? ''), '超过 20 条时没有 more.cursor')
      assert(json.more.remaining > 0, 'more.remaining 不大于 0')
    }
    searchResult = json
    return `ready · ${json.matches.length}/${json.total} 条 · ${json.more ? `续页 ${json.more.cursor}` : '无续页'}`
  })

  await step('检索', '续页令牌返回下一页', async () => {
    assert(searchResult?.more?.cursor, '上一项没有生成续页令牌')
    const json = await code({cursor: searchResult.more.cursor, taskId})
    assertStatus(json, 'ready')
    assert(Array.isArray(json.matches) && json.matches.length > 0, '续页没有命中')
    assert(json.matches[0].ref !== searchResult.matches[0].ref, '续页与第一页第一条相同，切片没有前进')
    assert(json.total === searchResult.total, '续页的 total 与第一页不一致')
    return `ready · 第 2 页 ${json.matches.length} 条 · 令牌 ${searchResult.more.cursor}`
  })

  await step('打开', '按 ref 打开固定版本', async () => {
    const hit = searchResult.matches[0]
    const json = await code({ref: hit.ref, taskId})
    assertStatus(json, 'ok')
    assert(json.path === hit.path, '打开路径与命中路径不一致')
    assert(json.commit === hit.commit, '打开 commit 与命中 commit 不一致')
    assert(typeof json.content === 'string' && json.content.length > 0, '打开内容为空')
    assert(json.contentChars <= 12_000, `contentChars ${json.contentChars} 超过 12,000`)
    assert(json.content.length === json.contentChars, 'contentChars 与 content 长度不一致')
    assert(Number.isSafeInteger(json.startLine) && Number.isSafeInteger(json.endLine), '缺少行号窗口')
    assert(json.endLine >= json.startLine, '行号窗口倒置')
    assert(json.endLine - json.startLine + 1 <= 300, '行号窗口超过 300 行')
    opened = json
    return `ok · ${json.path}:${json.startLine}-${json.endLine} · ${json.contentChars} 字符`
  })

  await step('打开', '批量打开最多 3 处', async () => {
    const refs = searchResult.matches.slice(0, 3).map(item => item.ref)
    const json = await code({refs, taskId})
    assertStatus(json, 'ok')
    assert(json.count === 3 && json.results.length === 3, '批量回包条数不是 3')
    assert(json.opened === 3, '批量打开计数不是 3')
    assert(json.results.every(item => item.status === 'ok'), '批量结果里有非 ok 条目')
    return `ok · ${json.opened}/${json.count} 处 · ${json.results.map(item => item.path.split('/').pop()).join(', ')}`
  })

  await step('边界', 'ref 传数字回 invalid', async () => {
    const json = await code({ref: 42, taskId})
    assertStatus(json, 'invalid')
    assert(json.field === 'ref', `field 应为 ref，实际 ${json.field}`)
    return 'invalid · field=ref'
  })

  await step('边界', '未知 ref 回 expired', async () => {
    const json = await code({ref: 'f_00000000', taskId})
    assertStatus(json, 'expired')
    return 'expired · ref=f_00000000'
  })

  await step('边界', '未知 cursor 回 expired', async () => {
    const json = await code({cursor: 'q_00000000', taskId})
    assertStatus(json, 'expired')
    return 'expired · cursor=q_00000000'
  })

  await step('边界', 'refs 超过 3 个回 invalid', async () => {
    const refs = searchResult.matches.slice(0, 4).map(item => item.ref)
    const json = await code({refs, taskId})
    assertStatus(json, 'invalid')
    assert(json.field === 'refs', `field 应为 refs，实际 ${json.field}`)
    return `invalid · field=refs · 收到 ${refs.length} 个`
  })

  await step('边界', 'before 超过 299 回 invalid', async () => {
    const json = await code({ref: opened.ref, before: 400, taskId})
    assertStatus(json, 'invalid')
    assert(json.field === 'before', `field 应为 before，实际 ${json.field}`)
    return 'invalid · field=before · 上限 299'
  })

  await step('边界', '过期 resolutionId 回 expired', async () => {
    const json = await code({resolutionId: 'r_000000000000', optionValue: 'repo:x', taskId})
    assertStatus(json, 'expired')
    return 'expired · r_000000000000'
  })

  await step('任务', '换 taskId 打开时带 sourceTaskId', async () => {
    const json = await code({ref: opened.ref, taskId: 'task-20261214-abcdef12'})
    assertStatus(json, 'ok')
    assert(json.taskId === 'task-20261214-abcdef12', '回包没有回显显式 taskId')
    assert(json.sourceTaskId === taskId, '没有带出源任务的 sourceTaskId')
    return `ok · sourceTaskId=${json.sourceTaskId}`
  })

  await step('任务', '宿主包装层拒绝非法 taskId', async () => {
    let rejected = false
    try {
      optionalTaskId('bad id with spaces')
    } catch {
      rejected = true
    }
    assert(rejected, 'optionalTaskId 接受了非法 taskId')
    lastCall = {
      args: {taskId: 'bad id with spaces'},
      json: {status: 'invalid', field: 'taskId', next: 'taskId 只允许字母、数字和 . _ : -；不传会自动生成。'},
    }
    return '拒绝 "bad id with spaces"'
  })

  await step('别名', '空库可列出', async () => {
    const json = dispatchAlias({}, runHome)
    assert(Array.isArray(json.aliases), 'aliases 不是数组')
    lastCall = {args: {}, json}
    return `aliases=0 · skipped=${json.skipped ?? 0}`
  })
  await step('别名', '写入别名', async () => {
    const json = dispatchAlias({name: '支付中心', repoId: repo.repoId, gitUrl: repo.gitUrl}, runHome)
    assert(json.name === '支付中心', '别名没有写入')
    assert(json.repoId === repo.repoId, 'repoId 没有保存')
    lastCall = {args: {name: '支付中心'}, json}
    return `name=${json.name} · branch=${json.branch ?? '（未指定）'}`
  })

  await step('别名', '同名不同目标返回 conflict', async () => {
    const json = dispatchAlias({name: '支付中心', repoId: repo.repoId, gitUrl: repo.gitUrl, branch: 'develop'}, runHome)
    assert(json.conflict === true, '同名不同目标没有返回 conflict')
    lastCall = {args: {name: '支付中心', branch: 'develop'}, json}
    return `conflict · 原 branch=${json.branch ?? '（未指定）'}`
  })

  await step('别名', '删除别名', async () => {
    const json = dispatchAlias({name: '支付中心', remove: true}, runHome)
    assert(json.removed === true, '别名没有删除')
    lastCall = {args: {name: '支付中心', remove: true}, json}
    return 'removed=true'
  })

  await step('统计', '进程计数与目录缓存可读', async () => {
    const snapshot = runtime.metrics.snapshot()
    assert(snapshot.calls >= 10, `calls 只有 ${snapshot.calls}`)
    assert(Object.keys(snapshot.status).length > 0, '没有状态计数')
    const catalog = runtime.catalog.stats()
    assert(Number.isInteger(catalog.hit) && Number.isInteger(catalog.miss) && Number.isInteger(catalog.size), 'catalog stats 字段不全')
    lastCall = {args: {stats: true}, json: {snapshot, catalog}}
    return `${snapshot.calls} 次调用 · 目录 hit=${catalog.hit} miss=${catalog.miss} size=${catalog.size}`
  })

  await step('契约', '所有回包 status 都在 13 个词内', async () => {
    const seen = new Set()
    for (const call of calls) {
      const status = call.json?.status
      if (status === undefined) continue
      assert(STATUS_SET.has(status), `未知状态 ${status}`)
      seen.add(status)
    }
    assert(seen.size >= 6, `只覆盖了 ${seen.size} 个状态`)
    return `${seen.size} 个状态：${[...seen].join(', ')}`
  })

  const passed = checks.filter(item => item.pass).length
  runtime.node.setLogger(() => {})
  return {
    ok: passed === checks.length,
    passed,
    total: checks.length,
    durationMs: Date.now() - started,
    pluginVersion,
    checks,
    calls,
  }
}

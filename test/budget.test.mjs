import {test} from 'node:test'
import assert from 'node:assert/strict'
import {ExecutionBudget, EXECUTION_BUDGET_MS, budgetedTimeout, withBudget} from '../src/budget.ts'
import {CodeTool} from '../src/code-tool.ts'
import {Resolver} from '../src/resolver.ts'
import {searchTimeoutMs} from '../src/core.ts'

const repoId = 'a'.repeat(64)
const gitUrl = 'https://git.example/team/pay-center'

function harness() {
  const calls = []
  const call = async (path, input, timeoutMs, signal) => {
    calls.push({path, input, timeoutMs})
    if (path === '/repos') return {repositories: [{repoId, gitUrl, name: 'pay-center'}]}
    throw new Error(`unexpected ${path}`)
  }
  // 与 index.ts 的装配一致：节点请求取 min(自身预算, 剩余预算)。
  const budgeted = (path, input, timeoutMs, signal) => call(path, input, budgetedTimeout(timeoutMs ?? searchTimeoutMs), signal)
  const resolver = new Resolver((path, input, signal) => budgeted(path, input, searchTimeoutMs, signal), () => [])
  return {tool: new CodeTool(resolver, budgeted, () => 'https://10.0.0.1:7443'), calls}
}

function parse(value) {
  return JSON.parse(value)
}

test('a request takes the smaller of its own budget and the remaining execution budget', () => {
  let clock = 1000
  const budget = new ExecutionBudget(60_000, () => clock)
  assert.equal(budget.remaining(), 60_000)
  assert.equal(budget.timeoutFor(65_000), 60_000)
  clock += 30_000
  assert.equal(budget.timeoutFor(65_000), 30_000)
  assert.equal(budget.timeoutFor(1_000), 1_000)
})

test('an exhausted budget refuses the request instead of issuing it', () => {
  let clock = 1000
  const budget = new ExecutionBudget(60_000, () => clock)
  clock += 59_500
  assert.throws(
    () => budget.timeoutFor(65_000),
    error => error?.diagnostic?.reason === 'BUDGET_EXHAUSTED' && error.diagnostic.retryable === true,
  )
})

test('without a budget the requested timeout is untouched', () => {
  // 直接调用 CodeTool 的单测没有预算上下文，行为必须与 0.7.2 一致。
  assert.equal(budgetedTimeout(65_000), 65_000)
  assert.equal(budgetedTimeout(), searchTimeoutMs)
})

test('an exhausted budget surfaces a structured retryable error and never calls the node', async () => {
  const {tool, calls} = harness()
  const result = parse(await withBudget(new ExecutionBudget(0), () => tool.execute({repo: 'pay-center'}, {})))
  assert.equal(result.status, 'error')
  assert.match(result.why, /预算已用完/)
  assert.match(result.next, /稍后用同一参数重试/)
  assert.equal('reason' in result, false, '对外仍不暴露原因码，与其它失败保持同一形状')
  assert.equal(calls.length, 0, '预算不足时不应发出请求')
  assert.equal(result.next.includes('dsh_hub_code_search'), false, '预算耗尽不是传输故障，不给网关退路')
})

test('a normal call still passes the full single-request budget to the node', async () => {
  const {tool, calls} = harness()
  const result = parse(await withBudget(new ExecutionBudget(), () => tool.execute({repo: 'pay-center'}, {})))
  assert.equal(result.status, 'need_repo')
  assert.equal(calls.length, 1)
  assert.ok(calls[0].timeoutMs <= searchTimeoutMs && calls[0].timeoutMs > searchTimeoutMs - 1_000)
  assert.ok(EXECUTION_BUDGET_MS >= searchTimeoutMs)
})

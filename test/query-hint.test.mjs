import {test} from 'node:test'
import assert from 'node:assert/strict'
import {zeroHitHints} from '../src/query-hint.ts'
import {ZERO_HIT_HINT_MAX} from '../src/limits.ts'
import {CodeTool} from '../src/code-tool.ts'
import {Resolver} from '../src/resolver.ts'

test('sym: and file: qualifiers each get a concrete rewrite', () => {
  const sym = zeroHitHints('sym:OrderService')
  assert.ok(sym.some(hint => hint.includes('去掉 sym:')))
  const file = zeroHitHints('file:src/pay OrderService')
  assert.ok(file.some(hint => hint.includes('file:')))
  const negated = zeroHitHints('-file:test OrderService')
  assert.ok(negated.some(hint => hint.includes('file:')))
})

test('case:yes and regex queries get targeted advice', () => {
  assert.ok(zeroHitHints('case:yes timeout').some(hint => hint.includes('case:no')))
  assert.ok(zeroHitHints('foo.*Bar').some(hint => hint.includes('正则')))
  assert.ok(zeroHitHints('a|b').some(hint => hint.includes('正则')))
})

test('multi-term and plain queries stay bounded and non-empty', () => {
  const multi = zeroHitHints('OrderService pay timeout')
  assert.ok(multi.some(hint => hint.includes('一个')))
  const plain = zeroHitHints('timeout')
  assert.equal(plain.length >= 1, true)
  assert.equal(zeroHitHints('   ').length, 0)
  const many = zeroHitHints('sym:foo file:src/pay case:yes foo.*bar baz')
  assert.ok(many.length <= ZERO_HIT_HINT_MAX)
  assert.equal(new Set(many).size, many.length)
})

test('a zero-hit search turns the hint list into the next instruction', async () => {
  const repoId = 'a'.repeat(64)
  const call = async (path) => {
    if (path === '/repos') return {repositories: [{repoId, gitUrl: 'https://git.example/team/pay-center', name: 'pay-center'}]}
    if (path === '/branches') return {branches: [{name: 'refs/heads/main'}]}
    if (path === '/search') return {matches: []}
    throw new Error(`unexpected ${path}`)
  }
  const tool = new CodeTool(new Resolver((path, input) => call(path, input), () => []), call, () => 'https://10.0.0.1:7443')
  const parse = value => JSON.parse(value)
  const repo = parse(await tool.execute({repo: 'pay-center'}, {}))
  const branch = parse(await tool.execute({resolutionId: repo.resolutionId, optionValue: repo.ask.options[0].value}, {}))
  await tool.execute({resolutionId: branch.resolutionId, optionValue: branch.ask.options[0].value}, {})
  const result = parse(await tool.execute({query: 'sym:OrderService'}, {}))
  assert.equal(result.status, 'ready')
  assert.equal(result.matches.length, 0)
  assert.match(result.next, /去掉 sym:/)
})
/**
 * 性能回归守卫：只测「本机 CPU 微基准 + 进程内端到端」，不打真实节点。
 *
 * 阈值取基线中位数的 3 倍（下限见 BUDGETS），目的不是压榨数字，而是拦住
 * 数量级回退（例如又把本地 git 改成每次 eagerly 探测、或在热路径里加同步 IO）。
 * 超出即退出码 1，npm run verify 会拦住发版。
 */
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {performance} from 'node:perf_hooks'
import {rankBranches, rankRepos} from '../src/resolve.ts'
import {LocalGitCache} from '../src/local-git.ts'
import {CodeTool} from '../src/code-tool.ts'
import {Resolver} from '../src/resolver.ts'

const repoId = 'a'.repeat(64)
const gitUrl = 'https://git.example/team/pay-center'
const commit = 'b'.repeat(40)

function fakeNode() {
  return async path => {
    if (path === '/repos') return {repositories: [{repoId, gitUrl, name: 'pay-center'}]}
    if (path === '/branches') return {branches: [{name: 'refs/heads/master'}], total: 1}
    if (path === '/search') return {matches: [{commit, path: 'src/pay.ts', line: 3, preview: 'count++'}]}
    if (path === '/open') return {content: 'count++', startLine: 1, endLine: 100}
    throw new Error(`unexpected ${path}`)
  }
}

function flow(callNode) {
  const tool = new CodeTool(new Resolver(callNode), callNode, () => 'http://node.example')
  return tool
}

async function threeCalls(tool) {
  const repo = JSON.parse(await tool.execute({repo: 'pay-center'}, {}))
  if (repo.status !== 'need_repo') throw new Error(`repo card: ${repo.status}`)
  const branch = JSON.parse(await tool.execute({resolutionId: repo.resolutionId, optionValue: repo.ask.options[0].value}, {}))
  if (branch.status !== 'need_branch') throw new Error(`branch card: ${branch.status}`)
  const ready = JSON.parse(await tool.execute({resolutionId: branch.resolutionId, optionValue: branch.ask.options[0].value, query: 'count'}, {}))
  if (ready.status !== 'ready') throw new Error(`ready: ${ready.status}`)
  return ready
}

const budgets = [
  {name: 'rankRepos(300)', budgetMs: 12, runs: 5, fn: () => rankRepos('pay', Array.from({length: 300}, (_, i) => ({repoId: String(i), gitUrl: `https://git.example/team/repo-${i}`, branches: []})))},
  {name: 'rankBranches(1000)', budgetMs: 20, runs: 5, fn: () => rankBranches('sit', Array.from({length: 1000}, (_, i) => ({name: `refs/heads/feature-${i}`})))},
  {name: 'cold flow (3 tool calls, in-memory node)', budgetMs: 25, runs: 5, fn: () => threeCalls(flow(fakeNode()))},
  {name: 'warm query (cached target, in-memory node)', budgetMs: 10, runs: 5, fn: async () => {
    const tool = flow(fakeNode())
    await threeCalls(tool)
    const out = JSON.parse(await tool.execute({query: 'count'}, {}))
    if (out.status !== 'ready') throw new Error(`warm: ${out.status}`)
  }},
]

const dir = mkdtempSync(join(tmpdir(), 'code-search-guard-'))
const cache = new LocalGitCache()
await cache.read(dir, undefined)
budgets.push({
  name: 'local git cached read',
  budgetMs: 3,
  runs: 9,
  fn: () => cache.read(dir, undefined),
})

const results = []
for (const item of budgets) {
  const samples = []
  for (let i = 0; i < item.runs; i += 1) {
    const started = performance.now()
    await item.fn()
    samples.push(performance.now() - started)
  }
  samples.sort((a, b) => a - b)
  const median = samples[Math.floor(samples.length / 2)]
  results.push({name: item.name, median: Number(median.toFixed(2)), budgetMs: item.budgetMs, pass: median <= item.budgetMs})
}

rmSync(dir, {recursive: true, force: true})

const failed = results.filter(item => !item.pass)
for (const item of results) {
  console.log(`${item.pass ? 'ok  ' : 'FAIL'} ${item.name}: ${item.median} ms (budget ${item.budgetMs} ms)`)
}
if (failed.length) {
  console.error(`performance guard failed: ${failed.map(item => item.name).join(', ')}`)
  process.exitCode = 1
}

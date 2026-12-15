/**
 * 控制台的运行时：真实 CodeTool + 真实 Resolver，只把节点调用换成
 * 演示 fixtures（或用户指定的实时节点）。会话状态、卡片、分页、打开校验
 * 全部走插件源码，页面看到的就是工具的原始 JSON。
 */
import { mkdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dispatchAlias } from '../src/alias.ts'
import { CatalogCache } from '../src/catalog-cache.ts'
import { CodeTool } from '../src/code-tool.ts'
import { SearchNode, searchTimeoutMs } from '../src/core.ts'
import { Metrics } from '../src/metrics.ts'
import { loadNodeAddress } from '../src/node-address.ts'
import { readBranchPage, readRepoList } from '../src/protocol.ts'
import { hostPath, repoDisplayName } from '../src/rank.ts'
import { Resolver } from '../src/resolver.ts'
import { createDemoNode } from './fixtures.mjs'

const UI_ROOT = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = dirname(UI_ROOT)
const packageJson = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'))

export const pluginVersion = typeof packageJson.version === 'string' ? packageJson.version : 'dev'
export const consoleHome = join(tmpdir(), 'dsh-code-search-console')
mkdirSync(join(consoleHome, 'code-search'), {recursive: true})

/** 别名库放在临时目录：页面上写别名不会碰 DSH 的真实配置。 */
export function listAliases(home = consoleHome) {
  try {
    const out = dispatchAlias({}, home)
    return Array.isArray(out.aliases) ? out.aliases : []
  } catch {
    return []
  }
}

export function savedNodeUrl() {
  return loadNodeAddress()?.nodeUrl
}

function demoNodeUrl() {
  return 'demo://code-search-fixtures'
}

export function createRuntime({mode = 'demo', nodeUrl = '', tlsVerify = false, home = consoleHome} = {}) {
  const node = new SearchNode(mode === 'live' ? nodeUrl : '', tlsVerify)
  if (process.env.DSH_CODE_SEARCH_UI_DEBUG === '1') node.setLogger(line => console.error(line))
  else node.setLogger(() => {})

  const demo = createDemoNode()
  const call = async (path, input, timeoutMs, signal) => {
    if (mode === 'live') return node.call(path, input, timeoutMs ?? searchTimeoutMs, undefined, signal)
    return demo.call(path, input)
  }
  const catalogCall = (path, input, signal) => call(path, input, searchTimeoutMs, signal)
  const codeCall = (path, input, timeoutMs, signal) => call(path, input, timeoutMs, signal)
  const catalog = new CatalogCache()
  const resolver = new Resolver(catalogCall, () => listAliases(home), catalog)
  const metrics = new Metrics()
  const codeTool = new CodeTool(resolver, codeCall, () => (mode === 'live' ? node.endpoint() : demoNodeUrl()), metrics, {
    asyncIndexing: true,
    backgroundCall: codeCall,
    onFailure: () => {},
  })
  return {
    mode,
    home,
    node,
    tlsVerify,
    call,
    catalog,
    resolver,
    metrics,
    codeTool,
    nodeUrl: mode === 'live' ? node.endpoint() : demoNodeUrl(),
    repoCache: undefined,
  }
}

function repoDigest(repo) {
  const branches = Array.isArray(repo.branches) ? repo.branches : []
  let updatedAt = ''
  for (const branch of branches) {
    const stamp = typeof branch.lastUpdated === 'string' ? branch.lastUpdated : ''
    if (stamp && stamp > updatedAt) updatedAt = stamp
  }
  return {
    repoId: repo.repoId,
    gitUrl: repo.gitUrl,
    name: typeof repo.name === 'string' && repo.name ? repo.name : repoDisplayName(repo.gitUrl),
    displayName: repoDisplayName(repo.gitUrl),
    hostPath: hostPath(repo.gitUrl),
    branchCount: branches.length,
    branches: branches.slice(0, 6).map(branch => ({
      name: branch.name,
      lastUpdated: typeof branch.lastUpdated === 'string' ? branch.lastUpdated : '',
    })),
    updatedAt,
  }
}

/** 仓库目录：缓存 60 秒，页面上的「刷新」按钮可以强制重读节点。 */
export async function catalogRepos(runtime, refresh = false) {
  const fresh = runtime.repoCache && Date.now() - runtime.repoCache.at < 60_000
  if (!refresh && fresh) return runtime.repoCache.value
  const data = await runtime.call('/repos', {})
  const list = readRepoList(data) ?? []
  const value = {
    repos: list.map(repoDigest),
    total: list.length,
    branchCount: list.reduce((sum, repo) => sum + (Array.isArray(repo.branches) ? repo.branches.length : 0), 0),
  }
  runtime.repoCache = {at: Date.now(), value}
  return value
}

export async function catalogBranches(runtime, input) {
  const keyword = typeof input.keyword === 'string' ? input.keyword : ''
  const page = Number.isInteger(input.page) && input.page >= 1 ? input.page : 1
  const pageSize = Number.isInteger(input.pageSize) && input.pageSize >= 1 ? Math.min(input.pageSize, 100) : 10
  const payload = {repoId: input.repoId, gitUrl: input.gitUrl, keyword, page, pageSize}
  const parsed = readBranchPage(await runtime.call('/branches', payload), keyword)
  if (!parsed) throw new Error('节点没有返回可读的 branches 数组')
  return parsed
}

export function aliasList(home = consoleHome) {
  return dispatchAlias({}, home)
}

export function aliasOp(args, home = consoleHome) {
  return dispatchAlias(args, home)
}

export function runtimeState(runtime) {
  const saved = savedNodeUrl()
  const snapshot = runtime.metrics.snapshot()
  return {
    mode: runtime.mode,
    nodeUrl: runtime.nodeUrl,
    nodeSource: runtime.mode === 'demo' ? 'demo' : 'manual',
    tlsVerify: runtime.tlsVerify ? 'verify' : 'insecure',
    pluginVersion,
    savedNodeUrl: saved ?? '',
    metrics: {...snapshot, catalog: runtime.catalog.stats()},
    aliasCount: listAliases(runtime.home).length,
  }
}

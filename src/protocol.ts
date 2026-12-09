/**
 * 节点回包的唯一解析入口：`/repos` 与 `/branches` 的字段只在这里读。
 *
 * 之前 `readServerRepos`（排名候选）和 `Resolver.listRepos`（全量条目）各自解析
 * `/repos`，字段判定一旦改动就要改两处。现在两边都从 `readRepoList` 出发，
 * 只是投影成不同形状；返回 `undefined` 统一表示「这个接口没给可用结构」。
 */
import { validBranch } from './alias.ts'
import { BRANCH_PAGE_DEFAULT } from './limits.ts'
import { repoDisplayName } from './resolve.ts'
import type { RankedBranch, RankedRepo, RepoBranch, RepoEntry } from './resolve.ts'

/** `/repos` 的一个仓库：节点字段原样保留，分支数组可能缺失。 */
export type NodeRepo = {repoId: string; gitUrl: string; name?: string; branches: RepoBranch[]}

/** `/branches` 的分页结果：候选已排名，元信息用于翻页。 */
export type BranchPage = {
  items: RankedBranch[]
  total: number
  page: number
  pageSize: number
  hasMore: boolean
}

function objectOf(data: unknown): Record<string, unknown> | undefined {
  return data && typeof data === 'object' ? data as Record<string, unknown> : undefined
}

/** 仓库自带的 branches 只是建议数据：名字不是合法 ref 的条目直接丢弃。 */
function readBranches(source: unknown): RepoBranch[] {
  if (!Array.isArray(source)) return []
  const branches: RepoBranch[] = []
  for (const raw of source) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as {name?: unknown; lastUpdated?: unknown}
    if (typeof item.name !== 'string' || !validBranch(item.name)) continue
    const lastUpdated = typeof item.lastUpdated === 'string' ? item.lastUpdated : undefined
    branches.push(lastUpdated ? {name: item.name, lastUpdated} : {name: item.name})
  }
  return branches
}

/** `repositories` 不是数组就是老节点/坏回包，交给调用方决定回退还是报错。 */
export function readRepoList(data: unknown): NodeRepo[] | undefined {
  const source = objectOf(data)?.repositories
  if (!Array.isArray(source)) return undefined
  const repos: NodeRepo[] = []
  for (const raw of source) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as {repoId?: unknown; gitUrl?: unknown; name?: unknown; branches?: unknown}
    if (typeof item.repoId !== 'string' || typeof item.gitUrl !== 'string') continue
    repos.push({
      repoId: item.repoId,
      gitUrl: item.gitUrl,
      ...(typeof item.name === 'string' && item.name ? {name: item.name} : {}),
      branches: readBranches(item.branches),
    })
  }
  return repos
}

/** 模糊查询的排名候选：顺序即服务端置信度，第一条分数最高。 */
export function readRepoCandidates(data: unknown): RankedRepo[] | undefined {
  const repos = readRepoList(data)
  if (!repos) return undefined
  return repos.map((repo, index) => ({
    repoId: repo.repoId,
    gitUrl: repo.gitUrl,
    displayName: repo.name ?? repoDisplayName(repo.gitUrl),
    branches: [],
    score: 1000 - index,
    matchedBy: '服务端匹配',
  }))
}

/** 全量仓库条目：带分支数组，供本地排序与兜底选择。 */
export function readRepoEntries(data: unknown): RepoEntry[] | undefined {
  const repos = readRepoList(data)
  return repos?.map(repo => ({repoId: repo.repoId, gitUrl: repo.gitUrl, branches: repo.branches}))
}

export function readBranchPage(data: unknown, keyword: string): BranchPage | undefined {
  const source = objectOf(data)?.branches
  if (!Array.isArray(source)) return undefined
  const meta = objectOf(data) ?? {}
  const wanted = keyword.trim() !== ''
  const items: RankedBranch[] = []
  source.forEach((raw, index) => {
    if (!raw || typeof raw !== 'object') return
    const item = raw as {name?: unknown; exact?: unknown; lastUpdated?: unknown}
    if (typeof item.name !== 'string' || !validBranch(item.name)) return
    items.push({
      name: item.name,
      score: item.exact === true ? 1000 : wanted ? 500 - index : 0,
      matchedBy: wanted ? '服务端匹配' : '建议',
      ...(typeof item.lastUpdated === 'string' && item.lastUpdated ? {lastUpdated: item.lastUpdated} : {}),
    })
  })
  const total = typeof meta.total === 'number' && meta.total >= 0 ? meta.total : items.length
  const page = typeof meta.page === 'number' && meta.page >= 1 ? meta.page : 1
  const pageSize = typeof meta.pageSize === 'number' && meta.pageSize >= 1
    ? meta.pageSize
    : Math.max(items.length, BRANCH_PAGE_DEFAULT)
  return {items, total, page, pageSize, hasMore: meta.hasMore === true}
}

/**
 * 工作集「项目与分支」字段：实时向检索节点取数，返回 项目 → 分支 两级树。
 *
 * 为什么分支带「已下载 / 未下载」：node-agent 的 `/branches` 用 mirrorUpdated
 * 只给本地镜像里存在的 ref 补 `lastUpdated`（commit 时间）。所以 `lastUpdated`
 * 存在 = 该分支已经在节点本地下载过；缺失 = 只有远端引用，检索前要先同步。
 *
 * 工作集只要求返回 `{value,label,children}`，value 全树唯一。这里刻意用
 * `项目名/分支短名` 这类可读值：选项快照 5 分钟过期后，提示词会退回原始 value，
 * 可读值仍然能直接当 repo/branch 用。
 */
import { shortBranch } from './branch-name.ts'
import { describe } from './diagnostics.ts'
import { readBranchPage, readRepoList, type NodeRepo } from './protocol.ts'
import { repoDisplayName } from './rank.ts'

/** 与工作集 WorksetFieldOption 同构；kit 0.3.2 的类型还没跟上树形字段。 */
export interface WorksetOption {
  readonly value: string
  readonly label: string
  readonly children?: readonly WorksetOption[]
  /** false 表示纯分组：自己不进值，只承载子项。缺省 true。 */
  readonly selectable?: boolean
  /** 只展示不可勾。缺省 false。 */
  readonly disabled?: boolean
}

export type WorksetNodeCall = (path: string, input: Record<string, unknown>, timeoutMs: number) => Promise<unknown>

/** 单次 `/repos`、`/branches` 的上限；工作集整体只给 10 秒。 */
const REPO_TIMEOUT_MS = 4_000
const BRANCH_TIMEOUT_MS = 4_000
/** 整棵树的自留预算，比工作集的 10 秒早一点收尾，避免请求被宿主直接打断。 */
const LOAD_BUDGET_MS = 8_000
const BRANCH_PAGE_SIZE = 100
/** 每个项目最多翻两页；再多的分支用一条禁用提示收尾，不把 10 秒全耗在翻页上。 */
const BRANCH_PAGE_LIMIT = 2
const PARALLEL_PROJECTS = 4

function remaining(deadline: number): number {
  return deadline - Date.now()
}

/** 并发有上限的 map：保持输入顺序，别把节点打爆。 */
async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  const run = async (): Promise<void> => {
    while (true) {
      const index = next
      next += 1
      if (index >= items.length) return
      out[index] = await worker(items[index], index)
    }
  }
  await Promise.all(Array.from({length: Math.min(limit, items.length)}, run))
  return out
}

/** 项目显示名：节点给的 name 优先，否则从 gitUrl 取最后一段；重名时补 repoId 前 8 位。 */
function labelsOf(repos: readonly NodeRepo[]): string[] {
  const names = repos.map(repo => repo.name || repoDisplayName(repo.gitUrl))
  const counts = new Map<string, number>()
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1)
  return names.map((name, index) => counts.get(name)! > 1
    ? `${name}（${repos[index].repoId.slice(0, 8)}）`
    : name)
}

async function readRepos(call: WorksetNodeCall, deadline: number): Promise<NodeRepo[]> {
  if (remaining(deadline) <= 1) throw new Error('读取项目列表超时，请刷新重试。')
  let data: unknown
  try {
    data = await call('/repos', {}, Math.min(REPO_TIMEOUT_MS, remaining(deadline)))
  } catch (error) {
    throw new Error(`读取代码检索节点失败：${describe(error, 'node').message}`)
  }
  const repos = readRepoList(data)
  if (!repos) throw new Error('代码检索节点返回的仓库列表不可解析，请检查节点地址或版本。')
  return repos
}

function branchNodes(repo: NodeRepo, label: string, branches: readonly {name: string; lastUpdated?: string}[]): WorksetOption[] {
  if (branches.length === 0) {
    return [{value: `empty:${repo.repoId}`, label: '（暂无分支）', disabled: true}]
  }
  return branches.map(branch => ({
    value: `${label}/${shortBranch(branch.name)}`,
    label: `${shortBranch(branch.name)} · ${branch.lastUpdated ? '已下载' : '未下载'}`,
  }))
}

async function projectNode(
  repo: NodeRepo,
  label: string,
  call: WorksetNodeCall,
  deadline: number,
): Promise<WorksetOption> {
  const group: WorksetOption = {
    value: `repo:${label}`,
    label,
    // 项目只是分组：勾项目无法决定用哪个分支，必须选到分支。
    selectable: false,
  }
  if (remaining(deadline) <= 1) {
    return {...group, children: [{value: `timeout:${repo.repoId}`, label: '（读取超时，请刷新重试）', disabled: true}]}
  }
  try {
    const branches: {name: string; lastUpdated?: string}[] = []
    let total = 0
    let hasMore = true
    for (let page = 1; page <= BRANCH_PAGE_LIMIT && hasMore; page += 1) {
      if (remaining(deadline) <= 1) break
      const data = await call('/branches', {
        repoId: repo.repoId,
        gitUrl: repo.gitUrl,
        page,
        pageSize: BRANCH_PAGE_SIZE,
      }, Math.min(BRANCH_TIMEOUT_MS, remaining(deadline)))
      const parsed = readBranchPage(data, '')
      if (!parsed) throw new Error('分支回包不可解析')
      total = parsed.total
      branches.push(...parsed.items.map(item => ({name: item.name, ...(item.lastUpdated ? {lastUpdated: item.lastUpdated} : {})})))
      hasMore = parsed.hasMore
    }
    const nodes = branchNodes(repo, label, branches)
    if (hasMore && branches.length < total) {
      nodes.push({
        value: `more:${repo.repoId}`,
        label: `还有 ${total - branches.length} 个分支未显示`,
        disabled: true,
      })
    }
    return {...group, children: nodes}
  } catch (error) {
    return {
      ...group,
      children: [{
        value: `error:${repo.repoId}`,
        label: `（分支读取失败：${describe(error, 'node').message}）`,
        disabled: true,
      }],
    }
  }
}

/** 一次完整取数：`/repos` + 每个仓库的 `/branches`。失败直接抛出可读原因。 */
export async function loadProjectTree(
  call: WorksetNodeCall,
  budgetMs = LOAD_BUDGET_MS,
): Promise<readonly WorksetOption[]> {
  const deadline = Date.now() + budgetMs
  const repos = await readRepos(call, deadline)
  if (repos.length === 0) return []
  const labels = labelsOf(repos)
  return mapLimit(repos, PARALLEL_PROJECTS, (repo, index) => projectNode(repo, labels[index], call, deadline))
}

/** 同一时刻只跑一次全量取数；页面并发打开字段时不重复打节点。 */
export class ProjectTree {
  readonly #call: WorksetNodeCall
  #inflight: Promise<readonly WorksetOption[]> | undefined

  constructor(call: WorksetNodeCall) {
    this.#call = call
  }

  load(): Promise<readonly WorksetOption[]> {
    const running = this.#inflight
    if (running) return running
    const promise = loadProjectTree(this.#call)
    this.#inflight = promise
    // 失败也要清掉在途标记，下一次刷新重新取；失败本身由调用方看到。
    const clear = (): void => {
      if (this.#inflight === promise) this.#inflight = undefined
    }
    promise.then(clear, clear)
    return promise
  }
}
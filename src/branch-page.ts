/**
 * 分支窗口：建议列表一次取满、本地排序切页；本地窗口不够时翻页回到服务端。
 */
import { sortBranchSuggestions, suggestBranches, type RankedRepo, type RepoBranch } from './resolve.ts'
import { setBranchStage } from './branch-card.ts'
import {
  BRANCH_PAGE_DEFAULT, BRANCH_PAGE_MAX, invalidResolve, pageSizeOf, toRankedBranch, toRepoBranch,
  type BranchPageInfo,
} from './server-api.ts'
import type { Resolution } from './resolve.ts'
import type { Stages } from './stage.ts'

/** 本地窗口覆盖全量时直接切片，避免翻页又回到服务端顺序。 */
export function localPage(pool: RepoBranch[], total: number, page: number, pageSize: number): BranchPageInfo {
  const start = (page - 1) * pageSize
  const known = Math.max(total, pool.length)
  return {
    pool,
    display: pool.slice(start, start + pageSize),
    total: known,
    page,
    pageSize,
    hasMore: page * pageSize < known,
  }
}

/** 建议分支一次取到上限窗口，本地排序后再切第一页，避免 master 落在第二页就永远看不到。 */
export async function suggestPage(
  stages: Stages,
  repo: {repoId: string; gitUrl: string},
  signal?: AbortSignal,
): Promise<BranchPageInfo> {
  // catalog.branches 已把可恢复错误折成 undefined；缺数据时回落到仓库全量里的分支。
  const remote = await stages.catalog.branches(repo, '', 1, BRANCH_PAGE_MAX, signal)
  if (remote) {
    const pool = sortBranchSuggestions(remote.items).map(toRepoBranch)
    return localPage(pool, remote.total, 1, BRANCH_PAGE_DEFAULT)
  }
  const found = await stages.catalog.find(repo, signal)
  const pool = sortBranchSuggestions(found?.branches ?? []).map(toRepoBranch)
  return localPage(pool, pool.length, 1, BRANCH_PAGE_DEFAULT)
}

/** 本地窗口小于分支总数时，翻页回到服务端，顺序以服务端为准。 */
export async function serverPage(
  stages: Stages,
  repo: {repoId: string; gitUrl: string},
  page: number,
  pageSize: number,
  signal?: AbortSignal,
): Promise<BranchPageInfo> {
  const remote = await stages.catalog.branches(repo, '', page, pageSize, signal)
  if (remote) {
    return {
      pool: [],
      display: remote.items.map(toRepoBranch),
      total: remote.total,
      page: remote.page,
      pageSize: remote.pageSize,
      hasMore: remote.hasMore,
    }
  }
  const found = await stages.catalog.find(repo, signal)
  const branches = found?.branches ?? []
  return localPage(branches, branches.length, page, pageSize)
}

/** need_branch 阶段翻页：只替换候选列表，不改变已选仓库。 */
export async function pageBranches(
  stages: Stages,
  id: string,
  resolution: Resolution,
  page: number,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  if (resolution.stage !== 'branch' || !resolution.repo) invalidResolve()
  const repo = resolution.repo
  const size = pageSizeOf(args.pageSize)
  const total = resolution.branchTotal ?? repo.branches.length
  const info = repo.branches.length >= total
    ? localPage(repo.branches, total, page, size)
    : await serverPage(stages, repo, page, size, signal)
  const candidates = info.display.map(toRankedBranch)
  const result = setBranchStage(stages, {
    id, intent: resolution.intent, repo, candidates, hint: resolution.branchHint, total: info.total, page: info,
    question: `第 ${info.page} 页分支（共 ${info.total} 个），请选择或输入分支名：`,
  })
  // 总数来自本地池时只是下限，告诉模型不能据此判断「已到最后一页」。
  if (resolution.branchTotal === undefined) result.totalKnown = false
  return result
}

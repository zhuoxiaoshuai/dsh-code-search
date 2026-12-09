/**
 * 候选对象与卡片选项：分支/仓库的形态转换和 option 生成。
 *
 * 这里只做纯映射；卡片文案在 `phrases.ts`，参数校验在 `args.ts`。
 */
import type { LocalGit, LocalGitSource } from './local-git.ts'
import { repoDisplayName, shortBranch } from './resolve.ts'
import type { RankedBranch, RankedRepo, RepoBranch, RepoEntry } from './resolve.ts'
import type { AskOption } from './args.ts'

/** 现成结果和惰性来源走同一个入口：只有真正要用本地分支时才执行探测。 */
export async function localCheckoutOf(source: LocalGitSource | undefined, signal?: AbortSignal): Promise<LocalGit | undefined> {
  if (!source) return undefined
  return typeof source === 'function' ? source(signal) : source
}

export function toRepoBranch(item: {name: string; lastUpdated?: string}): RepoBranch {
  return item.lastUpdated ? {name: item.name, lastUpdated: item.lastUpdated} : {name: item.name}
}

export function toRankedBranch(item: RepoBranch): RankedBranch {
  return {name: item.name, score: 0, matchedBy: '建议', ...(item.lastUpdated ? {lastUpdated: item.lastUpdated} : {})}
}

export function repoOptions(candidates: RankedRepo[]): AskOption[] {
  return candidates.map(repo => ({
    value: `repo:${repo.repoId}`,
    label: repo.alias ?? repo.displayName,
    aliases: [repo.repoId, repo.displayName, ...(repo.alias ? [repo.alias] : [])],
  }))
}

export function branchOptions(candidates: RankedBranch[]): AskOption[] {
  return candidates.map(item => ({
    value: `branch:${item.name}`,
    label: shortBranch(item.name),
    aliases: [item.name, shortBranch(item.name)],
  }))
}

export function repoEntryToRanked(repo: RepoEntry): RankedRepo {
  return {
    repoId: repo.repoId,
    gitUrl: repo.gitUrl,
    displayName: repoDisplayName(repo.gitUrl),
    branches: repo.branches,
    score: 0,
    matchedBy: '全部仓库',
  }
}

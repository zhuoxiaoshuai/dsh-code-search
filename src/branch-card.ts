/**
 * 确认卡的最后一档：单分支确认、别名分支卡片、以及「可以开工」的回包。
 * 这里决定 ticket 什么时候发放，属于对外证据契约的一部分。
 */
import { normalizeAliasBranch, validBranch } from './alias.ts'
import { shortBranch, type RankedBranch, type RankedRepo } from './resolve.ts'
import { branchAsk, expiredResolution, INTENT_LABEL_LIMIT, invalidResolve } from './server-api.ts'
import type { Stages } from './stage.ts'

/** 单分支确认卡：已有 resolution 时原地更新，保留暂存的搜索词。 */
export function singleBranchCard(
  stages: Stages,
  id: string | undefined,
  intent: string,
  repo: RankedRepo,
  branch: string,
  matchedBy: string,
): Record<string, unknown> {
  const candidate: RankedBranch = {name: branch, score: 1000, matchedBy}
  const input = {
    stage: 'branch' as const,
    intent,
    repoCandidates: [repo],
    branchCandidates: [candidate],
    repo,
    branchTotal: 1,
  }
  let resolutionId: string
  if (id) {
    if (!stages.resolutions.update(id, input)) expiredResolution()
    resolutionId = id
  } else {
    resolutionId = stages.resolutions.create(input).id
  }
  const alias = matchedBy === '别名分支' && repo.alias ? `（别名：${repo.alias}）` : ''
  const question = `确认使用仓库 ${repo.displayName}${alias}、分支 ${shortBranch(branch)}？`
  return branchAsk(resolutionId, repo, [candidate], question, {total: 1, page: 1, pageSize: 1, hasMore: false})
}

export function aliasBranchCard(
  stages: Stages,
  id: string | undefined,
  intent: string,
  repo: RankedRepo,
  branch: string,
): Record<string, unknown> {
  return singleBranchCard(stages, id, intent, repo, branch, '别名分支')
}

export function ready(
  stages: Stages,
  intent: string,
  repo: RankedRepo,
  branch: string,
  aliasName?: string,
): Record<string, unknown> {
  const ref = normalizeAliasBranch(branch)
  if (!validBranch(ref)) invalidResolve()
  const short = shortBranch(ref)
  const ticket = stages.tickets.issue({repoId: repo.repoId, gitUrl: repo.gitUrl, branch: ref})
  const alias = aliasName ? `（别名：${aliasName}）` : ''
  const label = intent.length > INTENT_LABEL_LIMIT ? `${intent.slice(0, INTENT_LABEL_LIMIT)}…` : intent
  const subject = intent.trim() ? `，开始处理「${label}」` : ''
  return {
    status: 'ready',
    ticket,
    repo: {name: repo.displayName, gitUrl: repo.gitUrl, repoId: repo.repoId},
    branch: short,
    announce: `已定位到仓库 ${repo.displayName}${alias}，分支 ${short}${subject}。`,
    next: '先向用户播报 announce；要检索时在 code 里传 query。',
  }
}

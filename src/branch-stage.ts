/**
 * 分支阶段：别名确认、原话分支、手输分支、选项确认与不再确认的收尾。
 */
import { validBranch, type CodeAlias } from './alias.ts'
import {
  aliasRepo, MAX_MATCHES, normalizeBranchInput, rankBranches, shortBranch, sortBranchSuggestions, suggestBranches,
  type RankedBranch, type RankedRepo, type Resolution,
} from './resolve.ts'
import { aliasBranchCard, ready, singleBranchCard } from './branch-card.ts'
import { suggestPage } from './branch-page.ts'
import {
  argError, branchAsk, branchOptions, branchTokens, expiredResolution, invalidResolve, repoOptions, selectionIndex,
  toRankedBranch, type BranchPageInfo,
} from './server-api.ts'
import type { Stages } from './stage.ts'

/** 别名唯一命中：先出确认卡，别名记录的分支也要用户点过才开工。 */
export async function aliasHit(
  stages: Stages,
  intent: string,
  alias: CodeAlias,
  branchHint: string | undefined,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const repo = aliasRepo(alias)
  if (alias.branch) {
    return aliasBranchCard(stages, undefined, intent, repo, alias.branch)
  }
  const info = await suggestPage(stages, repo, signal)
  repo.branches = info.pool
  const candidates = info.display.map(toRankedBranch)
  const created = stages.resolutions.create({
    stage: 'branch', intent, repoCandidates: [repo], branchCandidates: candidates, repo, branchHint,
    branchTotal: info.total,
  })
  if (branchHint) return branchByName(stages, created.id, intent, repo, branchHint, true, signal)
  return branchAsk(created.id, repo, candidates, undefined, info)
}

/** 原话里带分支线索：逐词查远程，命中就出卡片；没有线索就退回建议分支。 */
export async function branchFromText(
  stages: Stages,
  raw: string,
  repo: RankedRepo,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  for (const token of branchTokens(raw, repo).slice(0, 3)) {
    const page = await stages.catalog.branches(repo, token, 1, 10, signal)
    if (!page || !page.items.length) continue
    const candidates = page.items.slice(0, 3)
    const question = candidates.length === 1
      ? `确认使用仓库 ${repo.displayName}、分支 ${shortBranch(candidates[0].name)}？`
      : `原话里的「${token}」在仓库 ${repo.displayName} 匹配到 ${page.items.length} 个分支，请确认：`
    const created = stages.resolutions.create({
      stage: 'branch', intent: '', repoCandidates: [repo], branchCandidates: candidates, repo, branchHint: token, branchTotal: page.total,
    })
    return branchAsk(created.id, repo, candidates, question, {
      total: page.total, page: 1, pageSize: 3, hasMore: page.total > 3,
    })
  }
  const info = await suggestPage(stages, repo, signal)
  const candidates = info.display.slice(0, 3).map(toRankedBranch)
  const created = stages.resolutions.create({
    stage: 'branch', intent: '', repoCandidates: [repo], branchCandidates: candidates, repo, branchTotal: info.total,
  })
  return branchAsk(created.id, repo, candidates, `已定位到仓库 ${repo.displayName}，请选择或输入分支名：`, {
    ...info, pageSize: 3, hasMore: info.total > 3,
  })
}

export async function pickRepo(
  stages: Stages,
  id: string,
  resolution: Resolution,
  option: string | undefined,
  branchName: string | undefined,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const index = selectionIndex(option, repoOptions(resolution.repoCandidates))
  if (!index) argError('optionValue', '传 ask.options[].value（如 repo:...）', option)
  const repo = resolution.repoCandidates[index - 1]
  if (!repo) argError('optionValue', '选项超出当前候选范围，请使用最新一次返回的 ask.options[].value', option)
  // 别名里记录的分支同样是推断，先让用户确认；无需再查远程分支。
  if (repo.aliasBranch) {
    return aliasBranchCard(stages, id, resolution.intent, repo, repo.aliasBranch)
  }
  const hint = branchName || resolution.branchHint
  // 只有用户在卡片里手输的分支算已确认；AI 传入或推断出来的都要先出确认卡。
  if (hint) return branchByName(stages, id, resolution.intent, repo, hint, !branchName, signal)
  let info: BranchPageInfo | undefined
  if (!repo.branches.length) {
    info = await suggestPage(stages, repo, signal)
    repo.branches = info.pool
  }
  const candidates = info ? info.display.map(toRankedBranch) : suggestBranches(repo.branches)
  const updated = stages.resolutions.update(id, {
    stage: 'branch',
    intent: resolution.intent,
    repoCandidates: resolution.repoCandidates,
    branchCandidates: candidates,
    repo,
    branchTotal: info?.total,
  })
  if (!updated) expiredResolution()
  return branchAsk(id, repo, candidates, undefined, info)
}

export async function pickBranch(
  stages: Stages,
  id: string,
  resolution: Resolution,
  option: string | undefined,
  branchName: string | undefined,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const repo = resolution.repo
  if (!repo) invalidResolve()
  const index = selectionIndex(option, branchOptions(resolution.branchCandidates))
  if (index) {
    const branch = resolution.branchCandidates[index - 1]
    if (!branch) argError('optionValue', '选项超出当前候选范围，请使用最新一次返回的 ask.options[].value', option)
    return ready(stages, resolution.intent, repo, branch.name, repo.alias)
  }
  if (branchName) return branchByName(stages, id, resolution.intent, repo, branchName, false, signal)
  return argError('optionValue', '传 ask.options[].value（如 branch:refs/heads/master）；手输分支名传 branch', option)
}

/** 用户在卡片里手输的分支可以直接开工；AI 传入或推断的分支即使唯一也要先确认。 */
export async function branchByName(
  stages: Stages,
  id: string,
  intent: string,
  repo: RankedRepo,
  raw: string,
  confirmRequired = true,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const ref = normalizeBranchInput(raw)
  if (!ref) argError('branch', '非空分支名，例如 master 或 refs/heads/master', raw)
  const keyword = shortBranch(ref)
  const remote = await stages.catalog.branches(repo, keyword, undefined, undefined, signal)
  const ranked = remote && remote.items.length ? remote.items : rankBranches(ref, repo.branches)
  if (!ranked.length && !repo.branches.length) {
    // 仓库没有任何可读分支时，按用户输入校验后开工，交由节点最终判断。
    if (!validBranch(ref)) argError('branch', '有效的 git 分支名，例如 refs/heads/master', raw)
    if (!confirmRequired) return ready(stages, intent, repo, ref, repo.alias)
    return singleBranchCard(stages, id, intent, repo, ref, '指定分支')
  }
  return applyRankedBranches(stages, id, intent, repo, keyword, ranked, confirmRequired, signal)
}

export async function applyRankedBranches(
  stages: Stages,
  id: string,
  intent: string,
  repo: RankedRepo,
  raw: string,
  ranked: RankedBranch[],
  confirmRequired = false,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  if (!confirmRequired) {
    const exact = ranked.find(item => item.score >= 1000)
    if (exact) return ready(stages, intent, repo, exact.name, repo.alias)
    // 明确指定的分支只有唯一命中时无需再打断用户。
    if (ranked.length === 1) return ready(stages, intent, repo, ranked[0].name, repo.alias)
  }
  let candidates = ranked
  let question = ranked.length === 1
    ? `确认使用仓库 ${repo.displayName}、分支 ${shortBranch(ranked[0].name)}？`
    : `仓库 ${repo.displayName} 的分支「${raw}」匹配到 ${ranked.length} 个，请确认：`
  if (!candidates.length) {
    const remote = await stages.catalog.branches(repo, '', undefined, undefined, signal)
    candidates = remote?.items.length
      ? sortBranchSuggestions(remote.items).slice(0, MAX_MATCHES)
      : suggestBranches(repo.branches)
    question = `没有找到分支「${raw}」，请选择或输入正确分支名：`
  }
  stages.resolutions.update(id, {
    stage: 'branch', intent, repoCandidates: [repo], branchCandidates: candidates, repo, branchHint: raw,
  })
  return branchAsk(id, repo, candidates, question)
}

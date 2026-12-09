/**
 * 仓库阶段：别名命中、本地仓库、远程模糊查询、全量兜底与原话入口。
 */
import { aliasRepo, rankAliases, rankBranches, rankRepos, repoDisplayName, shortBranch, suggestBranches } from './resolve.ts'
import type { RankedRepo, RepoBranch, Resolution } from './resolve.ts'
import { sameRepo, type LocalGit, type LocalGitSource } from './local-git.ts'
import { aliasHit, branchByName, branchFromText } from './branch-stage.ts'
import { aliasBranchCard, setBranchStage } from './branch-card.ts'
import { suggestPage } from './branch-page.ts'
import {
  argError, BRANCH_PAGE_DEFAULT, branchTokens, invalidResolve, localCheckoutOf, notFound, repoAsk, repoEntryToRanked,
  repoOptions, repoPageSizeOf, selectionIndex, stripCodeNoise, toRankedBranch,
} from './server-api.ts'
import type { BranchPageInfo } from './server-api.ts'
import type { Stages } from './stage.ts'

export async function start(
  stages: Stages,
  intent: string,
  branchHint?: string,
  localGit?: LocalGitSource,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const hits = rankAliases(intent, stages.listAliases())
  if (hits.length === 1) return aliasHit(stages, intent, hits[0], branchHint, signal)
  if (hits.length > 1) {
    const candidates = hits.map(hit => aliasRepo(hit))
    const created = stages.resolutions.create({stage: 'repo', intent, repoCandidates: candidates, branchCandidates: [], branchHint})
    return repoAsk(created.id, candidates, `别名匹配到 ${candidates.length} 个目标，请确认仓库：`)
  }
  // 本地仓库名匹配时先用本地分支定位，省掉一次远程分支查询；失败继续走远程。
  // 惰性来源必须等别名都落空后再取：别名命中时探测本地 git 纯属白付三条进程。
  const local = await localCheckoutOf(localGit, signal)
  if (local) {
    const hit = await localHit(stages, intent, branchHint, local, signal)
    if (hit) return hit
  }
  // 整句带空格时不发模糊查询，直接全量拉取再本地排序，避免服务端把整句当关键字解析。
  const remote = /\s/.test(intent) ? undefined : await stages.catalog.repos(intent, signal)
  // 模糊查询没有命中时再全查；仍然没有名称匹配时把全部仓库作为候选，避免让模型自己判断模式。
  let candidates = remote ?? []
  let question = `找到 ${candidates.length} 个可能相关的仓库，请选择：`
  if (!candidates.length) {
    const all = await stages.catalog.list(signal)
    candidates = rankRepos(intent, all)
    if (!candidates.length) {
      if (!all.length) return notFound(intent)
      candidates = all.map(repoEntryToRanked)
      question = `没有名称匹配的仓库，共 ${all.length} 个已配置仓库，请选择或直接输入更准确的名字：`
    } else {
      question = `找到 ${candidates.length} 个可能相关的仓库，请选择：`
    }
  }
  const created = stages.resolutions.create({stage: 'repo', intent, repoCandidates: candidates, branchCandidates: [], branchHint})
  return repoAsk(created.id, candidates, question)
}

/** 调用方没给仓库名时，直接列出已配置仓库，交给用户确认。 */
export async function browse(stages: Stages, branchHint?: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const all = await stages.catalog.list(signal)
  if (!all.length) return notFound('')
  const candidates = all.map(repoEntryToRanked)
  const created = stages.resolutions.create({stage: 'repo', intent: '', repoCandidates: candidates, branchCandidates: [], branchHint})
  return repoAsk(created.id, candidates, `未指定仓库，共 ${all.length} 个已配置仓库，请选择或直接输入仓库名：`)
}

/** 原话入口：AI 只需传提炼后的仓库和分支词，插件仍然先剔除类名/包名噪音。 */
export async function resolveText(stages: Stages, raw: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const text = stripCodeNoise(raw)
  const all = await stages.catalog.list(signal)
  if (!all.length) return notFound('')
  const ranked = rankRepos(text, all, 5)
  if (!ranked.length) {
    const candidates = all.map(repoEntryToRanked)
    const created = stages.resolutions.create({stage: 'repo', intent: '', repoCandidates: candidates, branchCandidates: []})
    return repoAsk(created.id, candidates, `原话里没有识别出仓库，以下是全部 ${all.length} 个已配置仓库，请选择或输入更准确的名字：`)
  }
  const top = ranked[0]
  const second = ranked[1]
  if (top.score < 700 || (second && top.score - second.score < 150)) {
    const candidates = ranked.slice(0, 3)
    const branchHint = branchTokens(raw, top)[0]
    const created = stages.resolutions.create({
      stage: 'repo', intent: '', repoCandidates: candidates, branchCandidates: [], branchHint,
    })
    return repoAsk(created.id, candidates, `原话可能对应 ${ranked.length} 个仓库，请确认最匹配的一个：`)
  }
  return branchFromText(stages, text, top, signal)
}

/** 本地仓库名匹配时先用本地分支定位；匹配不到或没有本地分支就返回 undefined，继续走远程。 */
async function localHit(
  stages: Stages,
  intent: string,
  branchHint: string | undefined,
  local: LocalGit,
  signal?: AbortSignal,
): Promise<Record<string, unknown> | undefined> {
  const localEntry = {repoId: 'local', gitUrl: local.gitUrl, branches: []}
  if (!rankRepos(intent, [localEntry]).length) return undefined
  const remote = await stages.catalog.repos(repoDisplayName(local.gitUrl), signal)
  const entry = remote?.find(repo => sameRepo(repo.gitUrl, local.gitUrl))
  if (!entry) return undefined
  const pool: RepoBranch[] = local.branches.map(branch => ({name: `refs/heads/${branch}`}))
  const repo: RankedRepo = {
    ...entry,
    displayName: repoDisplayName(entry.gitUrl),
    branches: pool,
    score: 1000,
    matchedBy: '本地仓库',
  }
  if (branchHint) {
    const matched = rankBranches(branchHint, pool)
    if (matched.length) {
      const question = matched.length === 1
        ? `确认使用本地仓库 ${repo.displayName}、分支 ${shortBranch(matched[0].name)}？`
        : `本地仓库 ${repo.displayName} 匹配到 ${matched.length} 个分支，请确认：`
      return localBranchCard(stages, intent, repo, matched, question, branchHint)
    }
    return undefined
  }
  const suggested = suggestBranches(pool)
  if (!suggested.length) return undefined
  return localBranchCard(stages, intent, repo, suggested, '已匹配本地仓库，请选择或输入分支名：', branchHint)
}

function localBranchCard(
  stages: Stages,
  intent: string,
  repo: RankedRepo,
  ranked: ReturnType<typeof suggestBranches>,
  question: string,
  branchHint?: string,
): Record<string, unknown> {
  const display = ranked.slice(0, BRANCH_PAGE_DEFAULT)
  const total = repo.branches.length
  return setBranchStage(stages, {
    intent, repo, candidates: display, hint: branchHint, total, question,
    page: {total, page: 1, pageSize: BRANCH_PAGE_DEFAULT, hasMore: total > display.length},
  })
}

/** need_repo 阶段翻页：名称完全匹配不上时，把全部仓库分页给用户，先定位仓库。 */
export function pageRepos(
  stages: Stages,
  id: string,
  resolution: Resolution,
  page: number,
  args: Record<string, unknown>,
): Record<string, unknown> {
  if (resolution.stage !== 'repo') invalidResolve()
  const total = resolution.repoCandidates.length
  const size = repoPageSizeOf(args.pageSize)
  const current = Math.min(page, Math.max(1, Math.ceil(total / size)))
  return repoAsk(
    id,
    resolution.repoCandidates,
    `第 ${current} 页仓库（共 ${total} 个），请选择或输入仓库名：`,
    current,
    size,
  )
}

/** 仓库确认后进入分支阶段：别名分支、手输/推断分支、建议窗口都从这里分流。 */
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
  // 只有用户在卡片里手输的分支算已确认；模型传回或推断出来的（包括与仓库一起传的
  // branch 参数）都要先出确认卡——工具无法分辨来源，就一律不跳过用户确认。
  if (hint) return branchByName(stages, id, resolution.intent, repo, hint, true, signal)
  let info: BranchPageInfo | undefined
  if (!repo.branches.length) {
    info = await suggestPage(stages, repo, signal)
    repo.branches = info.pool
  }
  const candidates = info ? info.display.map(toRankedBranch) : suggestBranches(repo.branches)
  return setBranchStage(stages, {
    id, intent: resolution.intent, repo, candidates, total: info?.total, page: info,
  })
}

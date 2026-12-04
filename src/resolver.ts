import { normalizeAliasBranch, validBranch, type CodeAlias } from './alias.ts'
import type { CatalogCache } from './catalog-cache.ts'
import { DiagnosticError, throwIfAborted } from './diagnostics.ts'
import { sameRepo, type LocalGit, type LocalGitSource } from './local-git.ts'
import {
  aliasRepo, branchUpdatedAt, MAX_MATCHES, normalizeBranchInput, rankAliases, rankBranches, rankRepos, repoDisplayName,
  shortBranch, sortBranchSuggestions, suggestBranches,
  ResolutionStore,
  type RankedBranch, type RankedRepo, type RepoBranch, type RepoEntry, type Resolution,
} from './resolve.ts'
import { TicketStore } from './tickets.ts'
import {
  BRANCH_PAGE_DEFAULT, BRANCH_PAGE_MAX, INTENT_LABEL_LIMIT, MAX_INTENT_LENGTH, REPO_PAGE_MAX, REPO_PAGE_DEFAULT,
  argError, branchAsk, branchOptions, branchTokens, defaultAliases, expiredResolution, invalidResolve, localCheckoutOf,
  notFound, pageNumber, pageSizeOf, readServerBranchPage, readServerRepos, recoverable, repoAsk, repoEntryToRanked,
  repoOptions, repoPageSizeOf, selectionIndex, stripCodeNoise, text, toRankedBranch, toRepoBranch,
  type BranchPage, type BranchPageInfo, type BranchPageMeta,
} from './server-api.ts'

/** 卡片编号格式：只接受插件自己发出的 `r_` 加 12 位十六进制。 */
const RESOLUTION_ID_PATTERN = /^r_[0-9a-f]{12}$/

export type NodeCall = (path: string, input: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>


/**
 * 仓库与分支的确认状态机。
 * 没有走完确认就拿不到检索目标，ticket 只在插件内部流转。
 */
export class Resolver {
  readonly tickets = new TicketStore()
  private resolutions = new ResolutionStore()
  private callNode: NodeCall
  private listAliases: () => CodeAlias[]
  /** 生产装配才开：单测依赖精确的节点调用顺序，默认不缓存。 */
  private cache?: CatalogCache

  constructor(callNode: NodeCall, listAliases: () => CodeAlias[] = defaultAliases, cache?: CatalogCache) {
    this.callNode = callNode
    this.listAliases = listAliases
    this.cache = cache
  }

  async resolve(
    args: Record<string, unknown>,
    localGit?: LocalGitSource,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    throwIfAborted(signal)
    if (args.resolutionId !== undefined && typeof args.resolutionId !== 'string') {
      argError('resolutionId', '原样回传 code 返回的字符串编号', args.resolutionId)
    }
    if (args.intent !== undefined && typeof args.intent !== 'string') {
      argError('repo', '字符串形式的仓库名或用户口语', args.intent)
    }
    const id = text(args.resolutionId)?.trim()
    if (id) {
      if (!RESOLUTION_ID_PATTERN.test(id)) {
        argError('resolutionId', '原样回传 code 返回的 resolutionId（r_ 加 12 位十六进制）', id)
      }
      return this.continue(id, args, signal)
    }
    const intent = text(args.intent)?.trim()
    if (!intent) argError('repo', '仓库名或口语，例如 nl_onilon；继续定位请传 resolutionId', args.intent)
    if (intent.length > MAX_INTENT_LENGTH) argError('repo', `不超过 ${MAX_INTENT_LENGTH} 个字符`, intent)
    return this.start(intent, text(args.branchName)?.trim() || undefined, localGit, signal)
  }

  private async start(
    intent: string,
    branchHint?: string,
    localGit?: LocalGitSource,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const hits = rankAliases(intent, this.listAliases())
    if (hits.length === 1) return this.aliasHit(intent, hits[0], branchHint, signal)
    if (hits.length > 1) {
      const candidates = hits.map(hit => aliasRepo(hit))
      const created = this.resolutions.create({stage: 'repo', intent, repoCandidates: candidates, branchCandidates: [], branchHint})
      return repoAsk(created.id, candidates, `别名匹配到 ${candidates.length} 个目标，请确认仓库：`)
    }
    // 本地仓库名匹配时先用本地分支定位，省掉一次远程分支查询；失败继续走远程。
    // 惰性来源必须等别名都落空后再取：别名命中时探测本地 git 纯属白付三条进程。
    const local = await localCheckoutOf(localGit, signal)
    if (local) {
      const hit = await this.localHit(intent, branchHint, local, signal)
      if (hit) return hit
    }
    // 整句带空格时不发模糊查询，直接全量拉取再本地排序，避免服务端把整句当关键字解析。
    const remote = /\s/.test(intent) ? undefined : await this.serverRepos(intent, signal)
    // 模糊查询没有命中时再全查；仍然没有名称匹配时把全部仓库作为候选，避免让模型自己判断模式。
    let candidates = remote ?? []
    let question = `找到 ${candidates.length} 个可能相关的仓库，请选择：`
    if (!candidates.length) {
      const all = await this.listRepos(signal)
      candidates = rankRepos(intent, all)
      if (!candidates.length) {
        if (!all.length) return notFound(intent)
        candidates = all.map(repoEntryToRanked)
        question = `没有名称匹配的仓库，共 ${all.length} 个已配置仓库，请选择或直接输入更准确的名字：`
      } else {
        question = `找到 ${candidates.length} 个可能相关的仓库，请选择：`
      }
    }
    const created = this.resolutions.create({stage: 'repo', intent, repoCandidates: candidates, branchCandidates: [], branchHint})
    return repoAsk(created.id, candidates, question)
  }

  /** 调用方没给仓库名时，直接列出已配置仓库，交给用户确认。 */
  async browse(branchHint?: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const all = await this.listRepos(signal)
    if (!all.length) return notFound('')
    const candidates = all.map(repoEntryToRanked)
    const created = this.resolutions.create({stage: 'repo', intent: '', repoCandidates: candidates, branchCandidates: [], branchHint})
    return repoAsk(created.id, candidates, `未指定仓库，共 ${all.length} 个已配置仓库，请选择或直接输入仓库名：`)
  }

  /** 原话入口：AI 只需传提炼后的仓库和分支词，插件仍然先剔除类名/包名噪音。 */
  async resolveText(raw: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const text = stripCodeNoise(raw)
    const all = await this.listRepos(signal)
    if (!all.length) return notFound('')
    const ranked = rankRepos(text, all, 5)
    if (!ranked.length) {
      const candidates = all.map(repoEntryToRanked)
      const created = this.resolutions.create({stage: 'repo', intent: '', repoCandidates: candidates, branchCandidates: []})
      return repoAsk(created.id, candidates, `原话里没有识别出仓库，以下是全部 ${all.length} 个已配置仓库，请选择或输入更准确的名字：`)
    }
    const top = ranked[0]
    const second = ranked[1]
    if (top.score < 700 || (second && top.score - second.score < 150)) {
      const candidates = ranked.slice(0, 3)
      const branchHint = branchTokens(text, top)[0]
      const created = this.resolutions.create({
        stage: 'repo', intent: '', repoCandidates: candidates, branchCandidates: [], branchHint,
      })
      return repoAsk(created.id, candidates, `原话可能对应 ${ranked.length} 个仓库，请确认最匹配的一个：`)
    }
    return this.branchFromText(text, top, signal)
  }

  private async branchFromText(raw: string, repo: RankedRepo, signal?: AbortSignal): Promise<Record<string, unknown>> {
    for (const token of branchTokens(raw, repo).slice(0, 3)) {
      const page = await this.serverBranches(repo, token, 1, 10, signal)
      if (!page || !page.items.length) continue
      const candidates = page.items.slice(0, 3)
      const question = candidates.length === 1
        ? `确认使用仓库 ${repo.displayName}、分支 ${shortBranch(candidates[0].name)}？`
        : `原话里的「${token}」在仓库 ${repo.displayName} 匹配到 ${page.items.length} 个分支，请确认：`
      const created = this.resolutions.create({
        stage: 'branch', intent: '', repoCandidates: [repo], branchCandidates: candidates, repo, branchHint: token, branchTotal: page.total,
      })
      return branchAsk(created.id, repo, candidates, question, {
        total: page.total, page: 1, pageSize: 3, hasMore: page.total > 3,
      })
    }
    const info = await this.suggestPage(repo, signal)
    const candidates = info.display.slice(0, 3).map(toRankedBranch)
    const created = this.resolutions.create({
      stage: 'branch', intent: '', repoCandidates: [repo], branchCandidates: candidates, repo, branchTotal: info.total,
    })
    return branchAsk(created.id, repo, candidates, `已定位到仓库 ${repo.displayName}，请选择或输入分支名：`, {
      ...info, pageSize: 3, hasMore: info.total > 3,
    })
  }

  /** 本地仓库名匹配时先用本地分支定位；匹配不到或没有本地分支就返回 undefined，继续走远程。 */
  private async localHit(intent: string, branchHint: string | undefined, local: LocalGit, signal?: AbortSignal): Promise<Record<string, unknown> | undefined> {
    const localEntry = {repoId: 'local', gitUrl: local.gitUrl, branches: []}
    if (!rankRepos(intent, [localEntry]).length) return undefined
    const remote = await this.serverRepos(repoDisplayName(local.gitUrl), signal)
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
        return this.localBranchCard(intent, repo, matched, question, branchHint)
      }
      return undefined
    }
    const suggested = suggestBranches(pool)
    if (!suggested.length) return undefined
    return this.localBranchCard(intent, repo, suggested, '已匹配本地仓库，请选择或输入分支名：', branchHint)
  }

  private localBranchCard(intent: string, repo: RankedRepo, ranked: RankedBranch[], question: string, branchHint?: string): Record<string, unknown> {
    const display = ranked.slice(0, BRANCH_PAGE_DEFAULT)
    const total = repo.branches.length
    const created = this.resolutions.create({
      stage: 'branch', intent, repoCandidates: [repo], branchCandidates: display, repo, branchHint, branchTotal: total,
    })
    return branchAsk(created.id, repo, display, question, {
      total, page: 1, pageSize: BRANCH_PAGE_DEFAULT, hasMore: total > display.length,
    })
  }

  /** 别名唯一命中：先出确认卡，别名记录的分支也要用户点过才开工。 */
  private async aliasHit(
    intent: string,
    alias: CodeAlias,
    branchHint: string | undefined,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const repo = aliasRepo(alias)
    if (alias.branch) {
      return this.aliasBranchCard(undefined, intent, repo, alias.branch)
    }
    const info = await this.suggestPage(repo, signal)
    repo.branches = info.pool
    const candidates = info.display.map(toRankedBranch)
    const created = this.resolutions.create({
      stage: 'branch', intent, repoCandidates: [repo], branchCandidates: candidates, repo, branchHint,
      branchTotal: info.total,
    })
    if (branchHint) return this.branchByName(created.id, intent, repo, branchHint, true, signal)
    return branchAsk(created.id, repo, candidates, undefined, info)
  }

  /** 单分支确认卡：已有 resolution 时原地更新，保留暂存的搜索词。 */
  private singleBranchCard(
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
      if (!this.resolutions.update(id, input)) expiredResolution()
      resolutionId = id
    } else {
      resolutionId = this.resolutions.create(input).id
    }
    const alias = matchedBy === '别名分支' && repo.alias ? `（别名：${repo.alias}）` : ''
    const question = `确认使用仓库 ${repo.displayName}${alias}、分支 ${shortBranch(branch)}？`
    return branchAsk(resolutionId, repo, [candidate], question, {total: 1, page: 1, pageSize: 1, hasMore: false})
  }

  private aliasBranchCard(
    id: string | undefined,
    intent: string,
    repo: RankedRepo,
    branch: string,
  ): Record<string, unknown> {
    return this.singleBranchCard(id, intent, repo, branch, '别名分支')
  }

  private async continue(
    id: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const resolution = this.resolutions.get(id)
    if (!resolution) expiredResolution()
    const page = pageNumber(args.page)
    if (page !== undefined) {
      if (resolution.stage === 'repo') return this.pageRepos(id, resolution, page, args)
      return this.pageBranches(id, resolution, page, args, signal)
    }
    const option = text(args.optionValue)?.trim()
    const branchName = text(args.branchName)?.trim()
    if (resolution.stage === 'repo') return this.pickRepo(id, resolution, option, branchName, signal)
    if (!resolution.repo) invalidResolve()
    return this.pickBranch(id, resolution, option, branchName, signal)
  }

  /** need_repo 阶段翻页：名称完全匹配不上时，把全部仓库分页给用户，先定位仓库。 */
  private pageRepos(id: string, resolution: Resolution, page: number, args: Record<string, unknown>): Record<string, unknown> {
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

  /** need_branch 阶段翻页：只替换候选列表，不改变已选仓库。 */
  private async pageBranches(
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
      ? this.localPage(repo.branches, total, page, size)
      : await this.serverPage(repo, page, size, signal)
    const candidates = info.display.map(toRankedBranch)
    this.resolutions.update(id, {
      stage: 'branch',
      intent: resolution.intent,
      repoCandidates: resolution.repoCandidates,
      branchCandidates: candidates,
      repo,
      branchHint: resolution.branchHint,
      branchTotal: info.total,
    })
    return branchAsk(id, repo, candidates, `第 ${info.page} 页分支（共 ${info.total} 个），请选择或输入分支名：`, info)
  }

  /** 本地窗口覆盖全量时直接切片，避免翻页又回到服务端顺序。 */
  private localPage(pool: RepoBranch[], total: number, page: number, pageSize: number): BranchPageInfo {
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

  private async pickRepo(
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
      return this.aliasBranchCard(id, resolution.intent, repo, repo.aliasBranch)
    }
    const hint = branchName || resolution.branchHint
    // 只有用户在卡片里手输的分支算已确认；AI 传入或推断出来的都要先出确认卡。
    if (hint) return this.branchByName(id, resolution.intent, repo, hint, !branchName, signal)
    let info: BranchPageInfo | undefined
    if (!repo.branches.length) {
      info = await this.suggestPage(repo, signal)
      repo.branches = info.pool
    }
    const candidates = info ? info.display.map(toRankedBranch) : suggestBranches(repo.branches)
    const updated = this.resolutions.update(id, {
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

  private async pickBranch(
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
      return this.ready(resolution.intent, repo, branch.name, repo.alias)
    }
    if (branchName) return this.branchByName(id, resolution.intent, repo, branchName, false, signal)
    return argError('optionValue', '传 ask.options[].value（如 branch:refs/heads/master）；手输分支名传 branch', option)
  }

  /** 用户在卡片里手输的分支可以直接开工；AI 传入或推断的分支即使唯一也要先确认。 */
  private async branchByName(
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
    const remote = await this.serverBranches(repo, keyword, undefined, undefined, signal)
    const ranked = remote && remote.items.length ? remote.items : rankBranches(ref, repo.branches)
    if (!ranked.length && !repo.branches.length) {
      // 仓库没有任何可读分支时，按用户输入校验后开工，交由节点最终判断。
      if (!validBranch(ref)) argError('branch', '有效的 git 分支名，例如 refs/heads/master', raw)
      if (!confirmRequired) return this.ready(intent, repo, ref, repo.alias)
      return this.singleBranchCard(id, intent, repo, ref, '指定分支')
    }
    return this.applyRankedBranches(id, intent, repo, keyword, ranked, confirmRequired, signal)
  }

  private async applyRankedBranches(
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
      if (exact) return this.ready(intent, repo, exact.name, repo.alias)
      // 明确指定的分支只有唯一命中时无需再打断用户。
      if (ranked.length === 1) return this.ready(intent, repo, ranked[0].name, repo.alias)
    }
    let candidates = ranked
    let question = ranked.length === 1
      ? `确认使用仓库 ${repo.displayName}、分支 ${shortBranch(ranked[0].name)}？`
      : `仓库 ${repo.displayName} 的分支「${raw}」匹配到 ${ranked.length} 个，请确认：`
    if (!candidates.length) {
      const remote = await this.serverBranches(repo, '', undefined, undefined, signal)
      candidates = remote?.items.length
        ? sortBranchSuggestions(remote.items).slice(0, MAX_MATCHES)
        : suggestBranches(repo.branches)
      question = `没有找到分支「${raw}」，请选择或输入正确分支名：`
    }
    this.resolutions.update(id, {
      stage: 'branch', intent, repoCandidates: [repo], branchCandidates: candidates, repo, branchHint: raw,
    })
    return branchAsk(id, repo, candidates, question)
  }

  private ready(
    intent: string,
    repo: RankedRepo,
    branch: string,
    aliasName?: string,
  ): Record<string, unknown> {
    const ref = normalizeAliasBranch(branch)
    if (!validBranch(ref)) invalidResolve()
    const short = shortBranch(ref)
    const ticket = this.tickets.issue({repoId: repo.repoId, gitUrl: repo.gitUrl, branch: ref})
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

  /** 节点 /repos 与 /branches 都是必选接口：老节点缺 keyword/branches 时自动退回全量接口。 */
  private async serverRepos(keyword: string, signal?: AbortSignal): Promise<RankedRepo[] | undefined> {
    const load = async () => {
      try {
        const data = await this.callNode('/repos', {keyword}, signal)
        return readServerRepos(data)
      } catch (error) {
        if (!recoverable(error)) throw error
        return undefined
      }
    }
    throwIfAborted(signal)
    return this.cache ? this.cache.get(`repos:${keyword}`, load) : load()
  }

  private async serverBranches(
    repo: {repoId: string; gitUrl: string},
    keyword: string,
    page?: number,
    pageSize?: number,
    signal?: AbortSignal,
  ): Promise<BranchPage | undefined> {
    const input: Record<string, unknown> = {repoId: repo.repoId, gitUrl: repo.gitUrl, keyword}
    if (page !== undefined) input.page = page
    if (pageSize !== undefined) input.pageSize = pageSize
    const load = async () => {
      try {
        const data = await this.callNode('/branches', input, signal)
        return readServerBranchPage(data, keyword)
      } catch (error) {
        if (!recoverable(error)) throw error
        return undefined
      }
    }
    throwIfAborted(signal)
    return this.cache
      ? this.cache.get(`branches:${repo.repoId}:${keyword}:${page ?? ''}:${pageSize ?? ''}`, load)
      : load()
  }

  /** 建议分支一次取到上限窗口，本地排序后再切第一页，避免 master 落在第二页就永远看不到。 */
  private async suggestPage(repo: {repoId: string; gitUrl: string}, signal?: AbortSignal): Promise<BranchPageInfo> {
    // serverBranches 已把可恢复错误折成 undefined；缺数据时回落到仓库全量里的分支。
    const remote = await this.serverBranches(repo, '', 1, BRANCH_PAGE_MAX, signal)
    if (remote) {
      const pool = sortBranchSuggestions(remote.items).map(toRepoBranch)
      return this.localPage(pool, remote.total, 1, BRANCH_PAGE_DEFAULT)
    }
    const found = await this.findRepo(repo, signal)
    const pool = sortBranchSuggestions(found?.branches ?? []).map(toRepoBranch)
    return this.localPage(pool, pool.length, 1, BRANCH_PAGE_DEFAULT)
  }

  /** 本地窗口小于分支总数时，翻页回到服务端，顺序以服务端为准。 */
  private async serverPage(
    repo: {repoId: string; gitUrl: string},
    page: number,
    pageSize: number,
    signal?: AbortSignal,
  ): Promise<BranchPageInfo> {
    const remote = await this.serverBranches(repo, '', page, pageSize, signal)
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
    const found = await this.findRepo(repo, signal)
    const branches = found?.branches ?? []
    return this.localPage(branches, branches.length, page, pageSize)
  }

  private async listRepos(signal?: AbortSignal): Promise<RepoEntry[]> {
    const load = async () => {
      const data = await this.callNode('/repos', {}, signal)
      const source = data && typeof data === 'object' ? (data as {repositories?: unknown}).repositories : undefined
      const list: unknown[] = Array.isArray(source) ? source : []
      const repos: RepoEntry[] = []
      for (const raw of list) {
        if (!raw || typeof raw !== 'object') continue
        const item = raw as {repoId?: unknown; gitUrl?: unknown; branches?: unknown}
        if (typeof item.repoId !== 'string' || typeof item.gitUrl !== 'string') continue
        repos.push({repoId: item.repoId, gitUrl: item.gitUrl, branches: this.readBranches(item.branches)})
      }
      return repos
    }
    throwIfAborted(signal)
    const repos = this.cache ? await this.cache.get('list', load) : await load()
    return repos ?? []
  }

  private readBranches(source: unknown): RepoBranch[] {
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

  private async findRepo(target: {repoId: string; gitUrl: string}, signal?: AbortSignal): Promise<RepoEntry | undefined> {
    return this.findRepoIn(await this.listRepos(signal), target)
  }

  private findRepoIn(repos: RepoEntry[], target: {repoId: string; gitUrl: string}): RepoEntry | undefined {
    return repos.find(repo => repo.repoId === target.repoId && repo.gitUrl === target.gitUrl)
  }
}


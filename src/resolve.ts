import { randomBytes } from 'node:crypto'
import { validBranch, type CodeAlias } from './alias.ts'
import { intentTokens } from './intent.ts'

export const MAX_MATCHES = 5
export const RESOLUTION_TTL_MS = 10 * 60 * 1000
export const RESOLUTION_LIMIT = 100

export type RepoBranch = {name: string; lastUpdated?: string}
export type RepoEntry = {repoId: string; gitUrl: string; branches: RepoBranch[]}
export type RankedRepo = {
  repoId: string
  gitUrl: string
  displayName: string
  alias?: string
  aliasBranch?: string
  branches: RepoBranch[]
  score: number
  matchedBy: string
}
export type RankedBranch = {name: string; score: number; matchedBy: string; lastUpdated?: string}
export type RankedAlias = CodeAlias & {score: number; matchedBy: string}

/** 统一大小写和空白，中文不受影响。 */
export function normalizeText(raw: unknown): string {
  return String(raw ?? '').trim().replace(/\s+/g, ' ').toLowerCase()
}

export function shortBranch(name: string): string {
  return name.startsWith('refs/heads/') ? name.slice('refs/heads/'.length) : name
}

/** 子序列匹配，用于拼写不完整但顺序一致的输入。 */
function isSubsequence(query: string, value: string): boolean {
  if (!query) return true
  let cursor = 0
  for (const char of value) {
    if (char === query[cursor]) cursor += 1
    if (cursor === query.length) return true
  }
  return false
}

/** 有界编辑距离：超过 max 立即返回 undefined，避免长候选列表退化成全量动态规划。 */
function editDistanceWithin(a: string, b: string, max: number): number | undefined {
  if (Math.abs(a.length - b.length) > max) return undefined
  let previous = Array.from({length: b.length + 1}, (_, index) => index)
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i]
    let rowMin = i
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      const value = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost)
      current.push(value)
      if (value < rowMin) rowMin = value
    }
    if (rowMin > max) return undefined
    previous = current
  }
  const distance = previous[b.length]
  return distance <= max ? distance : undefined
}

/** 拼写错误（少字、多字、错字）给一个低于子序列的兜底分，避免错一个字符就查不到。 */
function typoScore(q: string, v: string): number {
  if (q.length < 4 || v.length < 4) return 0
  const distance = editDistanceWithin(q, v, 2)
  if (distance === undefined) return 0
  return distance / Math.max(q.length, v.length) <= 1 / 3 ? 300 : 0
}

/** 判断一个词是否像仓库名（含拼写错误），用于把原话里的仓库词从分支候选里排除。 */
export function looksLikeRepo(query: string, displayName: string): boolean {
  const q = normalizeText(query)
  if (!q) return false
  return Math.max(bestScore(q, [normalizeText(displayName)]), bestVariantScore(q, displayName)) >= 300
}

/** 仓库名常带分隔符：NL_online 拆成 nl / online 后再逐段匹配，避免前缀被用户省略就失配。 */
function nameVariants(value: string): string[] {
  return normalizeText(value).split(/[^a-z0-9\u4e00-\u9fff]+/i)
    .filter(part => part.length >= 3)
}

/** 拆段只做正向匹配：不做反向包含，避免 "pay-center" 因为 "pay" 段命中 pay-gateway。 */
function variantScore(q: string, v: string): number {
  if (!q || !v) return 0
  if (v === q) return 1000
  if (v.startsWith(q)) return 850 - Math.min(50, v.length - q.length)
  if (v.includes(q)) return 700
  if (isSubsequence(q, v)) return 400
  return typoScore(q, v)
}

function bestVariantScore(query: string, value: string): number {
  const parts = nameVariants(value)
  let best = 0
  for (const candidate of [query, ...intentTokens(query)]) {
    for (const part of parts) {
      const score = variantScore(candidate, part)
      if (score > best) best = score
      if (best >= 1000) return best
    }
  }
  return best
}

/** 排名时查询串已归一化，避免对每个候选重复处理查询。 */
function scoreNormalized(q: string, value: string): number {
  const v = normalizeText(value)
  if (!q || !v) return 0
  if (v === q) return 1000
  if (v.startsWith(q)) return 850 - Math.min(50, v.length - q.length)
  if (v.includes(q)) return 700
  const tokens = q.split(' ').filter(Boolean)
  if (tokens.length > 1 && tokens.every(token => v.includes(token))) return 650
  // 中文长句常把仓库名或别名夹在句中（如“帮我查支付中心的续费”），反向包含也应算命中。
  // 候选过短时不参与反向匹配，避免单个字符误伤。
  if (v.length >= 2 && q.includes(v)) return 600
  if (isSubsequence(q, v)) return 400
  return typoScore(q, v)
}

/** 整串和每个 token 都试一遍，取最高分，避免任务词把仓库名匹配拉成 0。 */
function bestScore(query: string, fields: string[]): number {
  let best = 0
  for (const candidate of [query, ...intentTokens(query)]) {
    for (const field of fields) {
      const score = scoreNormalized(candidate, field)
      if (score > best) best = score
      if (best >= 1000) return best
    }
  }
  return best
}

function matchLabel(score: number): string {
  if (score >= 1000) return '完全匹配'
  if (score >= 800) return '前缀匹配'
  if (score >= 600) return '包含匹配'
  return '近似匹配'
}

export function repoDisplayName(gitUrl: string): string {
  let path = gitUrl
  try {
    path = new URL(gitUrl).pathname
    try { path = decodeURIComponent(path) } catch { /* 保留原始编码 */ }
  } catch { /* 非法地址时保留原值 */ }
  const parts = path.split('/').filter(Boolean)
  const last = parts[parts.length - 1] ?? path
  return last.replace(/\.git$/i, '') || path
}

/** 卡片里展示的紧凑地址，去掉协议。 */
export function hostPath(gitUrl: string): string {
  try {
    const url = new URL(gitUrl)
    return `${url.host}${url.pathname}`
  } catch {
    return gitUrl
  }
}

function byScoreThenName(left: RankedRepo, right: RankedRepo): number {
  return right.score - left.score || left.displayName.localeCompare(right.displayName)
}

/** 路径只做精确、前缀和包含匹配；子序列与拼写放宽只用于名称，避免长路径把无关仓库拉进候选。 */
function pathScore(q: string, value: string): number {
  const v = normalizeText(value)
  if (!q || !v) return 0
  if (v === q) return 1000
  if (v.startsWith(q)) return 850 - Math.min(50, v.length - q.length)
  if (v.includes(q)) return 700
  return 0
}

/** 整串和每个 token 都试一遍，取最高分；路径不参与子序列和拼写匹配。 */
function bestPathScore(query: string, fields: string[]): number {
  let best = 0
  for (const candidate of [query, ...intentTokens(query)]) {
    for (const field of fields) {
      const score = pathScore(candidate, field)
      if (score > best) best = score
      if (best >= 1000) return best
    }
  }
  return best
}

/** 仓库模糊匹配：仓库名优先，其次完整路径，最多返回 limit 个。 */
export function rankRepos(query: string, repos: RepoEntry[], limit = MAX_MATCHES): RankedRepo[] {
  const q = normalizeText(query)
  if (!q) return []
  const ranked: RankedRepo[] = []
  for (const repo of repos) {
    if (!repo || !repo.repoId || !repo.gitUrl) continue
    const displayName = repoDisplayName(repo.gitUrl)
    const score = Math.max(
      bestScore(q, [displayName]),
      bestVariantScore(q, displayName),
      bestPathScore(q, [hostPath(repo.gitUrl), repo.gitUrl]),
    )
    if (!score) continue
    ranked.push({
      repoId: repo.repoId,
      gitUrl: repo.gitUrl,
      displayName,
      branches: repo.branches ?? [],
      score,
      matchedBy: matchLabel(score),
    })
  }
  return ranked.sort(byScoreThenName).slice(0, limit)
}

const PREFERRED_BRANCHES = ['master', 'main', 'develop']

function preferredRank(name: string): number {
  const index = PREFERRED_BRANCHES.indexOf(shortBranch(name).toLowerCase())
  return index < 0 ? PREFERRED_BRANCHES.length : index
}

/** 兼容节点的 RFC3339 与 git raw 时间戳两种格式。 */
export function branchUpdatedAt(branch: {lastUpdated?: string}): number {
  const raw = String(branch.lastUpdated ?? '').trim()
  if (!raw) return 0
  const first = raw.split(' ')[0] ?? ''
  if (/^\d+$/.test(first)) return Number.parseInt(first, 10)
  const parsed = Date.parse(raw)
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : 0
}

function byBranchScore(left: RankedBranch, right: RankedBranch): number {
  return right.score - left.score || branchUpdatedAt(right) - branchUpdatedAt(left)
    || left.name.localeCompare(right.name)
}

/** 模型和用户可能传 origin/、heads/、refs/heads/ 三种前缀，统一收成完整引用。 */
export function normalizeBranchInput(raw: string): string {
  const value = String(raw ?? '').trim()
    .replace(/^refs\/heads\//i, '')
    .replace(/^heads\//i, '')
    .replace(/^origin\//i, '')
  return value ? `refs/heads/${value}` : ''
}

/** 用户输入分支名时做模糊匹配；完全命中会排在第一位。 */
export function rankBranches(query: string, branches: RepoBranch[], limit = MAX_MATCHES): RankedBranch[] {
  const normalized = normalizeBranchInput(query)
  const q = normalizeText(shortBranch(normalized))
  if (!q) return suggestBranches(branches, limit)
  const ranked: RankedBranch[] = []
  for (const branch of branches) {
    if (!branch || !validBranch(branch.name)) continue
    const score = Math.max(
      bestScore(q, [shortBranch(branch.name), branch.name]),
      bestVariantScore(q, shortBranch(branch.name)),
    )
    if (!score) continue
    ranked.push({name: branch.name, score, matchedBy: matchLabel(score), lastUpdated: branch.lastUpdated})
  }
  return ranked.sort(byBranchScore).slice(0, limit)
}

/** 统一建议顺序：master/main/develop 优先，其余按最近更新。 */
export function sortBranchSuggestions<T extends {name: string; lastUpdated?: string}>(branches: T[]): T[] {
  return [...branches].sort((left, right) => preferredRank(left.name) - preferredRank(right.name)
    || branchUpdatedAt(right) - branchUpdatedAt(left)
    || left.name.localeCompare(right.name))
}

/** 用户未指定分支时的建议顺序：master/main/develop 优先，其余按最近更新。 */
export function suggestBranches(branches: RepoBranch[], limit = MAX_MATCHES): RankedBranch[] {
  return sortBranchSuggestions(branches.filter(branch => branch && validBranch(branch.name)))
    .map(branch => ({name: branch.name, score: 0, matchedBy: '建议', lastUpdated: branch.lastUpdated}))
    .slice(0, limit)
}

/** 别名模糊匹配，可按别名或仓库名命中。 */
export function rankAliases(query: string, aliases: CodeAlias[], limit = MAX_MATCHES): RankedAlias[] {
  const q = normalizeText(query)
  if (!q) return []
  const ranked: RankedAlias[] = []
  for (const alias of aliases) {
    if (!alias || typeof alias.name !== 'string' || typeof alias.gitUrl !== 'string') continue
    const score = Math.max(
      bestScore(q, [alias.name, repoDisplayName(alias.gitUrl)]),
      bestVariantScore(q, alias.name),
    )
    if (!score) continue
    ranked.push({...alias, score, matchedBy: matchLabel(score)})
  }
  return ranked.sort((left, right) => right.score - left.score || left.name.localeCompare(right.name)).slice(0, limit)
}

export function aliasRepo(alias: CodeAlias, repo?: RepoEntry): RankedRepo {
  return {
    repoId: alias.repoId,
    gitUrl: alias.gitUrl,
    displayName: repoDisplayName(alias.gitUrl),
    alias: alias.name,
    aliasBranch: alias.branch,
    branches: repo?.branches ?? [],
    score: 1000,
    matchedBy: '别名',
  }
}

export type Resolution = {
  stage: 'repo' | 'branch'
  intent: string
  createdAt: number
  repoCandidates: RankedRepo[]
  branchCandidates: RankedBranch[]
  repo?: RankedRepo
  branchHint?: string
  /** 服务端报告的分支总数，用于判断本地窗口是否完整。 */
  branchTotal?: number
}

export type ResolutionInput = Omit<Resolution, 'createdAt'>

/** 短期保存“待确认”的候选，避免把仓库/分支明细塞回模型上下文。 */
export class ResolutionStore {
  private entries = new Map<string, Resolution>()
  private ttlMs: number
  private limit: number
  private now: () => number

  constructor(ttlMs = RESOLUTION_TTL_MS, limit = RESOLUTION_LIMIT, now: () => number = Date.now) {
    this.ttlMs = ttlMs
    this.limit = limit
    this.now = now
  }

  create(value: ResolutionInput): {id: string; resolution: Resolution} {
    this.sweep()
    while (this.entries.size >= this.limit) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) break
      this.entries.delete(oldest)
    }
    const id = `r_${randomBytes(6).toString('hex')}`
    const resolution = {...value, createdAt: this.now()}
    this.entries.set(id, resolution)
    return {id, resolution}
  }

  get(id: string): Resolution | undefined {
    const entry = this.entries.get(id)
    if (!entry) return undefined
    if (entry.createdAt + this.ttlMs <= this.now()) {
      this.entries.delete(id)
      return undefined
    }
    return entry
  }

  update(id: string, value: ResolutionInput): Resolution | undefined {
    const entry = this.get(id)
    if (!entry) return undefined
    const next = {...value, createdAt: entry.createdAt}
    this.entries.set(id, next)
    return next
  }

  size(): number {
    this.sweep()
    return this.entries.size
  }

  private sweep(): void {
    for (const [id, entry] of this.entries) {
      if (entry.createdAt + this.ttlMs <= this.now()) this.entries.delete(id)
    }
  }
}

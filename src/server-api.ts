/**
 * 节点接口读取、候选卡片构造与展示格式化。
 *
 * 从 Resolver 里拆出来：这些是纯函数（输入节点返回，输出卡片/文案），
 * 状态机（确认、翻页、ticket 发放）仍留在 resolver.ts。
 */
import { dispatchAlias, validBranch, type CodeAlias } from './alias.ts'
import { DiagnosticError, diagnostic } from './diagnostics.ts'
import type { LocalGit, LocalGitSource } from './local-git.ts'
import { branchUpdatedAt, hostPath, looksLikeRepo, repoDisplayName, shortBranch, suggestBranches } from './resolve.ts'
import type { RankedBranch, RankedRepo, RepoBranch, RepoEntry } from './resolve.ts'
const INTENT_LABEL_LIMIT = 40
const MAX_INTENT_LENGTH = 200
const BRANCH_PAGE_DEFAULT = 5
const BRANCH_PAGE_MAX = 100
const REPO_PAGE_DEFAULT = 10
const REPO_PAGE_MAX = 50
const RESOLUTION_ID_PATTERN = /^r_[0-9a-f]{12}$/

/** 分页元信息：服务端返回的总数与本页进度，直接透给模型决定是否翻页。 */
type BranchPage = {
  items: RankedBranch[]
  total: number
  page: number
  pageSize: number
  hasMore: boolean
}

type BranchPageMeta = {
  total: number
  page: number
  pageSize: number
  hasMore: boolean
}

/** pool 是按建议顺序排好的本地窗口，display 是当前页要展示的分支。 */
type BranchPageInfo = BranchPageMeta & {
  pool: RepoBranch[]
  display: RepoBranch[]
}

type AskOption = {value: string; label: string; aliases: string[]}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

/** 现成结果和惰性来源走同一个入口：只有真正要用本地分支时才执行探测。 */
async function localCheckoutOf(source: LocalGitSource | undefined, signal?: AbortSignal): Promise<LocalGit | undefined> {
  if (!source) return undefined
  return typeof source === 'function' ? source(signal) : source
}

/** 页码从 1 开始；兼容模型传字符串。 */
function pageNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1) return value
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!/^\d+$/.test(raw)) return undefined
  const parsed = Number.parseInt(raw, 10)
  return parsed >= 1 ? parsed : undefined
}

/** 每页条数收敛到服务端同一区间：默认 5，上限 100。 */
function pageSizeOf(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) return BRANCH_PAGE_DEFAULT
  return Math.min(value, BRANCH_PAGE_MAX)
}

/** 仓库卡片一页最多 50 个，避免一次把几百个仓库塞进上下文。 */
function repoPageSizeOf(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) return REPO_PAGE_DEFAULT
  return Math.min(value, REPO_PAGE_MAX)
}

/** 只回传类型，不回传原值，避免把用户输入写进日志。 */
function valueType(value: unknown): string {
  if (value === undefined) return 'undefined'
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

/** 参数错误要能让模型一次改对：给出字段、期望和收到的类型。 */
function argError(field: string, expected: string, value?: unknown): never {
  const detail = {field, expected, received: valueType(value)}
  const base = diagnostic('RESOLVE_INVALID', 'RESOLVE_INVALID', 'dsh')
  const error = Object.assign(base, {detail, suggestion: `${field}：${expected}`})
  throw new DiagnosticError(error)
}

function toRepoBranch(item: {name: string; lastUpdated?: string}): RepoBranch {
  return item.lastUpdated ? {name: item.name, lastUpdated: item.lastUpdated} : {name: item.name}
}

function toRankedBranch(item: RepoBranch): RankedBranch {
  return {name: item.name, score: 0, matchedBy: '建议', ...(item.lastUpdated ? {lastUpdated: item.lastUpdated} : {})}
}

function repoOptions(candidates: RankedRepo[]): AskOption[] {
  return candidates.map(repo => ({
    value: `repo:${repo.repoId}`,
    label: repo.alias ?? repo.displayName,
    aliases: [repo.repoId, repo.displayName, ...(repo.alias ? [repo.alias] : [])],
  }))
}

function branchOptions(candidates: RankedBranch[]): AskOption[] {
  return candidates.map(item => ({
    value: `branch:${item.name}`,
    label: shortBranch(item.name),
    aliases: [item.name, shortBranch(item.name)],
  }))
}

/** optionValue 是稳定值：按 value、label 或别名匹配当前候选。 */
function selectionIndex(option: string | undefined, options: AskOption[]): number | undefined {
  const raw = option?.trim()
  if (!raw) return undefined
  const lower = raw.toLowerCase()
  const index = options.findIndex(item => item.value === raw
    || item.label.toLowerCase() === lower
    || item.aliases.some(alias => alias.toLowerCase() === lower))
  return index >= 0 ? index + 1 : undefined
}

function invalidResolve(): never {
  throw new DiagnosticError(diagnostic('RESOLVE_INVALID', 'RESOLVE_INVALID', 'dsh'))
}

function expiredResolution(): never {
  throw new DiagnosticError(diagnostic('RESOLUTION_EXPIRED', 'RESOLUTION_EXPIRED', 'dsh'))
}

/** 别名只是加速项：文件损坏或读不到时降级为空，不能阻断正常的仓库定位。 */
function defaultAliases(): CodeAlias[] {
  try {
    const result = dispatchAlias({})
    return Array.isArray(result.aliases) ? result.aliases as CodeAlias[] : []
  } catch {
    return []
  }
}

function repoDescription(repo: RankedRepo): string {
  const alias = repo.alias ? `别名「${repo.alias}」 · ` : ''
  const branches = repo.branches.length ? `${repo.branches.length} 个分支` : '分支待查询'
  return `${alias}${hostPath(repo.gitUrl)} · ${branches}`
}

function repoAsk(id: string, candidates: RankedRepo[], question: string, page = 1, size = REPO_PAGE_DEFAULT): Record<string, unknown> {
  const total = candidates.length
  const pageSize = Math.min(Math.max(1, Math.floor(size) || REPO_PAGE_DEFAULT), REPO_PAGE_MAX)
  const lastPage = Math.max(1, Math.ceil(total / pageSize))
  const current = Math.min(Math.max(1, Math.floor(page) || 1), lastPage)
  const start = (current - 1) * pageSize
  const shown = candidates.slice(start, start + pageSize)
  const hasMore = start + shown.length < total
  const more = hasMore
    ? ` 还有 ${total - start - shown.length} 个，带同一 resolutionId 和 page=${current + 1} 再调用 code 查看。`
    : ''
  return {
    status: 'need_repo',
    resolutionId: id,
    ask: {
      kind: 'choice',
      title: '确认代码仓库',
      question,
      options: shown.map((repo, index) => ({
        value: `repo:${repo.repoId}`,
        label: repo.alias ?? repo.displayName,
        description: repoDescription(repo),
        reason: repo.score > 0 ? `${repo.matchedBy}（${repo.score}）` : '全部仓库',
        ...(index === 0 && repo.score > 0 ? {recommended: true} : {}),
      })),
      allowInput: true,
    },
    total,
    page: current,
    pageSize,
    hasMore,
    next: `先按 options.reason 和顺序选出最适配的仓库，只把最匹配的 1 个（最多 3 个）用 DSH 自带 ask_user_question 提问卡展示给用户；不要列出全部候选，也不要用聊天文字让用户选或手输。始终以最近一次 code 返回的 resolutionId 和 options 为准。用户原话里提到仓库、环境或分支时，拆成 repo 和 branch 重新传，query 只放类名或搜索式。用户确认后把该选项 value 原样传到 optionValue 再调用 code。${more}`,
  }
}

function branchNote(item: RankedBranch): string {
  const updated = updatedLabel(item.lastUpdated)
  if (item.matchedBy === '建议') return updated ? `建议分支 · 更新 ${updated}` : '建议分支'
  return updated ? `更新 ${updated}` : ''
}

/** 节点可能返回 RFC3339 或 git raw 时间戳，统一解析后再展示日期。 */
function updatedLabel(raw: string | undefined): string {
  const stamp = branchUpdatedAt({lastUpdated: raw})
  if (!stamp) return ''
  return new Date(stamp * 1000).toISOString().slice(0, 10)
}

/** 传输类故障说明节点本身不可用，换接口也只会再失败一次；其余错误都可以退回本地兜底。 */
const TRANSPORT_REASONS = new Set([
  'TIMEOUT', 'CONNECTION_REFUSED', 'CONNECTION_RESET', 'NETWORK_UNREACHABLE', 'DNS_FAILED', 'ABORTED',
  'TLS_UNTRUSTED', 'TLS_EXPIRED', 'TLS_HOSTNAME', 'TLS_FAILED', 'TLS_CA_UNAVAILABLE',
])

function recoverable(error: unknown): boolean {
  return error instanceof DiagnosticError && !TRANSPORT_REASONS.has(error.diagnostic.reason)
}

function repoEntryToRanked(repo: RepoEntry): RankedRepo {
  return {
    repoId: repo.repoId,
    gitUrl: repo.gitUrl,
    displayName: repoDisplayName(repo.gitUrl),
    branches: repo.branches,
    score: 0,
    matchedBy: '全部仓库',
  }
}

const BRANCH_STOP_WORDS = new Set([
  'com', 'org', 'net', 'www', 'java', 'class', 'code', 'new', 'get', 'set', 'the', 'and', 'for', 'with',
  'plugin', 'src', 'main', 'test', 'api', 'http', 'https', 'module', 'service', 'domain', 'entity',
  'controller', 'mapper', 'impl', 'dto', 'vo', 'po', 'common', 'util',
])

/** 用户原话里的包名、全限定类名和长路径不是仓库/分支线索，先剔掉再匹配。 */
function stripCodeNoise(raw: string): string {
  return String(raw ?? '')
    .replace(/\b[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*){2,}\b/g, ' ')
    .replace(/[A-Za-z0-9_$.-]+(?:\/[A-Za-z0-9_$.-]+){2,}/g, ' ')
}

/** 从原话里取分支候选词：排除仓库名片段、类名和常见路径词。 */
function branchTokens(raw: string, repo: RankedRepo): string[] {
  const repoParts = new Set(repo.displayName.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean))
  const runs = String(raw ?? '').match(/[A-Za-z][A-Za-z0-9_-]{1,19}/g) ?? []
  const seen = new Set<string>()
  const tokens: string[] = []
  for (const run of runs) {
    const token = run.toLowerCase()
    if (token.length < 3 || BRANCH_STOP_WORDS.has(token) || repoParts.has(token) || seen.has(token)) continue
    // 拼错的仓库名也排除，避免拿它去查分支。
    if (looksLikeRepo(token, repo.displayName)) continue
    seen.add(token)
    tokens.push(token)
  }
  return tokens
}

function notFound(intent: string): Record<string, unknown> {
  return {
    status: 'not_found',
    ...(intent ? {intent} : {}),
    message: '节点没有配置任何仓库。请确认节点 GIT_CONFIG_FILE 中的仓库列表。',
    next: '告知用户节点没有配置任何仓库，并让管理员检查节点仓库配置；不要重试，也不要自己猜仓库。',
  }
}

function readServerRepos(data: unknown): RankedRepo[] | undefined {
  const source = data && typeof data === 'object' ? (data as {repositories?: unknown}).repositories : undefined
  if (!Array.isArray(source)) return undefined
  const candidates: RankedRepo[] = []
  source.forEach((raw, index) => {
    if (!raw || typeof raw !== 'object') return
    const item = raw as {repoId?: unknown; gitUrl?: unknown; name?: unknown}
    if (typeof item.repoId !== 'string' || typeof item.gitUrl !== 'string') return
    candidates.push({
      repoId: item.repoId,
      gitUrl: item.gitUrl,
      displayName: typeof item.name === 'string' && item.name ? item.name : repoDisplayName(item.gitUrl),
      branches: [],
      score: 1000 - index,
      matchedBy: '服务端匹配',
    })
  })
  return candidates
}

function readServerBranchPage(data: unknown, keyword: string): BranchPage | undefined {
  const source = data && typeof data === 'object' ? (data as {branches?: unknown}).branches : undefined
  if (!Array.isArray(source)) return undefined
  const meta = (data && typeof data === 'object' ? data : {}) as {total?: unknown; page?: unknown; pageSize?: unknown; hasMore?: unknown}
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
  const pageSize = typeof meta.pageSize === 'number' && meta.pageSize >= 1 ? meta.pageSize : Math.max(items.length, BRANCH_PAGE_DEFAULT)
  return {items, total, page, pageSize, hasMore: meta.hasMore === true}
}

function branchAsk(
  id: string,
  repo: RankedRepo,
  candidates: RankedBranch[],
  question = `请选择仓库 ${repo.displayName} 的分支，或直接输入分支名：`,
  page?: BranchPageMeta,
): Record<string, unknown> {
  const more = page && page.hasMore
    ? `共 ${page.total} 个，翻页传 page=${page.page + 1}、pageSize=${page.pageSize}。`
    : ''
  const result: Record<string, unknown> = {
    status: 'need_branch',
    resolutionId: id,
    repo: repo.displayName,
    ask: {
      question,
      options: candidates.map(item => ({
        value: item.name,
        label: shortBranch(item.name),
        description: branchNote(item),
      })),
    },
    next: `按顺序选最匹配的 1-3 个，用 ask_user_question 让用户一起确认仓库和分支；选中项的 value 传 optionValue，手输分支传 branch。${more}确认后自动沿用 query 检索。`,
  }
  if (page) {
    result.total = page.total
    result.hasMore = page.hasMore
  }
  return result
}

export {
  INTENT_LABEL_LIMIT,
  MAX_INTENT_LENGTH,
  BRANCH_PAGE_DEFAULT,
  BRANCH_PAGE_MAX,
  REPO_PAGE_DEFAULT,
  REPO_PAGE_MAX,
  text,
  localCheckoutOf,
  pageNumber,
  pageSizeOf,
  repoPageSizeOf,
  argError,
  toRepoBranch,
  toRankedBranch,
  repoOptions,
  branchOptions,
  selectionIndex,
  invalidResolve,
  expiredResolution,
  defaultAliases,
  repoAsk,
  branchAsk,
  notFound,
  recoverable,
  repoEntryToRanked,
  branchTokens,
  stripCodeNoise,
  readServerRepos,
  readServerBranchPage,
}
export type {BranchPage, BranchPageMeta, BranchPageInfo, AskOption}

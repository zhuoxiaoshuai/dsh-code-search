/**
 * 面向模型的回包文案，以及从用户原话里提取分支候选词。
 *
 * 所有卡片长度都在这里裁剪，避免把节点长描述或整个仓库列表塞进上下文。
 */
import { branchUpdatedAt, hostPath, looksLikeRepo, shortBranch } from './resolve.ts'
import type { RankedBranch, RankedRepo } from './resolve.ts'
import type { BranchPageMeta } from './args.ts'
import { REPO_DESCRIPTION_CHARS, REPO_LABEL_CHARS, REPO_PAGE_DEFAULT, REPO_PAGE_MAX } from './limits.ts'
import { clip } from './values.ts'

function repoDescription(repo: RankedRepo): string {
  const alias = repo.alias ? `别名「${repo.alias}」 · ` : ''
  const branches = repo.branches.length ? `${repo.branches.length} 个分支` : '分支待查询'
  return `${alias}${hostPath(repo.gitUrl)} · ${branches}`
}

export function repoAsk(id: string, candidates: RankedRepo[], question: string, page = 1, size = REPO_PAGE_DEFAULT): Record<string, unknown> {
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
        label: clip(repo.alias ?? repo.displayName, REPO_LABEL_CHARS),
        description: clip(repoDescription(repo), REPO_DESCRIPTION_CHARS),
        reason: repo.score > 0 ? `${repo.matchedBy}（${repo.score}）` : '全部仓库',
        ...(index === 0 && repo.score > 0 ? {recommended: true} : {}),
      })),
      allowInput: true,
    },
    total,
    page: current,
    pageSize,
    hasMore,
    next: `用 ask_user_question 只展示最匹配的 1-3 个（按 reason/顺序），选中项 value 原样传 optionValue；新目标拆成 repo/branch 重传。始终以最近一次回包的 resolutionId 和 options 为准。${more}`,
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

const BRANCH_STOP_WORDS = new Set([
  'com', 'org', 'net', 'www', 'java', 'class', 'code', 'new', 'get', 'set', 'the', 'and', 'for', 'with',
  'plugin', 'src', 'main', 'test', 'api', 'http', 'https', 'module', 'service', 'domain', 'entity',
  'controller', 'mapper', 'impl', 'dto', 'vo', 'po', 'common', 'util',
])

/** 用户原话里的包名、全限定类名和长路径不是仓库/分支线索，先剔掉再匹配。 */
export function stripCodeNoise(raw: string): string {
  return String(raw ?? '')
    .replace(/\b[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*){2,}\b/g, ' ')
    .replace(/[A-Za-z0-9_$.-]+(?:\/[A-Za-z0-9_$.-]+){2,}/g, ' ')
}

/** 从原话里取分支候选词：排除仓库名片段、类名和常见路径词。 */
export function branchTokens(raw: string, repo: RankedRepo): string[] {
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

export function notFound(intent: string): Record<string, unknown> {
  return {
    status: 'not_found',
    ...(intent ? {intent} : {}),
    message: '节点没有配置任何仓库。请确认节点 GIT_CONFIG_FILE 中的仓库列表。',
    next: '告知用户节点没有配置任何仓库，并让管理员检查节点仓库配置；不要重试，也不要自己猜仓库。',
  }
}

export function branchAsk(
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
    next: `用 ask_user_question 展示 1-3 个（按顺序）；选中项 value 传 optionValue，手输分支传 branch（候选外会再确认一次）。${more}`,
  }
  if (page) {
    result.total = page.total
    result.hasMore = page.hasMore
  }
  return result
}

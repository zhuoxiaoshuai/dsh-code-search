/**
 * 参数与分页的纯函数：页码、条数区间、参数错误、候选匹配。
 *
 * 不读磁盘、不发请求；状态机只负责把这里的返回值拼进回包。
 */
import { DiagnosticError, diagnostic } from './diagnostics.ts'
import { BRANCH_PAGE_DEFAULT, BRANCH_PAGE_MAX, REPO_PAGE_DEFAULT, REPO_PAGE_MAX } from './limits.ts'
import type { RepoBranch } from './resolve.ts'

/** 分页元信息：服务端返回的总数与本页进度，直接透给模型决定是否翻页。 */
export type BranchPageMeta = {
  total: number
  page: number
  pageSize: number
  hasMore: boolean
}

/** pool 是按建议顺序排好的本地窗口，display 是当前页要展示的分支。 */
export type BranchPageInfo = BranchPageMeta & {
  pool: RepoBranch[]
  display: RepoBranch[]
}

export type AskOption = {value: string; label: string; aliases: string[]}

/** 页码从 1 开始；兼容模型传字符串。 */
export function pageNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1) return value
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!/^\d+$/.test(raw)) return undefined
  const parsed = Number.parseInt(raw, 10)
  return parsed >= 1 ? parsed : undefined
}

/** 每页条数收敛到服务端同一区间：默认 5，上限 100。 */
export function pageSizeOf(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) return BRANCH_PAGE_DEFAULT
  return Math.min(value, BRANCH_PAGE_MAX)
}

/** 仓库卡片一页最多 50 个，避免一次把几百个仓库塞进上下文。 */
export function repoPageSizeOf(value: unknown): number {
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
export function argError(field: string, expected: string, value?: unknown): never {
  const detail = {field, expected, received: valueType(value)}
  const base = diagnostic('RESOLVE_INVALID', 'RESOLVE_INVALID', 'dsh')
  const error = Object.assign(base, {detail, suggestion: `${field}：${expected}`})
  throw new DiagnosticError(error)
}

/** optionValue 是稳定值：按 value、label 或别名匹配当前候选。 */
export function selectionIndex(option: string | undefined, options: AskOption[]): number | undefined {
  const raw = option?.trim()
  if (!raw) return undefined
  const lower = raw.toLowerCase()
  const index = options.findIndex(item => item.value === raw
    || item.label.toLowerCase() === lower
    || item.aliases.some(alias => alias.toLowerCase() === lower))
  return index >= 0 ? index + 1 : undefined
}

export function invalidResolve(): never {
  throw new DiagnosticError(diagnostic('RESOLVE_INVALID', 'RESOLVE_INVALID', 'dsh'))
}

export function expiredResolution(): never {
  throw new DiagnosticError(diagnostic('RESOLUTION_EXPIRED', 'RESOLUTION_EXPIRED', 'dsh'))
}

export type CodeStatus =
  | 'ready'
  | 'ok'
  | 'indexing'
  | 'need_repo'
  | 'need_branch'
  | 'unknown'
  | 'invalid'
  | 'expired'
  | 'not_found'
  | 'denied'
  | 'unavailable'
  | 'error'
  | 'aborted'

export interface BridgeError {
  code?: string
  message?: string
  stack?: string
}

export interface BridgeResponse {
  ok: boolean
  tool: 'code' | 'code_server' | 'code_alias'
  ms: number
  result?: unknown
  error?: BridgeError
}

export interface CandidateOption {
  value: string
  label: string
  description?: string
  recommended?: boolean
}

export interface Ask {
  options?: CandidateOption[]
  total?: number
  page?: number
  pageSize?: number
  hasMore?: boolean
}

export interface CodeRepo {
  name?: string
  repoId?: string
  gitUrl?: string
}

export interface CodeMatch {
  ref: string
  path: string
  line: number
  commit: string
  preview?: string
}

export interface CodeMore {
  cursor?: string
  remaining?: number
  /** /open 续读引用：同 commit/path 的相邻窗口，传 code({ref}) 续读。 */
  next?: string
  prev?: string
}

export interface CodeAliasRow {
  name?: string
  repoId?: string
  gitUrl?: string
  branch?: string
}

export interface CodeResult {
  status?: CodeStatus | string
  why?: string
  next?: string
  reason?: string
  message?: string
  requestId?: string
  taskId?: string
  ticket?: string
  announce?: string
  resolutionId?: string
  ask?: Ask
  options?: CandidateOption[]
  repo?: CodeRepo
  branch?: string
  query?: string
  matches?: CodeMatch[]
  total?: number
  skipped?: number
  truncated?: boolean
  more?: CodeMore
  ref?: string
  path?: string
  commit?: string
  startLine?: number
  endLine?: number
  content?: string
  contentChars?: number
  contentTruncated?: boolean
  sourceTaskId?: string
  count?: number
  opened?: number
  results?: CodeResult[]
  refs?: string[]
  aliases?: unknown
  skippedAliases?: number
  conflict?: unknown
  removed?: unknown
  nodeUrl?: string
  source?: string
  /** 节点回显只有两个词，不是布尔：'insecure' 在布尔语境里恒为真。 */
  tlsVerify?: 'verify' | 'insecure'
  /** 每次 code_server 都会真的向节点发一次 /repos：true 才算连得上，false 时 why 说明原因。 */
  reachable?: boolean
  /** status 是这次校验本身的失败分类：unavailable=传输层打不通，error=节点有响应但请求失败。 */
  probe?: {path?: string; ms?: number; repos?: number; status?: string}
  saved?: boolean
  pluginVersion?: string
  stats?: unknown
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function isBridgeResponse(value: unknown): value is BridgeResponse {
  if (!isRecord(value)) return false
  if (typeof value.ok !== 'boolean') return false
  if (typeof value.tool !== 'string' || !['code', 'code_server', 'code_alias'].includes(value.tool)) return false
  if (typeof value.ms !== 'number') return false
  return true
}

export function asCodeResult(value: unknown): CodeResult | null {
  return isRecord(value) ? value as CodeResult : null
}

export function optionsOf(result: CodeResult | null): CandidateOption[] {
  if (!result) return []
  const ask = result.ask
  const options = ask?.options ?? result.options
  if (!Array.isArray(options)) return []
  return options.filter(option => isRecord(option) && typeof option.value === 'string' && typeof option.label === 'string')
}

export function aliasesOf(result: CodeResult | null): CodeAliasRow[] {
  if (!result || !Array.isArray(result.aliases)) return []
  return result.aliases.filter((row): row is CodeAliasRow => isRecord(row) && typeof row.name === 'string')
}

export function statusText(status: string | undefined): string {
  switch (status) {
    case 'ready': return '已就绪'
    case 'ok': return '成功'
    case 'indexing': return '索引中'
    case 'need_repo': return '等待选择仓库'
    case 'need_branch': return '等待确认分支'
    case 'unknown': return '证据不完整'
    case 'invalid': return '参数无效'
    case 'expired': return '引用已过期'
    case 'not_found': return '未找到'
    case 'denied': return '未获授权'
    case 'unavailable': return '节点不可达'
    case 'error': return '执行失败'
    case 'aborted': return '已取消'
    default: return status || '等待调用'
  }
}

export function statusTone(status: string | undefined): 'neutral' | 'good' | 'warn' | 'bad' {
  if (status === 'ready' || status === 'ok') return 'good'
  if (status === 'indexing' || status === 'need_repo' || status === 'need_branch') return 'warn'
  if (status === 'invalid' || status === 'expired' || status === 'not_found' || status === 'denied' || status === 'unavailable' || status === 'error' || status === 'aborted' || status === 'unknown') return 'bad'
  return 'neutral'
}

export function shortHash(commit: string | undefined): string {
  return commit ? commit.slice(0, 8) : ''
}

/**
 * TLS 模式回显只有两个词。把它当布尔会把 `'insecure'` 判成真，页面就会在
 * 默认不校验证书的节点上显示「校验证书」——安全可见性比不显示更糟。
 */
export function tlsText(value: unknown): string | undefined {
  if (value === 'verify') return '校验证书'
  if (value === 'insecure') return '不校验证书'
  return undefined
}

export function joinTarget(repo: CodeRepo | undefined, branch: string | undefined): string {
  if (!repo?.name && !branch) return '未选择目标'
  return `${repo?.name ?? '仓库'} / ${branch ?? '未选分支'}`
}

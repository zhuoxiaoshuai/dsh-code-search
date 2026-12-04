import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { throwIfAborted } from './diagnostics.ts'

const run = promisify(execFile)
const GIT_TIMEOUT_MS = 1500
const MAX_BUFFER = 64 * 1024
const MAX_BRANCHES = 200

export type LocalGit = {gitUrl: string; branch?: string; branches: string[]}
export type GitRunner = (cwd: string, args: string[], signal?: AbortSignal) => Promise<string | undefined>
/** 调用方可以给现成结果，也可以给惰性读取；后者让未命中的分支不必付 git 进程的账。 */
export type LocalGitSource = LocalGit | ((signal?: AbortSignal) => Promise<LocalGit | undefined>)

/** 失败、超时、非 git 目录都返回 undefined；本地 git 只做名称加速，不能影响主流程。 */
const runGit: GitRunner = async (cwd, args, signal) => {
  try {
    throwIfAborted(signal)
    const {stdout} = await run('git', ['-C', cwd, ...args], {timeout: GIT_TIMEOUT_MS, windowsHide: true, maxBuffer: MAX_BUFFER, signal})
    throwIfAborted(signal)
    const value = stdout.trim()
    return value || undefined
  } catch {
    return undefined
  }
}

export async function readLocalGit(cwd: string, git: GitRunner = runGit, signal?: AbortSignal): Promise<LocalGit | undefined> {
  throwIfAborted(signal)
  if (!cwd) return undefined
  // 三个命令互不依赖，并行执行，最坏也只等一个 1.5 秒。
  const [gitUrl, branch, raw] = await Promise.all([
    git(cwd, ['remote', 'get-url', 'origin'], signal),
    git(cwd, ['symbolic-ref', '--short', '-q', 'HEAD'], signal),
    git(cwd, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'], signal),
  ])
  throwIfAborted(signal)
  const origin = gitUrl?.trim()
  if (!origin) return undefined
  const current = branch?.trim()
  const branches = raw?.trim()
    ? raw.trim().split(/\r?\n/).map(name => name.trim()).filter(Boolean).slice(0, MAX_BRANCHES)
    : []
  return {gitUrl: origin, ...(current ? {branch: current} : {}), branches}
}

const CACHE_TTL_MS = 30_000
const CACHE_LIMIT = 64

/**
 * 本地 git 探测是三条 git 进程（Windows 上约 350ms），远贵于它省下的那一次分支查询。
 * 同一工作目录在 TTL 内复用结果；期间分支或远端变了最多滞后一个 TTL，而且失配时
 * 调用方仍会退回远程流程，所以旧值只会让加速不生效，不会给出错误目标。
 */
export class LocalGitCache {
  private entries = new Map<string, {at: number; value?: LocalGit}>()
  private readonly ttlMs: number
  private readonly limit: number
  private readonly runner: GitRunner
  private readonly now: () => number

  constructor(ttlMs = CACHE_TTL_MS, runner: GitRunner = runGit, now: () => number = Date.now, limit = CACHE_LIMIT) {
    this.ttlMs = ttlMs
    this.runner = runner
    this.now = now
    this.limit = Number.isInteger(limit) && limit >= 1 ? limit : CACHE_LIMIT
  }

  async read(cwd: string, signal?: AbortSignal): Promise<LocalGit | undefined> {
    throwIfAborted(signal)
    if (!cwd) return undefined
    const entry = this.entries.get(cwd)
    if (entry && this.now() - entry.at < this.ttlMs) {
      // 命中即回到淘汰顺序的最新位置：多个会话目录轮换时，常用的那份先被保住。
      this.entries.delete(cwd)
      this.entries.set(cwd, entry)
      return entry.value
    }
    const value = await readLocalGit(cwd, this.runner, signal)
    this.remember(cwd, value)
    return value
  }

  private remember(cwd: string, value: LocalGit | undefined): void {
    // 先删再插：命中过的目录回到淘汰顺序的最新位置。
    this.entries.delete(cwd)
    while (this.entries.size >= this.limit) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) break
      this.entries.delete(oldest)
    }
    this.entries.set(cwd, {at: this.now(), ...(value ? {value} : {})})
  }
}

/** 把 http/ssh/scp 三种地址收成 host+path，忽略协议、账号和 .git 后缀。 */
export function normalizeGitUrl(raw: string): string {
  const value = String(raw ?? '').trim()
  if (!value) return ''
  const scp = /^[^@/\s]+@([^:/\s]+):(.+)$/.exec(value)
  const target = scp ? `ssh://${scp[1]}/${scp[2]}` : value
  try {
    const url = new URL(target)
    const host = url.hostname.toLowerCase()
    const port = url.port && !['80', '443', '22'].includes(url.port) ? `:${url.port}` : ''
    const path = url.pathname.replace(/\/+$/, '').replace(/\.git$/i, '').toLowerCase()
    return `${host}${port}${path}`
  } catch {
    return value.replace(/\/+$/, '').replace(/\.git$/i, '').toLowerCase()
  }
}

export function sameRepo(left: string, right: string): boolean {
  const a = normalizeGitUrl(left)
  return a !== '' && a === normalizeGitUrl(right)
}

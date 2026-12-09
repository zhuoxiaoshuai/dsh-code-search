import { execFile } from 'node:child_process'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { throwIfAborted } from './diagnostics.ts'

const run = promisify(execFile)
const GIT_TIMEOUT_MS = 1500
const MAX_BUFFER = 64 * 1024
const MAX_BRANCHES = 200
/** refs/heads 下最多往下走三层（feature/team/x 这种），避免异常目录被无限遍历。 */
const MAX_REF_DEPTH = 4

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
  // 先直读 `.git`（HEAD/config/refs）：约 1–3ms，且不依赖目标机装没装 git。
  // 布局不认识就返回 undefined，回退下面的三条进程，行为与历史路径一致。
  const direct = readGitMetadata(cwd)
  if (direct) return direct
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

/** 读一个文本文件；不存在或读不到都返回 undefined。 */
function readTextFile(file: string): string | undefined {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return undefined
  }
}

/** `.git` 目录；`.git` 是文件时按首行 `gitdir:` 解析（worktree / submodule）。 */
function gitDirOf(cwd: string): string | undefined {
  const marker = join(cwd, '.git')
  let stat
  try {
    stat = statSync(marker)
  } catch {
    return undefined
  }
  if (stat.isDirectory()) return marker
  if (!stat.isFile()) return undefined
  const line = (readTextFile(marker) ?? '').split(/\r?\n/, 1)[0]?.trim() ?? ''
  const target = /^gitdir:\s*(.+)$/i.exec(line)?.[1]?.trim()
  if (!target) return undefined
  return isAbsolute(target) ? target : resolve(cwd, target)
}

/** worktree 的分支与配置在主仓库（`commondir`）；普通仓库就是自己。 */
function commonDirOf(gitDir: string): string {
  const raw = (readTextFile(join(gitDir, 'commondir')) ?? '').trim()
  if (!raw) return gitDir
  return isAbsolute(raw) ? raw : resolve(gitDir, raw)
}

/** HEAD → 分支短名；detached 返回空串；读不出 HEAD 返回 undefined。 */
function headBranchOf(gitDir: string): string | undefined {
  const raw = (readTextFile(join(gitDir, 'HEAD')) ?? '').trim()
  if (!raw) return undefined
  if (raw.startsWith('ref:')) {
    const ref = raw.slice('ref:'.length).trim()
    return ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ''
  }
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(raw) ? '' : undefined
}

/** `[remote "origin"]` 的 `url`；同时兼容 `remote.origin` 写法与带引号的值。 */
function originUrlOf(dirs: string[]): string | undefined {
  for (const dir of dirs) {
    const config = readTextFile(join(dir, 'config'))
    if (!config) continue
    let section = ''
    for (const rawLine of config.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (!line || line.startsWith('#') || line.startsWith(';')) continue
      const header = /^\[([^\]]+)\]/.exec(line)
      if (header) {
        section = header[1].replace(/\s+/g, ' ').trim().toLowerCase()
        continue
      }
      if (section !== 'remote "origin"' && section !== 'remote.origin') continue
      const pair = /^([A-Za-z][A-Za-z0-9-]*)\s*=\s*(.*)$/.exec(line)
      if (!pair || pair[1].toLowerCase() !== 'url') continue
      const value = pair[2].trim().replace(/^"(.*)"$/, '$1').trim()
      if (value) return value
    }
  }
  return undefined
}

/** 递归收集 refs/heads 下的名字，带上 `a/b` 这种层级。 */
function collectBranches(dir: string, prefix: string, depth: number, out: string[], seen: Set<string>): void {
  if (out.length >= MAX_BRANCHES) return
  let entries
  try {
    entries = readdirSync(dir, {withFileTypes: true})
  } catch {
    return
  }
  for (const entry of entries) {
    if (out.length >= MAX_BRANCHES) return
    if (entry.isDirectory()) {
      if (depth > 1) collectBranches(join(dir, entry.name), `${prefix}${entry.name}/`, depth - 1, out, seen)
      continue
    }
    if (!entry.isFile()) continue
    const name = `${prefix}${entry.name}`
    if (seen.has(name)) continue
    seen.add(name)
    out.push(name)
  }
}

/** 只在打包后存在分支时补齐：`packed-refs` 每行 `<sha> refs/heads/x`。 */
function packedBranches(dir: string): string[] {
  const raw = readTextFile(join(dir, 'packed-refs'))
  if (!raw) return []
  const names: string[] = []
  for (const line of raw.split(/\r?\n/)) {
    const match = /^(?:[0-9a-f]{40}|[0-9a-f]{64})\s+refs\/heads\/(.+)$/i.exec(line.trim())
    if (match) names.push(match[1])
  }
  return names
}

/**
 * 直读本地仓库元数据：HEAD、origin、refs/heads + packed-refs。
 *
 * 只做「名称加速」：任何布局不认识（没有 `.git`、没有 origin、HEAD 读不出）
 * 都返回 undefined，交给调用方回退 git 进程，绝不猜目标。
 */
export function readGitMetadata(cwd: string): LocalGit | undefined {
  try {
    const gitDir = gitDirOf(cwd)
    if (!gitDir) return undefined
    const common = commonDirOf(gitDir)
    const gitUrl = originUrlOf([gitDir, common])
    if (!gitUrl) return undefined
    const head = headBranchOf(gitDir)
    if (head === undefined) return undefined
    const names: string[] = []
    const seen = new Set<string>()
    collectBranches(join(common, 'refs', 'heads'), '', MAX_REF_DEPTH, names, seen)
    for (const name of packedBranches(common)) {
      if (names.length >= MAX_BRANCHES) break
      if (seen.has(name)) continue
      seen.add(name)
      names.push(name)
    }
    return {gitUrl, ...(head ? {branch: head} : {}), branches: names.slice(0, MAX_BRANCHES)}
  } catch {
    return undefined
  }
}

/** 生产默认值；契约测试会钉住它，避免悄悄改回短 TTL。 */
export const LOCAL_GIT_CACHE_TTL_MS = 300_000
const CACHE_LIMIT = 64

/**
 * 本地 git 探测原先是三条 git 进程（Windows 上约 350–445ms），远贵于它省下的那一次分支查询。
 * 同一工作目录在 TTL 内复用结果；期间分支或远端变了最多滞后一个 TTL，而且失配时
 * 调用方仍会退回远程流程，所以旧值只会让加速不生效，不会给出错误目标——TTL 因此取 5 分钟，
 * 避免活跃会话里每 30 秒重复付一次探测。
 */
export class LocalGitCache {
  private entries = new Map<string, {at: number; value?: LocalGit}>()
  private readonly ttlMs: number
  private readonly limit: number
  private readonly runner: GitRunner
  private readonly now: () => number

  constructor(ttlMs = LOCAL_GIT_CACHE_TTL_MS, runner: GitRunner = runGit, now: () => number = Date.now, limit = CACHE_LIMIT) {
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

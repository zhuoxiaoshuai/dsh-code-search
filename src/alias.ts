import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeJsonAtomic } from './atomic-file.ts'
import { normalizeBranchInput } from './branch-name.ts'
import { DiagnosticError, diagnostic } from './diagnostics.ts'
import { dshHome } from './node-address.ts'

export type CodeAlias = {name: string; repoId: string; gitUrl: string; branch?: string}

export const aliasNameLimit = 80
export const aliasLimit = 200

export function aliasFile(home = dshHome()): string {
  return join(home, 'code-search', 'aliases.json')
}

export function normalizeAliasName(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').toLowerCase()
}

export function normalizeAliasBranch(raw: string): string {
  const branch = raw.trim()
  if (!branch) return ''
  return normalizeBranchInput(branch)
}

function invalid(): never {
  throw new DiagnosticError(diagnostic('ALIAS_INVALID', 'ALIAS_INVALID', 'config'))
}

function unreadable(): never {
  throw new DiagnosticError(diagnostic('CONFIG_READ_FAILED', 'CONFIG_READ_FAILED', 'config'))
}

function unwritable(): never {
  throw new DiagnosticError(diagnostic('CONFIG_WRITE_FAILED', 'CONFIG_WRITE_FAILED', 'config'))
}

export function validBranch(branch: string): boolean {
  if (!branch.startsWith('refs/heads/')) return false
  const name = branch.slice('refs/heads/'.length)
  if (!name || name === 'HEAD' || name.endsWith('.') || name.includes('..') || name.includes('@{')) return false
  if (/[ ,~^:?*\[\\\t\r\n\0]/.test(name)) return false
  return name.split('/').every(part => part.length > 0 && !part.startsWith('.') && !part.endsWith('.lock'))
}

function validGitUrl(raw: string): boolean {
  let url: URL
  try { url = new URL(raw) } catch { return false }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  if (url.username || url.password || url.search || url.hash) return false
  if (!url.pathname || url.pathname === '/') return false
  const scheme = raw.indexOf('//')
  return scheme > 0 && !/[\\\u0000\r\n]/.test(raw) && !raw.includes('//', scheme + 2)
}

function validRepoId(raw: string): boolean {
  return /^[a-f0-9]{64}$/.test(raw)
}

function stringArg(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') invalid()
  return value
}

function flag(value: unknown): boolean | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') invalid()
  return value
}

function interpret(value: unknown): CodeAlias | undefined {
  if (!value || typeof value !== 'object') return
  const row = value as Record<string, unknown>
  if (typeof row.name !== 'string' || typeof row.repoId !== 'string' || typeof row.gitUrl !== 'string') return
  if (row.branch !== undefined && typeof row.branch !== 'string') return
  const name = normalizeAliasName(row.name)
  const repoId = row.repoId.trim().toLowerCase()
  const gitUrl = row.gitUrl.trim()
  if (!name || name.length > aliasNameLimit || /[\u0000-\u001f]/.test(name) || !validRepoId(repoId) || !validGitUrl(gitUrl)) return
  if (row.branch === undefined || !row.branch.trim()) return {name, repoId, gitUrl}
  const branch = normalizeAliasBranch(row.branch)
  if (!validBranch(branch)) return
  return {name, repoId, gitUrl, branch}
}

function ordered(aliases: CodeAlias[]): CodeAlias[] {
  return [...aliases].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
}

/**
 * 读别名表：坏条目逐条跳过并计数，好条目照常可用。
 *
 * 只要有一条无法识别，写入路径就拒绝落盘（`unreadable`），避免把用户文件
 * 里没读懂的行顺手删掉；读取与查询不受影响，`skipped` 回给调用于是可见。
 */
function readBook(home: string): {aliases: CodeAlias[]; skipped: number} {
  let raw: string
  try {
    raw = readFileSync(aliasFile(home), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {aliases: [], skipped: 0}
    unreadable()
  }
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { unreadable() }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as {aliases?: unknown}).aliases)) unreadable()
  const book: CodeAlias[] = []
  const seen = new Set<string>()
  let skipped = 0
  for (const item of (parsed as {aliases: unknown[]}).aliases) {
    const alias = interpret(item)
    if (!alias || seen.has(alias.name)) {
      skipped += 1
      continue
    }
    seen.add(alias.name)
    book.push(alias)
  }
  return {aliases: book, skipped}
}

function writeBook(home: string, aliases: CodeAlias[]): void {
  try {
    writeJsonAtomic(aliasFile(home), {aliases: ordered(aliases)})
  } catch (error) {
    if (error instanceof DiagnosticError) throw error
    unwritable()
  }
}

function sameTarget(left: CodeAlias, right: CodeAlias): boolean {
  return left.repoId === right.repoId && left.gitUrl === right.gitUrl && left.branch === right.branch
}

function targetFrom(name: string, repoRaw: string, urlRaw: string, branchRaw: string | undefined): CodeAlias {
  const repoId = repoRaw.trim().toLowerCase()
  const gitUrl = urlRaw.trim()
  if (!validRepoId(repoId) || !validGitUrl(gitUrl)) invalid()
  if (branchRaw === undefined || !branchRaw.trim()) return {name, repoId, gitUrl}
  const branch = normalizeAliasBranch(branchRaw)
  if (!validBranch(branch)) invalid()
  return {name, repoId, gitUrl, branch}
}

export function dispatchAlias(args: Record<string, unknown> = {}, home = dshHome()): Record<string, unknown> {
  const nameRaw = stringArg(args.name)
  const repoRaw = stringArg(args.repoId)
  const urlRaw = stringArg(args.gitUrl)
  const branchRaw = stringArg(args.branch)
  const replace = flag(args.replace)
  const remove = flag(args.remove)
  const saving = repoRaw !== undefined || urlRaw !== undefined || branchRaw !== undefined || replace !== undefined
  if (remove === true && saving) invalid()
  if (nameRaw === undefined && remove !== true && !saving) {
    const book = readBook(home)
    return {aliases: ordered(book.aliases), ...(book.skipped > 0 ? {skipped: book.skipped} : {})}
  }
  if (nameRaw === undefined) invalid()
  const name = normalizeAliasName(nameRaw)
  if (!name || name.length > aliasNameLimit || /[\u0000-\u001f]/.test(name)) invalid()
  const book = readBook(home)
  const index = book.aliases.findIndex(item => item.name === name)
  if (remove === true) {
    // 有没读懂的行时先不写：删除会顺手把那些行一起覆盖掉。
    if (book.skipped > 0) unreadable()
    if (index < 0) return {removed: false, name}
    book.aliases.splice(index, 1)
    writeBook(home, book.aliases)
    return {removed: true, name}
  }
  if (!saving) return index < 0 ? {found: false, name} : {found: true, ...book.aliases[index]}
  if (repoRaw === undefined || urlRaw === undefined) invalid()
  // 写入路径同样拒绝在有坏条目时覆盖原文件，改好或删除后再记新别名。
  if (book.skipped > 0) unreadable()
  const next = targetFrom(name, repoRaw, urlRaw, branchRaw)
  if (index >= 0 && !sameTarget(book.aliases[index], next) && replace !== true) return {conflict: true, ...book.aliases[index]}
  if (index < 0 && book.aliases.length >= aliasLimit) throw new DiagnosticError(diagnostic('ALIAS_LIMIT', 'ALIAS_LIMIT', 'config'))
  if (index >= 0) book.aliases[index] = next
  else book.aliases.push(next)
  writeBook(home, book.aliases)
  return next
}

/** 别名只是加速项：文件损坏或读不到时降级为空，不能阻断正常的仓库定位。 */
export function defaultAliases(): CodeAlias[] {
  try {
    const result = dispatchAlias({})
    return Array.isArray(result.aliases) ? result.aliases as CodeAlias[] : []
  } catch {
    return []
  }
}

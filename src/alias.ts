import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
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
  if (!branch || branch.startsWith('refs/heads/')) return branch
  return `refs/heads/${branch}`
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

function text(value: unknown): string | undefined {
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

function readBook(home: string): CodeAlias[] {
  let raw: string
  try {
    raw = readFileSync(aliasFile(home), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    unreadable()
  }
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { unreadable() }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as {aliases?: unknown}).aliases)) unreadable()
  const book: CodeAlias[] = []
  const seen = new Set<string>()
  for (const item of (parsed as {aliases: unknown[]}).aliases) {
    const alias = interpret(item)
    if (!alias || seen.has(alias.name)) unreadable()
    seen.add(alias.name)
    book.push(alias)
  }
  return book
}

function writeBook(home: string, aliases: CodeAlias[]): void {
  try {
    mkdirSync(join(home, 'code-search'), {recursive: true})
    writeFileSync(aliasFile(home), `${JSON.stringify({aliases: ordered(aliases)}, null, 2)}\n`, 'utf8')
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
  const nameRaw = text(args.name)
  const repoRaw = text(args.repoId)
  const urlRaw = text(args.gitUrl)
  const branchRaw = text(args.branch)
  const replace = flag(args.replace)
  const remove = flag(args.remove)
  const saving = repoRaw !== undefined || urlRaw !== undefined || branchRaw !== undefined || replace !== undefined
  if (remove === true && saving) invalid()
  if (nameRaw === undefined && remove !== true && !saving) return {aliases: ordered(readBook(home))}
  if (nameRaw === undefined) invalid()
  const name = normalizeAliasName(nameRaw)
  if (!name || name.length > aliasNameLimit || /[\u0000-\u001f]/.test(name)) invalid()
  const book = readBook(home)
  const index = book.findIndex(item => item.name === name)
  if (remove === true) {
    if (index < 0) return {removed: false, name}
    book.splice(index, 1)
    writeBook(home, book)
    return {removed: true, name}
  }
  if (!saving) return index < 0 ? {found: false, name} : {found: true, ...book[index]}
  if (repoRaw === undefined || urlRaw === undefined) invalid()
  const next = targetFrom(name, repoRaw, urlRaw, branchRaw)
  if (index >= 0 && !sameTarget(book[index], next) && replace !== true) return {conflict: true, ...book[index]}
  if (index < 0 && book.length >= aliasLimit) throw new DiagnosticError(diagnostic('ALIAS_LIMIT', 'ALIAS_LIMIT', 'config'))
  if (index >= 0) book[index] = next
  else book.push(next)
  writeBook(home, book)
  return next
}

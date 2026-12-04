import { existsSync, readFileSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeJsonAtomic } from './atomic-file.ts'
import { canonicalizeNodeUrl } from './gateway-url.ts'

export type NodeAddress = {nodeUrl: string}

/** 向上查找 `profiles` 目录的最大层数，避免异常路径下无限回溯。 */
const MAX_PROFILE_LOOKUP_DEPTH = 12

/**
 * 从插件模块路径反推宿主 home（`.../profiles/<name>/...` → `profiles` 的父目录）。
 * 与 dsh-database / dsh-remote-exec 保持同一套解析约定。
 */
export function homeFromModuleUrl(moduleUrl: string): string | undefined {
  let current: string
  try {
    current = dirname(fileURLToPath(moduleUrl))
  } catch {
    return undefined
  }
  for (let depth = 0; depth < MAX_PROFILE_LOOKUP_DEPTH; depth += 1) {
    const parent = dirname(current)
    if (parent === current) return undefined
    if (basename(parent) === 'profiles') return dirname(parent)
    current = parent
  }
  return undefined
}

/**
 * 解析宿主 home：DSH_HOME → 插件所在 profile 反推 → Desktop 旧 APPDATA 布局 → ~/.dsh。
 * 反推优先于 APPDATA，避免 Desktop 换 profile 后节点地址读不到。
 */
export function dshHome(env: NodeJS.ProcessEnv = process.env, moduleUrl: string = import.meta.url): string {
  const configured = env.DSH_HOME?.trim()
  if (configured) return expandHome(configured)
  const fromProfile = homeFromModuleUrl(moduleUrl)
  if (fromProfile) return fromProfile
  const appdata = env.APPDATA?.trim()
  if (appdata) {
    const desktop = join(appdata, 'dsh-desktop', 'harness')
    if (existsSync(desktop)) return desktop
  }
  return join(homedir(), '.dsh')
}

/** 展开 `~` / `~/x` / `~\x`，其余按当前工作目录解析为绝对路径。 */
function expandHome(value: string): string {
  if (value === '~') return homedir()
  if (value.startsWith('~/') || value.startsWith('~\\')) return join(homedir(), value.slice(2))
  return resolve(value)
}

export function nodeAddressFile(home = dshHome()): string {
  return join(home, 'code-search', 'node.json')
}

export function loadNodeAddress(home = dshHome()): NodeAddress | undefined {
  try {
    const parsed = JSON.parse(readFileSync(nodeAddressFile(home), 'utf8')) as {nodeUrl?: unknown}
    if (typeof parsed.nodeUrl !== 'string' || !parsed.nodeUrl.trim()) return
    return {nodeUrl: canonicalizeNodeUrl(parsed.nodeUrl)}
  } catch {
    return
  }
}

export function saveNodeAddress(address: NodeAddress, home = dshHome()): NodeAddress {
  const nodeUrl = canonicalizeNodeUrl(address.nodeUrl)
  writeJsonAtomic(nodeAddressFile(home), {nodeUrl})
  return {nodeUrl}
}

/** 清除已保存地址（`code_server reset:true` 用）。文件本来不存在也算成功。 */
export function clearNodeAddress(home = dshHome()): void {
  try {
    rmSync(nodeAddressFile(home), {force: true})
  } catch (error) {
    // 只吞「不存在」；权限等真实失败要让调用方看到，否则会以为已经清掉。
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

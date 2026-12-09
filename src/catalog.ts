/**
 * 节点目录读取：`/repos`、`/branches`、全量列表与本地查找。
 *
 * 从 Resolver 里拆出来：缓存键、可恢复错误的折叠、回包解析都在这里，
 * Resolver 只关心「确认哪一步、发哪张卡」。
 */
import type { CatalogCache } from './catalog-cache.ts'
import { DiagnosticError, throwIfAborted } from './diagnostics.ts'
import { readBranchPage, readRepoCandidates, readRepoEntries, type BranchPage } from './protocol.ts'
import type { RankedRepo, RepoEntry } from './resolve.ts'

export type NodeCall = (path: string, input: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>

/**
 * 只有「连节点都没到」才不能换接口重试。注意别直接套 status.ts 的
 * TRANSPORT_REASONS：它面向对外 status，把 DEPENDENCY_UNAVAILABLE / ZOEKT_UNAVAILABLE
 * 也算成 unavailable；那两种是节点有响应、只是依赖坏了，仍可回退全量列表。
 */
const UNRECOVERABLE = new Set([
  'TIMEOUT', 'CONNECTION_REFUSED', 'CONNECTION_RESET', 'NETWORK_UNREACHABLE', 'DNS_FAILED', 'ABORTED',
  'TLS_UNTRUSTED', 'TLS_EXPIRED', 'TLS_HOSTNAME', 'TLS_FAILED', 'TLS_CA_UNAVAILABLE',
  // 预算用完时再换一个接口只是多花时间，不能折叠成「接口没数据」。
  'BUDGET_EXHAUSTED',
])

function isRecoverable(error: unknown): boolean {
  return error instanceof DiagnosticError && !UNRECOVERABLE.has(error.diagnostic.reason)
}

export class Catalog {
  private callNode: NodeCall
  /** 生产装配才开：单测依赖精确的节点调用顺序，默认不缓存。 */
  private cache?: CatalogCache

  constructor(callNode: NodeCall, cache?: CatalogCache) {
    this.callNode = callNode
    this.cache = cache
  }

  /** 模糊查询：老节点缺 keyword 或回包不可解析时返回 undefined，由调用方回退全量。 */
  async repos(keyword: string, signal?: AbortSignal): Promise<RankedRepo[] | undefined> {
    const load = async () => {
      try {
        return readRepoCandidates(await this.callNode('/repos', {keyword}, signal))
      } catch (error) {
        if (!isRecoverable(error)) throw error
        return undefined
      }
    }
    throwIfAborted(signal)
    return this.cache ? this.cache.get(`repos:${keyword}`, load) : load()
  }

  /** 分支查询：同样把可恢复错误折成 undefined，缺数据时回落到仓库自带分支。 */
  async branches(
    repo: {repoId: string; gitUrl: string},
    keyword: string,
    page?: number,
    pageSize?: number,
    signal?: AbortSignal,
  ): Promise<BranchPage | undefined> {
    const input: Record<string, unknown> = {repoId: repo.repoId, gitUrl: repo.gitUrl, keyword}
    if (page !== undefined) input.page = page
    if (pageSize !== undefined) input.pageSize = pageSize
    const load = async () => {
      try {
        return readBranchPage(await this.callNode('/branches', input, signal), keyword)
      } catch (error) {
        if (!isRecoverable(error)) throw error
        return undefined
      }
    }
    throwIfAborted(signal)
    return this.cache
      ? this.cache.get(`branches:${repo.repoId}:${keyword}:${page ?? ''}:${pageSize ?? ''}`, load)
      : load()
  }

  /** 全量仓库列表：回包不可解析时按空列表处理，交给上层给 not_found。 */
  async list(signal?: AbortSignal): Promise<RepoEntry[]> {
    const load = async () => readRepoEntries(await this.callNode('/repos', {}, signal)) ?? []
    throwIfAborted(signal)
    const repos = this.cache ? await this.cache.get('list', load) : await load()
    return repos ?? []
  }

  async find(target: {repoId: string; gitUrl: string}, signal?: AbortSignal): Promise<RepoEntry | undefined> {
    return (await this.list(signal)).find(repo => repo.repoId === target.repoId && repo.gitUrl === target.gitUrl)
  }
}

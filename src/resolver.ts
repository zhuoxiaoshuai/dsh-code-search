/**
 * 仓库/分支确认状态机的门面：参数校验与 stage 分派。
 *
 * 具体流程分在 repo-stage / branch-stage / branch-page 三个模块，
 * 节点读取与缓存归 catalog，回包解析归 protocol；这里只保证
 * 「没有走完确认就拿不到检索目标」这一条对外不变量。
 */
import type { CodeAlias } from './alias.ts'
import type { CatalogCache } from './catalog-cache.ts'
import { Catalog, type NodeCall } from './catalog.ts'
import { throwIfAborted } from './diagnostics.ts'
import { ResolutionStore } from './resolve.ts'
import { TicketStore } from './tickets.ts'
import { browse as browseStage, pageRepos, pickRepo, resolveText as resolveTextStage, start as startStage } from './repo-stage.ts'
import { pickBranch } from './branch-stage.ts'
import { pageBranches } from './branch-page.ts'
import {
  argError, defaultAliases, expiredResolution, invalidResolve, MAX_INTENT_LENGTH, pageNumber, text,
} from './server-api.ts'
import type { Stages } from './stage.ts'

/** 卡片编号格式：只接受插件自己发出的 `r_` 加 12 位十六进制。 */
const RESOLUTION_ID_PATTERN = /^r_[0-9a-f]{12}$/

export class Resolver {
  readonly tickets = new TicketStore()
  private resolutions = new ResolutionStore()
  private stages: Stages

  constructor(callNode: NodeCall, listAliases: () => CodeAlias[] = defaultAliases, cache?: CatalogCache) {
    this.stages = {
      catalog: new Catalog(callNode, cache),
      resolutions: this.resolutions,
      tickets: this.tickets,
      listAliases,
    }
  }

  async resolve(
    args: Record<string, unknown>,
    localGit?: import('./local-git.ts').LocalGitSource,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    throwIfAborted(signal)
    if (args.resolutionId !== undefined && typeof args.resolutionId !== 'string') {
      argError('resolutionId', '原样回传 code 返回的字符串编号', args.resolutionId)
    }
    if (args.intent !== undefined && typeof args.intent !== 'string') {
      argError('repo', '字符串形式的仓库名或用户口语', args.intent)
    }
    const id = text(args.resolutionId)?.trim()
    if (id) {
      if (!RESOLUTION_ID_PATTERN.test(id)) {
        argError('resolutionId', '原样回传 code 返回的 resolutionId（r_ 加 12 位十六进制）', id)
      }
      return this.continue(id, args, signal)
    }
    const intent = text(args.intent)?.trim()
    if (!intent) argError('repo', '仓库名或口语，例如 nl_onilon；继续定位请传 resolutionId', args.intent)
    if (intent.length > MAX_INTENT_LENGTH) argError('repo', `不超过 ${MAX_INTENT_LENGTH} 个字符`, intent)
    return startStage(this.stages, intent, text(args.branchName)?.trim() || undefined, localGit, signal)
  }

  /** 调用方没给仓库名时，直接列出已配置仓库，交给用户确认。 */
  async browse(branchHint?: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
    return browseStage(this.stages, branchHint, signal)
  }

  /** 原话入口：AI 只需传提炼后的仓库和分支词，插件仍然先剔除类名/包名噪音。 */
  async resolveText(raw: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
    return resolveTextStage(this.stages, raw, signal)
  }

  /**
   * 节点地址变更（换地址 / reset / 清地址）：已签发的 ticket、待确认卡片与
   * `/repos`、`/branches` 的短缓存都属于旧节点，一律作废，用户必须重新确认仓库。
   */
  resetNodeState(): void {
    this.tickets.clear()
    this.resolutions.clear()
    this.stages.catalog.reset()
  }

  private async continue(
    id: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const resolution = this.resolutions.get(id)
    if (!resolution) expiredResolution()
    const page = pageNumber(args.page)
    if (args.page !== undefined && page === undefined) argError('page', '从 1 开始的整数', args.page)
    const rawSize = args.pageSize
    if (rawSize !== undefined && (typeof rawSize !== 'number' || !Number.isInteger(rawSize) || rawSize < 1)) {
      argError('pageSize', '1 以上的整数', rawSize)
    }
    if (page !== undefined) {
      if (resolution.stage === 'repo') return pageRepos(this.stages, id, resolution, page, args)
      return pageBranches(this.stages, id, resolution, page, args, signal)
    }
    const option = text(args.optionValue)?.trim()
    const branchName = text(args.branchName)?.trim()
    if (resolution.stage === 'repo') return pickRepo(this.stages, id, resolution, option, branchName, signal)
    if (!resolution.repo) invalidResolve()
    return pickBranch(this.stages, id, resolution, option, branchName, signal)
  }
}

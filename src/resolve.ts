/**
 * 兼容门面：模糊排序住在 `rank.ts`，待确认候选住在 `resolution-store.ts`。
 *
 * 状态机和测试仍从这里 import；新代码请直接依赖具体模块。
 */
export { normalizeBranchInput, shortBranch } from './branch-name.ts'
export { RESOLUTION_LIMIT, RESOLUTION_TTL_MS } from './limits.ts'
export * from './rank.ts'
export { ResolutionStore } from './resolution-store.ts'
export type { Resolution, ResolutionInput } from './resolution-store.ts'

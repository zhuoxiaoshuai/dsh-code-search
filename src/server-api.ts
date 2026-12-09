/**
 * 兼容门面：卡片、参数、文案分别住在 `cards.ts` / `args.ts` / `phrases.ts`。
 *
 * 状态机与测试仍从这里 import，避免一次拆分把改动摊到十来个文件；
 * 新代码请直接依赖具体模块。
 */
export { text } from './values.ts'
export {
  BRANCH_PAGE_DEFAULT, BRANCH_PAGE_MAX, INTENT_LABEL_LIMIT, MAX_INTENT_LENGTH, REPO_PAGE_DEFAULT, REPO_PAGE_MAX,
} from './limits.ts'
export { defaultAliases } from './alias.ts'
export {
  argError, expiredResolution, invalidResolve, pageNumber, pageSizeOf, repoPageSizeOf, selectionIndex,
} from './args.ts'
export type { AskOption, BranchPageInfo, BranchPageMeta } from './args.ts'
export {
  branchOptions, localCheckoutOf, repoEntryToRanked, repoOptions, toRankedBranch, toRepoBranch,
} from './cards.ts'
export { branchAsk, branchTokens, notFound, repoAsk, stripCodeNoise } from './phrases.ts'

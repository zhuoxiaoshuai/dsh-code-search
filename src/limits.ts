/**
 * 会话内缓存的 TTL 与容量上限，统一成一张表。
 *
 * 定义散落在各模块里会导致「ticket 2 小时、ref 30 分钟、页令牌 10 分钟」这种
 * 谁也说不清的依据；这里按「用户还可能用到什么」排一遍，模块只做 re-export。
 */

/** 已确认目标：一次会话内可能反复检索，保留 2 小时。 */
export const TICKET_TTL_MS = 2 * 60 * 60 * 1000
export const TICKET_LIMIT = 200

/** 命中引用：打开源码通常发生在检索后几分钟内，30 分钟够用。 */
export const RESULT_TTL_MS = 30 * 60 * 1000
export const RESULT_LIMIT = 500

/** 续页令牌：翻页是连续动作，超过 10 分钟基本已经换话题。 */
export const PAGE_TTL_MS = 10 * 60 * 1000
export const PAGE_LIMIT = 50
export const PAGE_SIZE = 20

/** 待确认卡片：一次确认通常在一轮内完成，10 分钟足够，过期即要求重新定位。 */
export const RESOLUTION_TTL_MS = 10 * 60 * 1000
export const RESOLUTION_LIMIT = 100

/** 索引未就绪时让模型等待的间隔；文案与 `retryAfterMs` 都从这里派生。 */
export const INDEX_RETRY_MS = 60_000

/** 卡片暂存与 ticket 映射共用；太小会丢并行任务，太大没有意义。 */
export const SESSION_ENTRY_LIMIT = 64
/** 进程内最多保留多少个会话上下文。 */
export const SESSION_LIMIT = 256

/** 节点返回的预览长度上限；再长也不进模型上下文。 */
export const PREVIEW_LIMIT = 240

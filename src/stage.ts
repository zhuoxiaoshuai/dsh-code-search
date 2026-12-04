import type { CodeAlias } from './alias.ts'
import type { Catalog } from './catalog.ts'
import type { ResolutionStore } from './resolve.ts'
import type { TicketStore } from './tickets.ts'

/** 定位状态机共享的依赖：节点目录、两个存储、别名来源。 */
export type Stages = {
  catalog: Catalog
  resolutions: ResolutionStore
  tickets: TicketStore
  listAliases: () => CodeAlias[]
}

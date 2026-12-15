import { randomBytes } from 'node:crypto'
import {TICKET_LIMIT, TICKET_TTL_MS} from './limits.ts'
import {TtlMap} from './ttl-map.ts'

export {TICKET_LIMIT, TICKET_TTL_MS}

export type TicketRecord = {repoId: string; gitUrl: string; branch: string}

/**
 * 一次用户确认对应一张票：无票不能检索。
 * 进程内保存，带 TTL 和容量上限，避免长期运行后无限增长。
 */
export class TicketStore {
  private entries: TtlMap<TicketRecord>

  constructor(ttlMs = TICKET_TTL_MS, limit = TICKET_LIMIT, now: () => number = Date.now) {
    this.entries = new TtlMap(ttlMs, limit, now)
  }

  issue(record: TicketRecord): string {
    const ticket = `t_${randomBytes(10).toString('hex')}`
    this.entries.put(ticket, {...record})
    return ticket
  }

  read(ticket: unknown): TicketRecord | undefined {
    if (typeof ticket !== 'string' || !ticket) return undefined
    const record = this.entries.get(ticket)
    return record ? {...record} : undefined
  }

  /** 节点地址变更后旧票据一律作废：它们指向旧节点的仓库。 */
  clear(): void {
    this.entries.clear()
  }

  size(): number {
    return this.entries.size()
  }
}

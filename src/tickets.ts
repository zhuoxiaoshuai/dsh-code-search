import { randomBytes } from 'node:crypto'

export const TICKET_TTL_MS = 2 * 60 * 60 * 1000
export const TICKET_LIMIT = 200

export type TicketRecord = {repoId: string; gitUrl: string; branch: string}

/**
 * 一次用户确认对应一张票：无票不能检索。
 * 进程内保存，带 TTL 和容量上限，避免长期运行后无限增长。
 */
export class TicketStore {
  private entries = new Map<string, {record: TicketRecord; expiresAt: number}>()
  private ttlMs: number
  private limit: number
  private now: () => number

  constructor(ttlMs = TICKET_TTL_MS, limit = TICKET_LIMIT, now: () => number = Date.now) {
    this.ttlMs = ttlMs
    this.limit = limit
    this.now = now
  }

  issue(record: TicketRecord): string {
    this.sweep()
    while (this.entries.size >= this.limit) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) break
      this.entries.delete(oldest)
    }
    const ticket = `t_${randomBytes(10).toString('hex')}`
    this.entries.set(ticket, {record: {...record}, expiresAt: this.now() + this.ttlMs})
    return ticket
  }

  read(ticket: unknown): TicketRecord | undefined {
    if (typeof ticket !== 'string' || !ticket) return undefined
    const entry = this.entries.get(ticket)
    if (!entry) return undefined
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(ticket)
      return undefined
    }
    return {...entry.record}
  }

  size(): number {
    this.sweep()
    return this.entries.size
  }

  private sweep(): void {
    for (const [ticket, entry] of this.entries) {
      if (entry.expiresAt <= this.now()) this.entries.delete(ticket)
    }
  }
}

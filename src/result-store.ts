import { randomBytes } from 'node:crypto'
import {RESULT_LIMIT, RESULT_TTL_MS} from './limits.ts'
import {TtlMap} from './ttl-map.ts'

export {RESULT_LIMIT, RESULT_TTL_MS}

/** 一次命中的定位信息：ref 打开源码时不再让模型回传 commit、path。 */
export type ResultRecord = {
  repoId: string
  gitUrl: string
  branch: string
  commit: string
  path: string
  line: number
  /** 命中所属任务；后续用 ref 打开时沿用，避免证据被拆到新任务。 */
  taskId: string
}

/** 搜索结果按引用缓存，带 TTL 和容量上限，避免长期运行后无限增长。 */
export class ResultStore {
  private entries: TtlMap<ResultRecord>

  constructor(ttlMs = RESULT_TTL_MS, limit = RESULT_LIMIT, now: () => number = Date.now) {
    this.entries = new TtlMap(ttlMs, limit, now)
  }

  put(record: ResultRecord): string {
    const ref = `f_${randomBytes(4).toString('hex')}`
    this.entries.put(ref, {...record})
    return ref
  }

  read(ref: unknown): ResultRecord | undefined {
    if (typeof ref !== 'string' || !ref) return undefined
    const record = this.entries.get(ref)
    return record ? {...record} : undefined
  }

  /** 节点地址变更后命中引用一律作废：旧 ref 指向旧节点的仓库与提交。 */
  clear(): void {
    this.entries.clear()
  }

  size(): number {
    return this.entries.size()
  }
}

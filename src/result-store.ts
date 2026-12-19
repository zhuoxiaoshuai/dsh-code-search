import { randomBytes } from 'node:crypto'
import {RESULT_LIMIT, RESULT_TTL_MS} from './limits.ts'
import {TtlMap} from './ttl-map.ts'

export {RESULT_LIMIT, RESULT_TTL_MS}

/** 续读引用自带的不可变行窗口（含首尾，≤OPEN_MAX_LINES 行）。 */
export type LineWindow = {startLine: number; endLine: number}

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
  /** 续读记录自带窗口（字段名避开 window，包检查禁止宿主 bundle 出现 window. 痕迹）。 */
  span?: LineWindow
}

/** 搜索结果按引用缓存，带 TTL 和容量上限，避免长期运行后无限增长。 */
export class ResultStore {
  private entries: TtlMap<ResultRecord>

  constructor(ttlMs = RESULT_TTL_MS, limit = RESULT_LIMIT, now: () => number = Date.now) {
    this.entries = new TtlMap(ttlMs, limit, now)
  }

  put(record: ResultRecord): string {
    const ref = `f_${randomBytes(4).toString('hex')}`
    this.entries.put(ref, {...record, ...(record.span ? {span: {...record.span}} : {})})
    return ref
  }

  /** 发放续读引用：沿用命中记录的仓库/提交/路径/任务，只额外固定一个行窗口。 */
  putWindow(record: ResultRecord, span: LineWindow): string {
    return this.put({...record, span: {startLine: span.startLine, endLine: span.endLine}})
  }

  read(ref: unknown): ResultRecord | undefined {
    if (typeof ref !== 'string' || !ref) return undefined
    const record = this.entries.get(ref)
    return record ? {...record, ...(record.span ? {span: {...record.span}} : {})} : undefined
  }

  size(): number {
    return this.entries.size()
  }
}

/**
 * 打开链路：窗口校验、单条/批量打开，以及内容、commit、回显窗口三重校验。
 *
 * 只处理 ref 与节点 `/open`；任务编号由调用方传入，这里不读 session。
 */
import { describe } from './diagnostics.ts'
import { OPEN_CONTENT_CHARS, OPEN_LINE_CHARS, OPEN_TOTAL_CHARS } from './limits.ts'
import type { ResultRecord, ResultStore } from './result-store.ts'
import { statusOf } from './status.ts'
import { bound, positiveLine } from './values.ts'

export const OPEN_BEFORE = 20
/** 默认窗口总行数保持 100：20 行上文 + 命中行 + 79 行下文。 */
export const OPEN_LINES = 100
export const OPEN_MAX_LINES = 300
export const MAX_OPEN_REFS = 3
const DEFAULT_AFTER = OPEN_LINES - OPEN_BEFORE - 1

export type Span = {before: number; after: number}

type NodeCall = (path: string, input: Record<string, unknown>, timeoutMs?: number, signal?: AbortSignal) => Promise<Record<string, any>>

const CLIP_MARK = '…（内容已截断）'

/** 每行先按字符裁剪：压缩/单行文件不能靠行数限制兜住体积。 */
function clipLine(line: string): {text: string; clipped: boolean} {
  const chars = [...line]
  if (chars.length <= OPEN_LINE_CHARS) return {text: line, clipped: false}
  return {text: `${chars.slice(0, OPEN_LINE_CHARS).join('')}…`, clipped: true}
}

/**
 * 裁剪结果同时记下实际交付的首/末行偏移：续读引用必须从「真正展示到的行」往后/往前接，
 * 被省略的区间不能跳过去，也不能重复读。
 */
type ClippedContent = {
  content: string
  truncated: boolean
  /** 字符预算是否真的省略了行（只裁单行不算漏行）。 */
  omitted: boolean
  lineCount: number
  /** 实际展示的首行偏移（0 起）。 */
  firstOffset: number
  /** 实际展示的末行偏移（0 起）；没有展示任何行时为 -1。 */
  lastOffset: number
}

/**
 * 内容体积裁剪：默认保留窗口开头；命中行落在预算之外时改为保留命中行附近的尾部，
 * 保证「读到的上下文里一定有那一行」。行数限制仍由节点 300 行兜底，这里只管字符。
 */
function clipContent(content: string, matchedOffset: number): ClippedContent {
  let lineClipped = false
  const lines = content.split('\n').map(line => {
    const clipped = clipLine(line)
    if (clipped.clipped) lineClipped = true
    return clipped.text
  })
  const text = lines.join('\n')
  if (text.length <= OPEN_CONTENT_CHARS) {
    return {
      content: text, truncated: lineClipped, omitted: false,
      lineCount: lines.length, firstOffset: 0, lastOffset: lines.length - 1,
    }
  }
  const budget = OPEN_CONTENT_CHARS - CLIP_MARK.length - 2
  const matchedIndex = Math.min(Math.max(0, matchedOffset), Math.max(0, lines.length - 1))

  let head = ''
  let headLines = 0
  for (const line of lines) {
    const candidate = head ? `${head}\n${line}` : line
    if (candidate.length > budget) break
    head = candidate
    headLines += 1
  }
  if (matchedIndex < headLines) {
    return {
      content: `${head}\n${CLIP_MARK}`, truncated: true, omitted: true,
      lineCount: lines.length, firstOffset: 0, lastOffset: headLines - 1,
    }
  }
  let tail = ''
  let tailStart = matchedIndex
  for (let index = matchedIndex; index >= 0; index -= 1) {
    const candidate = tail ? `${lines[index]}\n${tail}` : lines[index]
    if (candidate.length > budget - 20) break
    tail = candidate
    tailStart = index
  }
  return {
    content: `…（前 ${tailStart} 行已省略）\n${tail}\n${CLIP_MARK}`, truncated: true, omitted: true,
    lineCount: lines.length, firstOffset: tailStart, lastOffset: matchedIndex,
  }
}

/** 批量总预算：剩余空间不足时只留标记，不把最后一条悄悄截成半句话。 */
function trimBatch(results: Record<string, unknown>[]): void {
  let used = 0
  for (let index = 0; index < results.length; index += 1) {
    const item = results[index]
    if (item.status !== 'ok' || typeof item.content !== 'string') continue
    const remaining = OPEN_TOTAL_CHARS - used
    if (item.content.length <= remaining) {
      used += item.content.length
      continue
    }
    if (remaining > 1_000) {
      const cut = `${item.content.slice(0, remaining - CLIP_MARK.length - 1)}\n${CLIP_MARK}`
      results[index] = {...item, content: cut, contentChars: cut.length, contentTruncated: true}
      used += cut.length
      continue
    }
    results[index] = {...item, content: '…（本批内容已达上限，未展示）', contentChars: 0, contentTruncated: true}
  }
}

export class OpenFlow {
  private callNode: NodeCall
  private results: ResultStore

  constructor(callNode: NodeCall, results: ResultStore) {
    this.callNode = callNode
    this.results = results
  }

  /** before/after 必须是整数且窗口跨度不超过节点上限。 */
  windowOf(args: Record<string, unknown>): Span | {field: string; expected: string; value: unknown} {
    const before = bound(args.before, OPEN_BEFORE, OPEN_MAX_LINES - 1)
    if (before === undefined) return {field: 'before', expected: `0-${OPEN_MAX_LINES - 1} 的整数`, value: args.before}
    const after = bound(args.after, DEFAULT_AFTER, OPEN_MAX_LINES - 1)
    if (after === undefined) return {field: 'after', expected: `0-${OPEN_MAX_LINES - 1} 的整数`, value: args.after}
    if (before + after + 1 > OPEN_MAX_LINES) {
      return {field: 'after', expected: `与 before 合计不超过 ${OPEN_MAX_LINES - 1} 行`, value: args.after}
    }
    return {before, after}
  }

  async open(ref: string, taskId: string, signal: AbortSignal | undefined, span: Span): Promise<string> {
    const entry = this.results.read(ref)
    if (!entry) return JSON.stringify({status: 'expired', ref, message: 'ref 已过期或不存在。', next: '重新传 repo 和 query 检索，再用新返回的 ref。'})
    const opened = await this.openOne(ref, entry, taskId, span, signal)
    return JSON.stringify(opened)
  }

  /** 一次打开多处：单个失败只标该条，不影响其余。 */
  async openMany(refs: string[], taskId: string, signal: AbortSignal | undefined, span: Span): Promise<string> {
    const wanted = refs.slice(0, MAX_OPEN_REFS)
    const results = await Promise.all(wanted.map(async ref => {
      const entry = this.results.read(ref)
      if (!entry) {
        return {status: 'expired', ref, why: 'ref 已过期或不存在。', next: '重新检索后取新的 ref。'}
      }
      try {
        return await this.openOne(ref, entry, taskId, span, signal)
      } catch (error) {
        if (signal?.aborted) throw error
        const d = describe(error)
        return {
          status: statusOf(d.reason),
          ref,
          path: entry.path,
          commit: entry.commit,
          why: d.message,
          requestId: d.requestId,
          ...(d.detail ? {detail: d.detail} : {}),
        }
      }
    }))
    const opened = results.filter(item => item.status === 'ok').length
    trimBatch(results)
    return JSON.stringify({
      status: opened > 0 ? 'ok' : 'unknown',
      count: results.length,
      opened,
      results,
      ...(opened > 0 ? {} : {why: '这批引用都没有可用的内容', next: '重新检索后再打开，或告知用户节点异常。'}),
    })
  }

  /**
   * 续读引用自带固定窗口（忽略 before/after）；命中引用仍按 line±before/after 计算，
   * 跨度由 windowOf 限在 300 行内。
   */
  private windowOfEntry(entry: ResultRecord, span: Span): {startLine: number; endLine: number} {
    if (entry.span) {
      const startLine = Math.max(1, entry.span.startLine)
      const endLine = Math.min(Math.max(startLine, entry.span.endLine), startLine + OPEN_MAX_LINES - 1)
      return {startLine, endLine}
    }
    const startLine = Math.max(1, entry.line - span.before)
    return {startLine, endLine: startLine + span.before + span.after}
  }

  /**
   * 按「实际交付到的行」发放相邻窗口的续读引用：
   * - 向上：只要首行之前还有行（openedStart 之前，或字符裁剪省略了头部）就有 prev；
   * - 向下：只有确定后面还有内容（字符预算省略了行，或节点回 truncated）才发 next，不猜文件末尾。
   */
  private moreOf(entry: ResultRecord, openedStart: number, clipped: ClippedContent, nodeTruncated: boolean): {next?: string; prev?: string} {
    const base: ResultRecord = {
      repoId: entry.repoId, gitUrl: entry.gitUrl, branch: entry.branch,
      commit: entry.commit, path: entry.path, line: entry.line, taskId: entry.taskId,
    }
    const firstDelivered = openedStart + clipped.firstOffset
    const lastDelivered = openedStart + clipped.lastOffset
    const more: {next?: string; prev?: string} = {}
    if (clipped.omitted || nodeTruncated) {
      const startLine = lastDelivered + 1
      more.next = this.results.putWindow(base, {startLine, endLine: startLine + OPEN_MAX_LINES - 1})
    }
    if (firstDelivered > 1) {
      const endLine = firstDelivered - 1
      more.prev = this.results.putWindow(base, {startLine: Math.max(1, endLine - OPEN_MAX_LINES + 1), endLine})
    }
    return more
  }

  /**
   * 打开一个引用：命中引用按 before/after 决定窗口，续读引用使用令牌自带窗口。
   * 内容非空、commit 与请求一致是必校验项；节点回显行号窗口时，回显窗口还要落在请求窗口内。
   * 任一不符就返回 unknown，绝不把可疑内容当固定版本证据；完全不回显的按请求窗口接受（兼容老节点）。
   */
  async openOne(ref: string, entry: ResultRecord, taskId: string, span: Span, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const {startLine, endLine} = this.windowOfEntry(entry, span)
    const data = await this.callNode('/open', {
      repoId: entry.repoId, gitUrl: entry.gitUrl, branch: entry.branch,
      commit: entry.commit, path: entry.path, startLine, endLine,
    }, undefined, signal)
    const source = entry.taskId === taskId ? {} : {sourceTaskId: entry.taskId}
    if (typeof data.content !== 'string' || data.content.length === 0) {
      if (entry.span) {
        return {
          status: 'unknown',
          ref,
          path: entry.path,
          commit: entry.commit,
          ...source,
          why: '续读窗口没有内容，可能已到文件末尾。',
          next: '不要继续续读；沿用已读内容，或重新检索取新的 ref。',
        }
      }
      return {
        status: 'unknown',
        ref,
        path: entry.path,
        commit: entry.commit,
        ...source,
        why: '节点未返回内容，无法作为固定版本证据',
        next: '重新检索并打开；节点持续无内容时告知用户。',
      }
    }
    if (typeof data.commit === 'string' && data.commit && data.commit.toLowerCase() !== entry.commit.toLowerCase()) {
      return {
        status: 'unknown',
        ref,
        path: entry.path,
        commit: entry.commit,
        ...source,
        why: '节点返回的 commit 与请求不一致，不能当作固定版本证据',
        next: '重新检索取新的 ref 再打开。',
      }
    }
    const echoedStart = positiveLine(data.startLine)
    const echoedEnd = positiveLine(data.endLine)
    const hasEchoWindow = echoedStart !== undefined && echoedEnd !== undefined
    // 回显窗口必须落在请求窗口内，否则内容可能和命中的行号无关。
    if (hasEchoWindow && (echoedStart < startLine || echoedEnd > endLine || echoedEnd < echoedStart)) {
      return {
        status: 'unknown',
        ref,
        path: entry.path,
        commit: entry.commit,
        ...source,
        why: '节点返回的行号窗口与请求不一致，无法确认上下文',
        next: '重新检索取新的 ref 再打开。',
      }
    }
    const openedStart = hasEchoWindow ? echoedStart : startLine
    const openedEnd = hasEchoWindow ? echoedEnd : endLine
    const clipped = clipContent(data.content, entry.line - openedStart)
    const more = this.moreOf(entry, openedStart, clipped, data.truncated === true)
    const hint = moreHint(more)
    return {
      status: 'ok',
      ref,
      path: entry.path,
      commit: entry.commit,
      ...source,
      startLine: openedStart,
      endLine: openedEnd,
      truncated: data.truncated === true,
      content: clipped.content,
      contentChars: clipped.content.length,
      ...(clipped.truncated ? {contentTruncated: true} : {}),
      ...(hint ? {more, next: hint} : {}),
    }
  }
}

/** 续读提示：只说明还有哪个方向的令牌，不再重复窗口规则。 */
function moreHint(more: {next?: string; prev?: string}): string | undefined {
  if (more.next && more.prev) return '续读再传 code({ref})：more.next 往后，more.prev 往前，同一 commit。'
  if (more.next) return '续读再传 code({ref: more.next})，同一 commit。'
  if (more.prev) return '续读再传 code({ref: more.prev})，同一 commit。'
  return undefined
}

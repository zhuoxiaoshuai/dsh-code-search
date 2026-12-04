/**
 * 呈现投影：code / code_server / code_alias 的回包形状各不相同，这里只挑稳定字段。
 *
 * - `presentationMeta` 随 `tool/result` 落进会话日志，回放时不必重新解析整段匹配列表。
 * - `presentCall` / `presentResult` 是声明式卡片意图，给能消费 render intent 的 presenter 用。
 *
 * 三个函数都必须纯函数、不抛异常：宿主会在流式阶段和会话回放时反复调用。
 */
import type { GenericCallView, GenericResultView, ToolResult } from '@deepseek-ai/dsh-tools'
import { statusLabel } from './status.ts'

type Receipt = Record<string, unknown>

function recordOf(value: unknown): Receipt | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Receipt : undefined
}

function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

/** `code` 的 canonical value 是 JSON 字符串；解析失败按「没有回执」处理。 */
function receiptOf(value: unknown): Receipt | undefined {
  if (typeof value !== 'string') return recordOf(value)
  try {
    return recordOf(JSON.parse(value))
  } catch { return undefined }
}

/** 待执行态卡片：code 用查询词做标题，code_server 用「设置节点」做标题。 */
export function codeCallView(args: unknown): GenericCallView | undefined {
  const record = recordOf(args)
  if (!record) return undefined
  if (typeof record.nodeUrl === 'string') {
    const target = record.nodeUrl.trim()
    return { card: 'generic', title: target ? `设置代码节点 · ${target}` : '设置代码节点地址' }
  }
  const query = stringOf(record.query)
  const repo = stringOf(record.repo)
  if (query || repo) return { card: 'generic', title: ['代码搜索', repo, query].filter(Boolean).join(' · ') }
  if (Array.isArray(record.refs) && record.refs.length) {
    return { card: 'generic', title: `打开 ${record.refs.length} 处代码` }
  }
  if (stringOf(record.cursor)) return { card: 'generic', title: '代码续页' }
  return undefined
}

/**
 * 持久化 meta：只留卡片与排查需要的稳定字段。
 *
 * 不放 matches / content：那些已经在模型可见的 render 里，重复进日志只是双倍体积。
 */
export function codeMeta(_args: unknown, value: unknown): {
  status?: string; total?: number; repo?: string; reason?: string; nodeUrl?: string
  cursor?: string; remaining?: number; refCount?: number
} {
  const receipt = receiptOf(value)
  if (!receipt) return {}
  const status = stringOf(receipt.status)
  const total = typeof receipt.total === 'number' && Number.isFinite(receipt.total) ? receipt.total : undefined
  const repo = stringOf(receipt.repo)
  const reason = stringOf(receipt.reason)
  const nodeUrl = stringOf(receipt.nodeUrl)
  const more = recordOf(receipt.more)
  const cursor = stringOf(more?.cursor)
  const remaining = typeof more?.remaining === 'number' && Number.isFinite(more.remaining) ? more.remaining : undefined
  const refCount = Array.isArray(receipt.results) ? receipt.results.length : undefined
  return {
    ...(status ? { status } : {}),
    ...(total !== undefined ? { total } : {}),
    ...(repo ? { repo } : {}),
    ...(reason ? { reason } : {}),
    ...(nodeUrl ? { nodeUrl } : {}),
    ...(cursor ? { cursor } : {}),
    ...(remaining !== undefined ? { remaining } : {}),
    ...(refCount !== undefined ? { refCount } : {}),
  }
}

/** 完成态卡片：标题写结论，正文沿用模型可见内容。 */
export function codeResultView(_args: unknown, result: ToolResult): GenericResultView | undefined {
  const meta = recordOf(result.meta)
  const status = stringOf(meta?.status)
  if (!status) return undefined
  const label = statusLabel(status)
  const total = typeof meta?.total === 'number' ? meta.total : undefined
  const repo = stringOf(meta?.repo)
  return {
    card: 'generic',
    title: [label, repo, total !== undefined ? `${total} 处` : ''].filter(Boolean).join(' · '),
    content: result.content,
  }
}

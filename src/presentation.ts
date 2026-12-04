/**
 * 呈现投影：code / code_server / code_alias 的回包形状各不相同，这里只挑稳定字段。
 *
 * - `presentationMeta` 随 `tool/result` 落进会话日志，回放时不必重新解析整段匹配列表。
 * - `presentCall` / `presentResult` 是声明式卡片意图，给能消费 render intent 的 presenter 用。
 *
 * 三个函数都必须纯函数、不抛异常：宿主会在流式阶段和会话回放时反复调用。
 */
import type { GenericCallView, GenericResultView, ToolResult } from '@deepseek-ai/dsh-tools'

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

/** 回包里的 status 是这套工具唯一的判别字段，映射成人话再上卡片。 */
const STATUS_LABELS: Record<string, string> = {
  ready: '已定位仓库',
  ok: '已打开文件',
  indexing: '索引构建中',
  need_repo: '需要选择仓库',
  need_branch: '需要选择分支',
  unknown: '未匹配到结果',
  invalid: '参数无效',
  aborted: '已取消',
  unavailable: '节点不可用',
  error: '失败',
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
  if (!query && !repo) return undefined
  return { card: 'generic', title: ['代码搜索', repo, query].filter(Boolean).join(' · ') }
}

/**
 * 持久化 meta：只留卡片与排查需要的四个字段。
 *
 * 不放 matches / content：那些已经在模型可见的 render 里，重复进日志只是双倍体积。
 */
export function codeMeta(_args: unknown, value: unknown): { status?: string; total?: number; repo?: string; reason?: string; nodeUrl?: string } {
  const receipt = receiptOf(value)
  if (!receipt) return {}
  const status = stringOf(receipt.status)
  const total = typeof receipt.total === 'number' && Number.isFinite(receipt.total) ? receipt.total : undefined
  const repo = stringOf(receipt.repo)
  const reason = stringOf(receipt.reason)
  const nodeUrl = stringOf(receipt.nodeUrl)
  return {
    ...(status ? { status } : {}),
    ...(total !== undefined ? { total } : {}),
    ...(repo ? { repo } : {}),
    ...(reason ? { reason } : {}),
    ...(nodeUrl ? { nodeUrl } : {}),
  }
}

/** 完成态卡片：标题写结论，正文沿用模型可见内容。 */
export function codeResultView(_args: unknown, result: ToolResult): GenericResultView | undefined {
  const meta = recordOf(result.meta)
  const status = stringOf(meta?.status)
  if (!status) return undefined
  const label = STATUS_LABELS[status] ?? status
  const total = typeof meta?.total === 'number' ? meta.total : undefined
  const repo = stringOf(meta?.repo)
  return {
    card: 'generic',
    title: [label, repo, total !== undefined ? `${total} 处` : ''].filter(Boolean).join(' · '),
    content: result.content,
  }
}

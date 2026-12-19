/**
 * 零命中引导：按查询式形态给出可执行的改写建议（纯函数，不读会话也不发请求）。
 *
 * Zoekt 查询的限定符写偏一次就会 0 命中；这里只把最常见、确定有效的一步改写说出来，
 * 条数与长度由 limits.ts 封顶，不把 next 变成语法教程。
 */
import { ZERO_HIT_HINT_MAX } from './limits.ts'

/** 查询里常见的限定符；剥离后再判断还剩几个检索词。 */
const QUALIFIER = /\b(?:sym|file|repo|branch|lang|case):\S*/gi

/** 正则元字符或 `.*`、`[...]` 这类明显正则片段。 */
const REGEX_LIKE = /\.\*|\[[^\]]*\]|\([^)]*\)|\||\^|\$|\\[.+*?^${}()|[\]\\]/

function candidates(query: string): string[] {
  const hints: string[] = []
  if (/\bsym:/i.test(query)) hints.push('去掉 sym: 直接搜标识符原文（sym: 只匹配符号定义）')
  if (/(?:^|\s)-?file:/i.test(query)) hints.push('先去掉 file:/-file: 的文件范围限定，放宽命中面')
  if (/\bcase:yes\b/i.test(query)) hints.push('把 case:yes 改成 case:no，忽略大小写再试')
  if (REGEX_LIKE.test(query)) hints.push('去掉正则元字符，改用纯字面关键词')
  const terms = query.replace(QUALIFIER, ' ').trim().split(/\s+/).filter(Boolean)
  if (terms.length > 1) hints.push('一次只留一个最独特的标识符或单词')
  if (!hints.length && query.trim() !== '') hints.push('缩短关键词或换同义标识符；中文先换成代码里的英文词')
  return hints
}

export function zeroHitHints(query: string): string[] {
  const raw = String(query ?? '')
  const hints: string[] = []
  for (const hint of candidates(raw)) {
    if (hints.includes(hint)) continue
    hints.push(hint)
    if (hints.length >= ZERO_HIT_HINT_MAX) break
  }
  return hints
}
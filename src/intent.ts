/**
 * intent 是模型写的自然语言，常带“项目/仓库/查找/续期”等任务词。
 * 仓库名匹配若只用整串做包含匹配，任务词会把分数直接拉成 0。
 * 这里按 token 拆开，再由调用方逐个试，取最高分。
 */
const MAX_TOKENS = 8
const MIN_TOKEN_LENGTH = 2

/** 拆分自然语言：中英文之间先补空格，再按非名称字符切分。 */
export function intentTokens(raw: string): string[] {
  const value = String(raw ?? '').trim().toLowerCase()
  if (!value) return []
  const spaced = value
    .replace(/([\p{Script=Han}])([A-Za-z0-9])/gu, '$1 $2')
    .replace(/([A-Za-z0-9])([\p{Script=Han}])/gu, '$1 $2')
  const parts = spaced.replace(/[^\p{L}\p{N}_./-]+/gu, ' ').split(/\s+/)
  const tokens: string[] = []
  const seen = new Set<string>()
  for (const part of parts) {
    const token = part.replace(/^[./-]+|[./-]+$/g, '')
    if (token.length < MIN_TOKEN_LENGTH || seen.has(token)) continue
    seen.add(token)
    tokens.push(token)
    if (tokens.length >= MAX_TOKENS) break
  }
  return tokens
}

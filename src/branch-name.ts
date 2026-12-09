/**
 * 分支名的唯一规范化实现。
 *
 * 别名写入、`code` 参数、卡片展示都走这里：三种前缀（refs/heads/、heads/、origin/）
 * 先剥掉再统一补 `refs/heads/`，短名与完整引用因此得到同一个结果。
 */

export function shortBranch(name: string): string {
  return name.startsWith('refs/heads/') ? name.slice('refs/heads/'.length) : name
}

/** 模型和用户可能传 origin/、heads/、refs/heads/ 三种前缀，统一收成完整引用。 */
export function normalizeBranchInput(raw: string): string {
  const value = String(raw ?? '').trim()
    .replace(/^refs\/heads\//i, '')
    .replace(/^heads\//i, '')
    .replace(/^origin\//i, '')
  return value ? `refs/heads/${value}` : ''
}

import { randomBytes } from 'node:crypto'

const TASK_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/

/** 首个没带编号的调用生成一个；同一任务后续由调用方原样回传。 */
export function generatedTaskId(): string {
  const now = new Date()
  const date = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`
  return `task-${date}-${randomBytes(4).toString('hex')}`
}

export function optionalTaskId(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string') throw new Error('taskId 必须是文本')
  const text = value.trim()
  if (!text) return undefined
  if (!TASK_ID.test(text)) throw new Error('taskId 只能包含字母、数字、点、下划线、冒号、短横线，且不超过 64 个字符')
  return text
}

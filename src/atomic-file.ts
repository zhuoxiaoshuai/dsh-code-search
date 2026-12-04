import { closeSync, fsyncSync, mkdirSync, openSync, renameSync, rmSync, writeSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { dirname } from 'node:path'

/** Windows 上杀软/索引服务会短暂占用目标文件，重命名可能返回这些错误码。 */
const RETRYABLE = new Set(['EPERM', 'EBUSY', 'EACCES'])
const ATTEMPTS = 3

function tmpName(file: string): string {
  return `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
}

/**
 * 原子写 JSON：同目录写临时文件 → fsync → rename 覆盖。
 *
 * 目的只有一个：进程在写一半时挂掉，也不会留下半个 JSON 让下次启动读崩。
 * 不处理跨进程并发（同一路径同一时刻只有一个插件实例在写）。
 */
export function writeJsonAtomic(file: string, value: unknown): void {
  const text = `${JSON.stringify(value, null, 2)}\n`
  mkdirSync(dirname(file), {recursive: true})
  let lastError: unknown
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const tmp = tmpName(file)
    try {
      const fd = openSync(tmp, 'wx')
      try {
        writeSync(fd, text, null, 'utf8')
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      renameSync(tmp, file)
      return
    } catch (error) {
      // 每次尝试都用新的临时名；失败就清掉，别把 .tmp 留在用户目录里。
      try { rmSync(tmp, {force: true}) } catch { /* 清理失败不影响主流程 */ }
      lastError = error
      if (!RETRYABLE.has((error as NodeJS.ErrnoException).code ?? '')) break
    }
  }
  throw lastError
}

/**
 * 历史打包产物清理：目录里只留最近 N 个 dsh-code-search-*.tgz。
 *
 * 默认只打印计划，加 `--apply` 才真的删；`--keep N` 指定保留数量（默认 5）。
 * 只处理本目录下匹配模式的文件，不碰 artifacts/ 里的归档。
 */
import { readdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pattern = /^dsh-code-search-.*\.tgz$/

function option(name, fallback) {
  const index = process.argv.indexOf(name)
  if (index < 0) return fallback
  const value = Number.parseInt(process.argv[index + 1] ?? '', 10)
  return Number.isFinite(value) && value > 0 ? value : fallback
}

const apply = process.argv.includes('--apply')
const keep = option('--keep', 5)

const packs = readdirSync(root)
  .filter(name => pattern.test(name))
  .map(name => ({name, mtime: statSync(join(root, name)).mtimeMs}))
  .sort((left, right) => right.mtime - left.mtime)

const stale = packs.slice(keep)
if (!stale.length) {
  console.log(JSON.stringify({event: 'packs-pruned', removed: 0, kept: packs.length, apply}))
  process.exit(0)
}

for (const item of stale) {
  if (apply) rmSync(join(root, item.name), {force: true})
  console.log(`${apply ? 'removed' : 'would remove'} ${item.name}`)
}
console.log(JSON.stringify({event: 'packs-pruned', removed: stale.length, kept: Math.min(keep, packs.length), apply}))
if (!apply) console.log('dry run: 加 --apply 才会删除')

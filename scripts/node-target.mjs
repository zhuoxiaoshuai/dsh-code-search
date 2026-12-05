/**
 * 构建语法级别的唯一来源：取 `engines.node` 的主版本。
 *
 * 插件不再用 engines 做兼容承诺（用户可能自己挂着 node 20 跑），
 * 但产物语法必须与声明一致；两者对不上时宁可构建失败，也不要
 * 「声明收 18、产物按 24 生成」这种装得上却跑不起来的状态。
 */
export function nodeTarget(manifest) {
  const spec = manifest?.engines?.node
  const major = typeof spec === 'string' ? spec.match(/\d+/)?.[0] : undefined
  if (!major) throw new Error('package.json engines.node must carry a version, e.g. ">=18"')
  return `node${major}`
}

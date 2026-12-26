import { build } from 'esbuild'
import { readFile } from 'node:fs/promises'
import { nodeTarget } from './node-target.mjs'
const pkg = JSON.parse(await readFile('package.json', 'utf8'))
const external = [
  '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-agent',
  '@deepseek-ai/dsh-session',
  '@deepseek-ai/dsh-tools',
  '@deepseek-ai/schemastery',
]
const result = await build({
  entryPoints: ['src/index.ts'],
  outfile: 'lib/index.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: nodeTarget(pkg),
  external,
  sourcemap: true,
  sourcesContent: true,
  metafile: true,
  // 只压空白与语法，保留标识符：安装后的堆栈仍可读，体积也回到 100KB 以内（0.6.0 实测 97KB）。
  minifyWhitespace: true,
  minifySyntax: true,
  define: { __PLUGIN_VERSION__: JSON.stringify(pkg.version) },
})
const output = result.metafile.outputs['lib/index.js']
const runtimeImports = Object.values(output?.imports ?? {})
  .filter(item => item.kind !== 'dynamic-import')
  .map(item => item.path)
  .filter(path => !path.startsWith('node:'))
if (runtimeImports.some(path => !external.some(dep => path === dep || path.startsWith(`${dep}/`)))) {
  throw new Error(`Unexpected runtime package closure: ${runtimeImports.join(', ')}`)
}
if (result.metafile.inputs && Object.keys(result.metafile.inputs).some(path => /(?:^|\/)client(?:[./]|$)|\.(?:css|html)$/.test(path))) {
  throw new Error('Host-only build must not include client assets')
}

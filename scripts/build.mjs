import { build } from 'esbuild'
import { readFile } from 'node:fs/promises'
const pkg = JSON.parse(await readFile('package.json', 'utf8'))
const external = ['@deepseek-ai/cordis', '@deepseek-ai/dsh-tools', '@deepseek-ai/schemastery']
const result = await build({
  entryPoints: ['src/index.ts'],
  outfile: 'lib/index.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  external,
  sourcemap: true,
  sourcesContent: true,
  metafile: true,
  define: { __PLUGIN_VERSION__: JSON.stringify(pkg.version) },
})
const output = result.metafile.outputs['lib/index.js']
const runtimeImports = Object.values(output?.imports ?? {})
  .filter(item => item.kind !== 'dynamic-import')
  .map(item => item.path)
  .filter(path => !path.startsWith('node:'))
if (runtimeImports.some(path => !external.includes(path))) {
  throw new Error(`Unexpected runtime package closure: ${runtimeImports.join(', ')}`)
}
if (result.metafile.inputs && Object.keys(result.metafile.inputs).some(path => /(?:^|\/)client(?:[./]|$)|\.(?:css|html)$/.test(path))) {
  throw new Error('Host-only build must not include client assets')
}

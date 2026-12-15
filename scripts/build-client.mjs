import { build } from 'esbuild'
import { wrapClient } from 'dsh-plugin-kit/build'

await build({
  entryPoints: ['src/client/index.tsx'],
  outfile: 'lib/client.js',
  bundle: true,
  platform: 'browser',
  format: 'cjs',
  target: 'es2022',
  jsx: 'automatic',
  external: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'],
  sourcemap: true,
  sourcesContent: true,
  minifyWhitespace: true,
  minifySyntax: true,
})

await wrapClient('.')
console.log('client bundle: lib/client.js')

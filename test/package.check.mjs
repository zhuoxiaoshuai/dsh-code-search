import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync, readFileSync, rmSync, symlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {nodeTarget} from '../scripts/node-target.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))

test('build target and engines.node share one source', () => {
  // 声明与产物语法必须同源：engines 收 18，target 就不能还是 24。
  assert.equal(nodeTarget({engines: {node: '>=18'}}), 'node18')
  assert.equal(nodeTarget({engines: {node: '>=22.23.2'}}), 'node22')
  assert.throws(() => nodeTarget({engines: {node: 'latest'}}), /engines\.node/)
  assert.throws(() => nodeTarget({}), /engines\.node/)
})

test('npm package is host-only, closed, source-mapped, and loadable', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'code-search-pack-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = join(temp, 'home')
  try {
    const npmCli = process.env.npm_execpath
    const packed = JSON.parse(execFileSync(npmCli ? process.execPath : 'npm', [
      ...(npmCli ? [npmCli] : []),
      'pack', '--json', '--ignore-scripts', '--pack-destination', temp,
    ], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }))
    assert.equal(packed.length, 1)
    const tarball = join(temp, packed[0].filename)
    const files = packed[0].files.map(file => file.path).sort()
    assert.deepEqual(files, [
      'README.md',
      'cordis.patch.yml',
      'lib/index.js',
      'lib/index.js.map',
      'package.json',
    ])
    const tarPath = value => value.replaceAll('\\', '/')
    // Windows 自带 tar 是 bsdtar，不认 --force-local；GNU tar 认。两种都试一次。
    const extract = (args) => {
      try {
        execFileSync('tar', ['--force-local', ...args], {stdio: 'ignore'})
      } catch {
        execFileSync('tar', args, {stdio: 'ignore'})
      }
    }
    extract(['-xzf', tarPath(tarball), '-C', tarPath(temp)])
    const packageRoot = join(temp, 'package')
    const manifest = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'))
    assert.equal(manifest.engines.node, '>=18')
    assert.equal(nodeTarget(manifest), 'node18')
    assert.equal(manifest.engines.dsh, '>=0.2.2-rc.2 <0.3.0')
    assert.equal(manifest.dsh.manifestVersion, 1)
    assert.deepEqual(manifest.dsh.bundle, {patch: './cordis.patch.yml'})
    assert.equal('client' in manifest.dsh, false)
    assert.equal('browser' in manifest, false)
    assert.deepEqual(Object.keys(manifest.exports), ['.'])
    assert.equal(manifest.peerDependencies['@deepseek-ai/dsh-tools'], '>=0.2.2-rc.2 <0.3.0')
    assert.equal(manifest.peerDependencies['@deepseek-ai/cordis'], '~4.2.0-alpha.1')
    assert.equal(manifest.devDependencies['@deepseek-ai/dsh-tools'], '0.2.3-alpha.2')
    assert.equal(manifest.devDependencies['@deepseek-ai/cordis'], '4.2.0-alpha.1')
    assert.equal(manifest.dependencies['@deepseek-ai/schemastery'], '~3.20.0-alpha.1')

    const patch = readFileSync(join(packageRoot, 'cordis.patch.yml'), 'utf8')
    assert.equal(patch.trim(), '- insert:\n    - id: code-search\n      name: dsh-code-search')
    const bundle = readFileSync(join(packageRoot, 'lib/index.js'), 'utf8')
    assert.match(bundle, /sourceMappingURL=index\.js\.map/)
    assert.doesNotMatch(bundle, /@deepseek-ai\/dsh-client|ctx\.connection|window\.|document\./)
    const map = JSON.parse(readFileSync(join(packageRoot, 'lib/index.js.map'), 'utf8'))
    assert.equal(map.version, 3)
    assert.ok(map.sources.some(source => source.endsWith('src/index.ts')))
    assert.ok(map.sourcesContent?.every(source => typeof source === 'string'))

    symlinkSync(join(root, 'node_modules'), join(packageRoot, 'node_modules'), 'junction')
    const plugin = await import(pathToFileURL(join(packageRoot, 'lib/index.js')).href)
    assert.equal(plugin.inject.length, 2)
    assert.deepEqual(plugin.inject, ['tools', 'approval'])
    const tools = new Map()
    plugin.apply({
      logger: {info() {}, warn() {}, error() {}},
      tools: {register(definition) { tools.set(definition.name, definition) }},
    }, {nodeUrl: 'http://node.example'})
    assert.deepEqual([...tools.keys()], ['code', 'code_server', 'code_alias'])
    const status = JSON.parse(await tools.get('code_server').execute({}))
    assert.equal(status.nodeUrl, 'http://node.example')
    // 换节点必须人工批准：没有审批方时失败关闭，地址保持原值。
    const denied = JSON.parse(await tools.get('code_server').execute({ nodeUrl: 'http://other.example' }, {}))
    assert.equal(denied.status, 'denied')
    assert.equal(denied.nodeUrl, 'http://node.example')
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    rmSync(temp, {recursive: true, force: true})
  }
})

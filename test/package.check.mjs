import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync, readFileSync, rmSync, symlinkSync, existsSync, statSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, relative, resolve} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {nodeTarget} from '../scripts/node-target.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))

test('build target and engines.node share one source', () => {
  // 声明与产物语法必须同源：engines 收 22，target 就不能还是 24。
  assert.equal(nodeTarget({engines: {node: '>=18'}}), 'node18')
  assert.equal(nodeTarget({engines: {node: '>=22.23.2'}}), 'node22')
  assert.throws(() => nodeTarget({engines: {node: 'latest'}}), /engines\.node/)
  assert.throws(() => nodeTarget({}), /engines\.node/)
})

test('every file: dependency exists and is tracked by git', () => {
  // vendor/dsh-plugin-kit 曾「文件在盘上、git 里没有」：本机能装，换机必失败。
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const specs = [
    ...Object.entries(manifest.dependencies ?? {}),
    ...Object.entries(manifest.devDependencies ?? {}),
  ].filter(([, spec]) => typeof spec === 'string' && spec.startsWith('file:'))

  assert.ok(specs.length > 0, 'expected at least the vendored plugin kit')
  for (const [name, spec] of specs) {
    const target = resolve(root, spec.slice('file:'.length))
    assert.ok(existsSync(target), `${name} 的 file: 依赖路径不存在：${spec}`)
    const relativePath = relative(root, target).replaceAll('\\', '/')
    if (relativePath.startsWith('..')) continue
    let tracked
    try {
      tracked = execFileSync('git', ['ls-files', '--', relativePath], {cwd: root, encoding: 'utf8'})
    } catch {
      continue // 没有 git 的环境跳过这一条，其余断言照跑
    }
    assert.notEqual(tracked.trim(), '', `${name} 的 file: 依赖没有被 git 跟踪：${relativePath}`)
  }
})

test('npm package is closed, source-mapped, loadable, and ships one client page', async () => {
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
      'AGENTS.md',
      'LICENSE',
      'NOTICE',
      'README.md',
      'assets/icon.svg',
      'cordis.patch.yml',
      'docs/adr/0001-default-insecure-tls.md',
      'docs/adr/0002-page-tokens-plugin-side.md',
      'docs/adr/0003-async-indexing.md',
      'docs/adr/0004-execution-budget.md',
      'docs/adr/0005-branch-trust-boundary.md',
      'docs/adr/0006-page-node-change-confirmation.md',
      'docs/adr/0007-open-continuation.md',
      'docs/development.md',
      'docs/perf-baseline.md',
      'docs/操作手册.md',
      'lib/client.js',
      'lib/client.js.map',
      'lib/index.js',
      'lib/index.js.map',
      'locale/en.json',
      'locale/zh.json',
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
    assert.equal(manifest.engines.node, '>=22.23.2')
    assert.equal(nodeTarget(manifest), 'node22')
    // 兼容区间必须显式声明：缺这一步，宿主只能按「不限制」加载，装到哪一版全靠运气。
    // 两段式是为了让标准 semver（npm/pnpm 的 peer 校验）也能收下 0.3.0-rc.1。
    assert.equal(manifest.engines.dsh, '>=0.2.2-rc.2 <0.3.0 || >=0.3.0-0 <0.4.0')
    // 自引用依赖会让干净机器安装失败：本包不得依赖自己。
    assert.equal(Object.hasOwn(manifest.dependencies, manifest.name), false)
    assert.equal(Object.hasOwn(manifest.devDependencies ?? {}, manifest.name), false)

    // README 里的相对链接必须指向包内真实存在的文件：docs 被排除过，装完就是死链。
    const readme = readFileSync(join(packageRoot, 'README.md'), 'utf8')
    for (const [, target] of readme.matchAll(/\]\(([^)#\s]+)\)/g)) {
      if (/^[a-z]+:/i.test(target)) continue
      assert.ok(existsSync(join(packageRoot, target)), `README 链接在包内不存在: ${target}`)
    }
    assert.equal(manifest.dsh.manifestVersion, 1)
    assert.deepEqual(manifest.dsh.bundle, {patch: './cordis.patch.yml'})
    assert.equal(manifest.dsh.client.platform, 'web')
    assert.equal(manifest.dsh.client.external.includes('react'), false)
    assert.deepEqual(manifest.dsh.client.inject, [
      '@deepseek-ai/dsh-client-ui-slots',
      '@deepseek-ai/dsh-client-ui-session',
      '@deepseek-ai/dsh-client-ui-conversation',
      '@deepseek-ai/dsh-client-ui-sidebar-right',
      '@deepseek-ai/dsh-client-ui-chat',
      '@deepseek-ai/dsh-api-session-controller',
    ])
    assert.equal('browser' in manifest, false)
    assert.deepEqual(Object.keys(manifest.exports), ['.', './client', './locale/*.json'])
    // 清单元数据：app-boot 的 readPluginMeta 读 <pkg>/locale/*.json 与 package.json.icon。
    // en.json 是必备的英文兜底，其余语言共享同一目录。
    assert.equal(manifest.icon, './assets/icon.svg')
    const iconBytes = statSync(join(packageRoot, 'assets/icon.svg')).size
    assert.ok(iconBytes > 0 && iconBytes <= 256 * 1024, `icon 超出 256 KiB: ${iconBytes}`)
    for (const language of ['en', 'zh']) {
      const locale = JSON.parse(readFileSync(join(packageRoot, `locale/${language}.json`), 'utf8'))
      assert.equal(typeof locale.meta?.title, 'string', `${language}.json 缺 meta.title`)
      assert.equal(typeof locale.meta?.description, 'string', `${language}.json 缺 meta.description`)
      assert.ok(locale.meta.title.trim() !== '' && locale.meta.description.trim() !== '')
    }
    assert.equal(manifest.peerDependencies['@deepseek-ai/dsh-tools'], '>=0.2.3-alpha.2 <0.3.0 || >=0.3.0-0 <0.4.0')
    assert.equal(manifest.peerDependencies['@deepseek-ai/cordis'], '~4.2.0-alpha.1')
    assert.equal(manifest.peerDependencies.react, '^19.3.1')
    assert.equal(manifest.peerDependencies['react-dom'], '^19.3.1')
    // 开发依赖跟着宿主走：本机桌面版 0.3.0-rc.1 内置的就是这一套。
    assert.equal(manifest.devDependencies['@deepseek-ai/dsh-tools'], '^0.3.0-rc.1')
    assert.equal(manifest.devDependencies['@deepseek-ai/cordis'], '^4.2.0')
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

    const client = readFileSync(join(packageRoot, 'lib/client.js'), 'utf8')
    assert.match(client, /window\.__ModuleLoader__\.load/)
    assert.match(client, /sourceMappingURL=client\.js\.map/)
    assert.match(client, /\/plugins\/code-search\/tool/)
    assert.match(client, /sidebar\.right\.pane\.tab/)
    assert.match(client, /code-search\.chat\.conversation/)
    assert.doesNotMatch(client, /registerSidebarPage/)
    assert.doesNotMatch(client, /require\("react-dom"\)/)
    const clientMap = JSON.parse(readFileSync(join(packageRoot, 'lib/client.js.map'), 'utf8'))
    assert.equal(clientMap.version, 3)
    assert.ok(clientMap.sources.some(source => source.endsWith('src/client/index.tsx')))
    assert.ok(clientMap.sourcesContent?.some(source => source.includes('请求值') || source.includes('最近一次调用')))
    // 页面只放右侧栏页签：不注册 conversation.input.left 入口按钮；助手会话通过子槽声明接入。
    const clientEntry = clientMap.sourcesContent?.[clientMap.sources.findIndex(source => source.endsWith('src/client/index.tsx'))]
    assert.ok(clientEntry?.includes('sidebar.right.pane.tab'), 'client entry must register the right sidebar tab directly')
    assert.ok(clientEntry?.includes('code-search.chat.conversation'), 'client entry must declare the assistant child slot')
    assert.doesNotMatch(clientEntry ?? '', /conversation\.input\.left/, 'client entry must not add a conversation input button')

    symlinkSync(join(root, 'node_modules'), join(packageRoot, 'node_modules'), 'junction')
    const plugin = await import(pathToFileURL(join(packageRoot, 'lib/index.js')).href)
    assert.equal(plugin.inject.length, 3)
    assert.deepEqual(plugin.inject, ['tools', 'approval', 'webServer'])
    const tools = new Map()
    plugin.apply({
      logger: {info() {}, warn() {}, error() {}},
      tools: {register(definition) { tools.set(definition.name, definition) }},
      webServer: {register() { return () => {} }},
      effect(fn) { return fn() },
    }, {nodeUrl: 'http://node.example'})
    assert.deepEqual([...tools.keys()], ['code', 'code_server', 'code_alias', 'code_help', 'code_search_memory'])
    assert.deepEqual([...plugin.CODE_SEARCH_AI_TOOL_NAMES], ['code', 'code_server', 'code_alias', 'code_help'])
    assert.deepEqual([...tools.keys()].filter(name => name !== 'code_search_memory'), [...plugin.CODE_SEARCH_AI_TOOL_NAMES])
    // 帮助工具只读、并发安全：无参数回能力概览与完整工具目录，query 能查到续读等操作主题。
    const help = JSON.parse(await tools.get('code_help').execute({}))
    assert.equal(help.ok, true)
    assert.equal(help.topic, 'capabilities')
    assert.deepEqual(help.tools.map(tool => tool.name), ['code', 'code_server', 'code_alias', 'code_help', 'code_search_memory'])
    assert.ok(help.topics.some(topic => topic.id === 'troubleshooting'))
    assert.equal(tools.get('code_help').isConcurrencySafe({}), true)
    const helpQuery = JSON.parse(await tools.get('code_help').execute({ query: '续读' }))
    assert.equal(helpQuery.matched, true)
    assert.ok(helpQuery.matches.some(topic => topic.topic === 'open'))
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

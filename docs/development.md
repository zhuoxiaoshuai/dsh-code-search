# 开发与发布

面向维护者。使用者请看 [操作手册](操作手册.md) 与 [README](../README.md)；改代码前先读 [AGENTS.md](../AGENTS.md)。

本仓库是这个插件唯一的维护源。代码检索服务（Zoekt 节点）在仓库之外，插件本身只是宿主
工具的注册层，外加一个原生侧栏页；不含服务端，也不含自建的 HTTP 客户端层。

## 目录

| 目录 | 内容 |
|---|---|
| `src/` | 插件源码，模块职责见下节 |
| `test/` | Node 内置 test runner，`*.test.mjs` 全部参与 `npm test` |
| `perf/guard.mjs` | 性能守卫，`npm run perf:guard` |
| `scripts/` | 构建、Node 目标推导、打包产物清理 |
| `docs/adr/` | 架构决策记录（0001–0007） |
| `docs/操作手册.md` | 面向客户的操作手册，与 `src/help.ts` 的 `code_help` 主题同步维护 |
| `docs/perf-baseline.md` | 性能基线与实测记录 |
| `cordis.patch.yml` | 宿主插件清单，随包发布 |

## 模块分层

| 文件 | 职责 |
|---|---|
| `index.ts` | 装配：注册四个工具（含 `code_help`）、接入内嵌助手与助手记忆、注入审批、挂 catalog 缓存、接执行预算与工作集声明 |
| `core.ts` | HTTP 传输、超时常量与 TLS 模式；只抛不报 |
| `budget.ts` | 一次 `code` 调用的共享预算（`AsyncLocalStorage`） |
| `catalog.ts` / `catalog-cache.ts` / `protocol.ts` | 节点读取、短缓存、`/repos` 与 `/branches` 解析 |
| `repo-stage.ts` / `branch-stage.ts` / `branch-page.ts` / `branch-card.ts` | 定位状态机，单向依赖 |
| `resolve.ts` / `rank.ts` / `resolution-store.ts` | 兼容门面、模糊排序、待确认候选存储 |
| `server-api.ts` / `cards.ts` / `args.ts` / `phrases.ts` | 兼容门面、卡片构造、参数分页、回包文案 |
| `code-tool.ts` / `search-flow.ts` / `open-flow.ts` | 工具入口、检索链路、打开链路（含续读窗口引用） |
| `query-hint.ts` | 零命中时的查询式改写建议（纯函数，条数上限在 `limits.ts`） |
| `help.ts` | `code_help` 的 13 个帮助主题、工具目录、关键词检索与回执构造（纯函数、无 IO，与 `docs/操作手册.md` 同步） |
| `src/chat-kit/` | 插件内嵌助手公共装配：preset、会话路由、助手记忆与聊天 UI（与其它插件共用同一份实现） |
| `src/client/code-search-chat.tsx` | 代码检索助手的业务文案、推荐问题与工具白名单展示 |
| `diagnostics.ts` / `error-payload.ts` / `status.ts` | 失败分类、对外回包投影、状态词单一来源 |
| `limits.ts` / `ttl-map.ts` | 所有 TTL、容量、字符预算与四个 store 的共用实现 |
| `alias.ts` / `branch-name.ts` | 别名表、分支名归一 |
| `workset-field.ts` | 工作集「项目与分支」动态树：`/repos` + 逐仓库 `/branches`，按 `lastUpdated` 标注是否已下载到节点 |
| `tool-bridge.ts` | 页面工具桥：`POST /plugins/code-search/tool`，只允许三个工具名，`auth: 'required'` + 体积上限 |
| `src/client/` | 侧栏页（原生 React slot）：状态归并在 `state/`，界面在 `components/`，样式 token 在 `styles.ts` |

`src` 内不允许出现无人引用的模块；新增文件前先确认引用点。

## 验证门禁

```bash
npm install
npm run verify
```

`verify` 依次执行五步，任何一步失败都算不通过：

1. `tsc --noEmit` 类型检查
2. 全量测试（当前 264 个）
3. `scripts/build.mjs` + `scripts/build-client.mjs` 生成 `lib/index.js` 与 `lib/client.js`
4. `perf/guard.mjs`：5 次取中位数，预算为基线 3 倍；覆盖仓库排序、分支排序、冷启动、热查询
5. `test/package.check.mjs`：tarball 只含 `lib/index.js(.map)`、`lib/client.js(.map)`、`cordis.patch.yml`、`package.json`、`README.md`、`AGENTS.md`、`LICENSE`、`NOTICE` 与 `docs/`（含 `docs/操作手册.md`）；host bundle 里不得出现 client/connection 痕迹，README 的相对链接必须能在包内解析

单跑某一项用 `npm run typecheck`、`npm test`、`npm run build`、`npm run perf:guard`、`npm run pack:check`。

CI（`.github/workflows/ci.yml`）在 push 到 `master` 与 PR 上执行 `npm ci` + `npm run verify`；Node 版本由 `node-version-file: package.json` 从 `engines.node` 读取。

## 打包与发版

```bash
npm run pack:tgz            # npm pack，产物落在仓库根目录
npm run pack:prune          # 只报告历史 tgz
npm run pack:prune -- --keep 1 --apply
```

发布顺序固定：改 `package.json` 的 `version` → 写 `CHANGELOG.md` → `npm run verify` → `npm pack`。
版本号与 CHANGELOG 必须对应同一次改动。

## Node 基线

`package.json` 的 `engines.node`（当前 `>=22.23.2`）是唯一来源：`scripts/node-target.mjs`
由它推导 esbuild target，`test/package.check.mjs` 断言两者一致。不要在 `build.mjs`
或 CI 脚本里另写版本号。

这个数字取的是**实测基线**，不是「理论上还能跑」的最低值：仓库的 typecheck、全量测试与
`npm run verify` 都在 Node 22.23.2 上跑，桌面版宿主随附 Node 24.22.3。历史上曾声明
`>=18.17`（理由是 `AbortSignal.any` 从该版本才有），但那意味着声明了一个从未验证过的
区间；低于基线的运行时启动时仍会打一条 `low-node-runtime` 警告，不硬拦。

## 宿主兼容

`engines.dsh` / peer `@deepseek-ai/dsh-tools` 的区间必须和实测对齐，当前是
`>=0.2.2-rc.2 <0.3.0 || >=0.3.0-0 <0.4.0` / `>=0.2.3-alpha.2 <0.3.0 || >=0.3.0-0 <0.4.0`。
分成两段不是啰嗦：标准 semver 只在区间里存在**同号预发布比较符**时才让 `0.3.0-rc.x`
匹配，单段 `>=0.2.2-rc.2 <0.4.0` 会被 npm/pnpm 的 peer 校验判成 unmet；宿主的
`plugin-compatibility` 用 `includePrerelease` 才侥幸通过。devDependencies 跟着宿主走
（`dsh-tools`、`dsh-agent`、`dsh-session` 等为 `^0.3.0-rc.1`，`cordis` 为 `^4.2.0`）。

验证方式是**真实 SDK 冒烟**，不是读声明：

```bash
DSH_SDK_NODE_MODULES=<装着 @deepseek-ai/dsh-tools 的目录> npm run smoke:host
```

`scripts/sdk-smoke.mjs` 会用宿主的 `dsh-tools` 打一次 bundling，起一个本地 HTTP 节点，
把「定位 → 检索 → 续页 → 按 ref 打开 → 批量打开 → 读/改/清节点」整条链路跑一遍（含
`/open` 的窗口回显、`code_server` 的 stats 不落内容，以及改地址的两条来源：页面桥不带
agent 必须 `confirmed:true`、模型调用带 agent 必须过审批）。这是 2026-12-15 在 0.9.3 上的历史记录；
当前装配另注册 `code_help`（只读帮助）与自动记忆工具 `code_search_memory`。记录：

```text
inject            ["tools","approval"]
registered        ["code","code_server","code_alias"]
code_server       {nodeUrl, source:"config", tlsVerify:"insecure", pluginVersion:"0.9.3"}
页面改地址无确认   status:"denied"，地址保持原值，审批调用 0 次
页面改地址带确认   source:"saved"，留一条 node-changed-in-page WARN
模型改地址        走审批，allowed-once 才落盘
启动告警          ["insecure-transport","node-configured"]
smoke:host        PASS locates, searches, pages, opens a window, batches opens, and gates node changes by caller
```

判定标准：声明区间的**上界**必须覆盖桌面版实际在跑的版本（`0.3.0-rc.1`），否则改完声明
反而会把正常安装挡在门外；下界必须覆盖 devDependencies 里能被解析到的最老版本。

## 清单元数据

宿主 app-boot 的 `readPluginMeta` 只读三样东西：`<pkg>/locale/*.json`（`{"meta":{"title","description"}}`，
`en.json` 是英文兜底，其余语言共享同一目录）、根 `icon`（≤256 KiB 的 SVG/PNG/JPEG/WebP）与
`package.json` 的 `name` / `description` 兜底文本。没有 `meta.detail` 之类的字段。

因此打包必须带上 `locale/` 与 `assets/icon.svg`，`exports` 要暴露 `./locale/*.json`；
`test/package.check.mjs` 会校验文件清单、语言文件结构、图标体积与 exports 形状。

## 决策记录

- [0001 TLS 默认不校验](adr/0001-default-insecure-tls.md)
- [0002 插件侧页令牌](adr/0002-page-tokens-plugin-side.md)
- [0003 异步索引](adr/0003-async-indexing.md)
- [0004 执行级预算](adr/0004-execution-budget.md)
- [0005 分支信任边界](adr/0005-branch-trust-boundary.md)
- [0006 页面改节点确认](adr/0006-page-node-change-confirmation.md)
- [0007 单文件续读](adr/0007-open-continuation.md)

性能数据与对比记录在 [perf-baseline.md](perf-baseline.md)。

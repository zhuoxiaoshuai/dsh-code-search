# 开发与发布

面向维护者。使用者请看 [README](../README.md)；改代码前先读 [AGENTS.md](../AGENTS.md)。

本仓库是这个插件唯一的维护源。代码检索服务（Zoekt 节点）在仓库之外，插件本身
只是宿主工具的注册层，不含服务端，也不含任何浏览器或连接层。

## 目录

| 目录 | 内容 |
|---|---|
| `src/` | 插件源码，模块职责见下节 |
| `test/` | Node 内置 test runner，`*.test.mjs` 全部参与 `npm test` |
| `perf/guard.mjs` | 性能守卫，`npm run perf:guard` |
| `scripts/` | 构建、Node 目标推导、打包产物清理 |
| `docs/adr/` | 架构决策记录（0001–0005） |
| `docs/perf-baseline.md` | 性能基线与实测记录 |
| `cordis.patch.yml` | 宿主插件清单，随包发布 |

## 模块分层

| 文件 | 职责 |
|---|---|
| `index.ts` | 装配：注册三个工具、注入审批、挂 catalog 缓存、接执行预算与工作集声明 |
| `core.ts` | HTTP 传输、超时常量与 TLS 模式；只抛不报 |
| `budget.ts` | 一次 `code` 调用的共享预算（`AsyncLocalStorage`） |
| `catalog.ts` / `catalog-cache.ts` / `protocol.ts` | 节点读取、短缓存、`/repos` 与 `/branches` 解析 |
| `repo-stage.ts` / `branch-stage.ts` / `branch-page.ts` / `branch-card.ts` | 定位状态机，单向依赖 |
| `resolve.ts` / `rank.ts` / `resolution-store.ts` | 兼容门面、模糊排序、待确认候选存储 |
| `server-api.ts` / `cards.ts` / `args.ts` / `phrases.ts` | 兼容门面、卡片构造、参数分页、回包文案 |
| `code-tool.ts` / `search-flow.ts` / `open-flow.ts` | 工具入口、检索链路、打开链路 |
| `diagnostics.ts` / `error-payload.ts` / `status.ts` | 失败分类、对外回包投影、状态词单一来源 |
| `limits.ts` / `ttl-map.ts` | 所有 TTL、容量、字符预算与四个 store 的共用实现 |
| `alias.ts` / `branch-name.ts` / `local-git.ts` | 别名表、分支名归一、本地 `.git` 探测 |
| `workset.ts` | 工作集注册接缝，服务缺失时静默跳过 |

`src` 内不允许出现无人引用的模块；新增文件前先确认引用点。

## 验证门禁

```bash
npm install
npm run verify
```

`verify` 依次执行五步，任何一步失败都算不通过：

1. `tsc --noEmit` 类型检查
2. 全量测试（当前 235 个）
3. `scripts/build.mjs` 生成 `lib/index.js`
4. `perf/guard.mjs`：5 次取中位数，预算为基线 3 倍；覆盖仓库排序、分支排序、冷启动、热查询、本地 git 缓存命中
5. `test/package.check.mjs`：tarball 只含 `lib/index.js`、`lib/index.js.map`、`cordis.patch.yml`、`package.json`、`README.md`，bundle 里不得出现 client/connection 痕迹

单跑某一项用 `npm run typecheck`、`npm test`、`npm run build`、`npm run perf:guard`、`npm run pack:check`。

## 打包与发版

```bash
npm run pack:tgz            # npm pack，产物落在仓库根目录
npm run pack:prune          # 只报告历史 tgz
npm run pack:prune -- --keep 1 --apply
```

发布顺序固定：改 `package.json` 的 `version` → 写 `CHANGELOG.md` → `npm run verify` → `npm pack`。
版本号与 CHANGELOG 必须对应同一次改动。

## Node 基线

`package.json` 的 `engines.node`（当前 `>=18.17`）是唯一来源：`scripts/node-target.mjs`
由它推导 esbuild target，`test/package.check.mjs` 断言两者一致。不要在 `build.mjs`
或 CI 脚本里另写版本号。下限取 18.17 是因为节点请求依赖 `AbortSignal.any`；更低运行时
不硬拦，只在启动时打一条 `low-node-runtime` 警告。实测基线为 Node 22.23.2。

## 决策记录

- [0001 TLS 默认不校验](adr/0001-default-insecure-tls.md)
- [0002 插件侧页令牌](adr/0002-page-tokens-plugin-side.md)
- [0003 异步索引](adr/0003-async-indexing.md)
- [0004 执行级预算](adr/0004-execution-budget.md)
- [0005 分支信任边界](adr/0005-branch-trust-boundary.md)

性能数据与对比记录在 [perf-baseline.md](perf-baseline.md)。

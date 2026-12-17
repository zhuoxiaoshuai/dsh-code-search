# 性能基线

记录日期：2026-12-05。测量机器：本机 Windows，Node 22.23.2，git 2.50.0.windows.2。
节点为本地假节点（`http.createServer`），每请求注入 25 ms 延迟；仓库/分支为合成数据（300 仓库、每仓库 300 分支）。

## 1. 端到端请求与耗时

| 场景 | 请求次数 | 耗时 |
|---|---|---|
| `code({repo})` 精确命中 → 确认仓库 → 确认分支 → 检索 | 3（`/repos`、`/branches`、`/search`） | 30–45 ms |
| 分支未索引（`INDEX_PENDING`） | 3（`/search`、后台 `/sync`、下次 `/search`） | 首次 2 ms 返回 `indexing`；`/sync` 不再占住调用 |
| 仓库 keyword 零命中 | 2（keyword + 全量 `/repos`） | 冷启动 2 个 RTT；同参数第二次 0 请求 |
| `code({ref})` 打开 100 行 | 1（`/open`） | — |

Node ≥19 默认 `keepAlive: true`，整条交互复用 1 条 TCP 连接，无握手放大。

## 2. 本地 git 探测（0.9.11 已移除，以下为历史基线）

0.9.11 起 `/branches` 的远端全量分支是唯一候选来源：本地 `.git/refs/heads` 只含已 fetch 的分支，
拿它做捷径会把远端未下载分支挡在候选外，因此 `local-git.ts` 与本地分支捷径一并删除。
以下数据仅作历史记录。

| 场景 | 改动前 | 改动后 |
|---|---|---|
| `code({repo})` 首次 | 353–445 ms | 369–405 ms |
| 同目录后续 | 353–445 ms | 30–31 ms |
| 别名命中 | 约 350 ms 起 | 0–1 ms（0 次探测） |
| 非 git 目录后续 | 357–418 ms | 30 ms |

单条 git 进程启动 156–180 ms；直接读 `.git`（HEAD/config/refs）1.3–2.5 ms。

### 0.7.2 直读 `.git`（`readGitMetadata`）

同一台机器、真实仓库 `G:\ai\codex`（origin + 1 个本地分支），直读与三条 git 进程对比：

| 项目 | 中位数 | 与 git 输出一致 |
|---|---|---|
| 直读 `.git`（HEAD / `[remote "origin"]` url / refs/heads + packed-refs） | 5.5 ms | 是（URL、当前分支、分支集合逐项比对） |
| 三条 `git -C` 进程（并行） | 366.7 ms | — |

缓存 TTL 同时由 30 s 提到 300 s：命中的旧值只会让加速失效、失配仍回远程流程，所以更长 TTL 不改变目标正确性，只把「每 30 秒一次探测」降到「每 5 分钟一次」。

## 3. CPU 与内存热点（微基准，单次调用）

| 项目 | 耗时 |
|---|---|
| `rankRepos(300 仓库)` | 2.2 ms |
| `rankRepos(300 仓库, 中文整句)` | 2.5 ms |
| `rankBranches(1000 分支)` | 4.3 ms |
| `rankAliases(200 别名)` | 1.2 ms |
| `sortBranchSuggestions(1000)` | 0.5 ms |
| 别名文件同步读（200 条） | 0.45 ms |
| ResultStore 写 20 条（满 500） | 0.56 ms |
| 回包 `tag()` 二次序列化（6.6 KB） | 0.02 ms |

## 4. 0.7.0 复测（生产装配：60 s 目录缓存 + 异步索引）

同一台机器，假节点每请求 25 ms；用 `apply(ctx, {nodeUrl})` 走真实装配。

| 场景 | 请求次数 | 耗时 |
|---|---|---|
| `code({repo})` 冷启动（仓库卡） | 1 `/repos` | 42.4 ms（含 25 ms 网络） |
| 同 keyword 再来一次（缓存命中） | 0 | 0.6 ms |
| 仓库确认 → 分支卡（冷） | 1 `/branches` | 27.7 ms |
| 分支确认 → 首次检索 | 1 `/search` | 31.1 ms |
| 同目标重复检索（target 已缓存） | 1 `/search` | 31.3 ms |
| keyword 零命中 + 全量兜底（冷） | 2 `/repos` | 63.4 ms |
| 同参数再走一次（两段都命中） | 0 | 0.5 ms |
| `INDEX_PENDING` 首次 | `/search` + 后台 `/sync` | 2.0 ms 返回 `indexing` |
| 同步进行中重复调用 | 0 新 `/sync` | 3.3 ms，`syncStarted:false` |
| 同步完成后 | 1 `/search` | 1.4 ms，`ready` |

`code_server stats:true` 的 `catalog` 命中统计：上表序列共 3 次命中、4 次未命中。

## 5. 性能守卫（`npm run perf:guard`）

5 次取中位数，阈值 = 基线 ×3（本机实测括号内）：

| 项目 | 阈值 | 实测 |
|---|---|---|
| `rankRepos(300)` | 12 ms | 4.2 ms |
| `rankBranches(1000)` | 20 ms | 4.0 ms |
| 冷启动 3 次工具调用（进程内假节点） | 25 ms | 2.2 ms |
| 热路径查询（已缓存 target） | 10 ms | 2.5 ms |

## 6. 复现方式

- 探针脚本：仓库内 `perf/guard.mjs` 是可重跑的守卫；端到端/缓存探针未入库，复跑时用 `node --experimental-strip-types` 直接导入 `src/*.ts`，假节点按 README 的 `/repos`、`/branches`、`/search`、`/open`、`/sync` 契约实现。
- 计时边界：单次 `CodeTool.execute` 的 wall time。
- 注意：以上为合成数据与本机 IO，不代表真实 Zoekt 节点或大仓库表现。

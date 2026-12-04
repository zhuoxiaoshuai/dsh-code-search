# 性能基线

记录日期：2026-12-05。测量机器：本机 Windows，Node 22.23.2，git 2.50.0.windows.2。
节点为本地假节点（`http.createServer`），每请求注入 25 ms 延迟；仓库/分支为合成数据（300 仓库、每仓库 300 分支）。

## 1. 端到端请求与耗时

| 场景 | 请求次数 | 耗时 |
|---|---|---|
| `code({repo})` 精确命中 → 确认仓库 → 确认分支 → 检索 | 3（`/repos`、`/branches`、`/search`） | 30–45 ms（不含本地 git） |
| 分支未索引（`INDEX_PENDING`） | 5（`+ /sync`、`+ /search`） | `/sync` 可挂至 31 分钟 |
| 仓库 keyword 零命中 | 2（keyword + 全量 `/repos`） | 冷启动 2 个 RTT |
| `code({ref})` 打开 100 行 | 1（`/open`） | — |

Node ≥19 默认 `keepAlive: true`，整条交互复用 1 条 TCP 连接，无握手放大。

## 2. 本地 git 探测（已优化）

| 场景 | 改动前 | 改动后 |
|---|---|---|
| `code({repo})` 首次 | 353–445 ms | 369–405 ms |
| 同目录后续 | 353–445 ms | 30–31 ms |
| 别名命中 | 约 350 ms 起 | 0–1 ms（0 次探测） |
| 非 git 目录后续 | 357–418 ms | 30 ms |

单条 git 进程启动 156–180 ms；直接读 `.git`（HEAD/config/refs）1.3–2.5 ms。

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

## 4. 复现方式

- 探针脚本未入库；复跑时用 `node --experimental-strip-types` 直接导入 `src/*.ts`，假节点按 README 的 `/repos`、`/branches`、`/search`、`/open`、`/sync` 契约实现。
- 计时边界：单次 `CodeTool.execute` 的 wall time；本地 git 为 `readLocalGit` 的 promise 完成时间。
- 注意：以上为合成数据与本机 IO，不代表真实 Zoekt 节点或大仓库表现。

# Changelog

本文件从 0.5.68 起记录；0.5.0–0.5.31 没有可追溯的代码历史，对应构建产物已在 0.7.1 清理。

## 0.7.1 — 2026-12-05

修复上一轮架构评审剩余项；节点契约、宿主契约、`code` 参数语义不变。

### 修复
- Node 基线不再硬卡：`engines.node` 改 `>=18`，esbuild target 由 `scripts/node-target.mjs` 从 engines 推导，`test/package.check.mjs` 断言两者一致。低于实测基线不阻断，启动打一条 `low-node-runtime` WARN，错误按原始堆栈上报。
- 会话默认目标指针收紧：`taskIdFor` 记录来源（`explicit` / `ref` / `pending` / `named` / `active` / `generated`），只有显式来源可写 `session.active`；续页、打开与纯生成任务不再改写「最近确认的目标」。新增 3 条并发/指针测试。
- `code-tool.ts` 587 → 318 行：检索链路拆到 `search-flow.ts`、打开链路拆到 `open-flow.ts`，纯校验函数收敛到 `values.ts`，`putCapped` 并入 `ttl-map.ts`；`SEARCH_LIMIT` / `OPEN_*` 仍从 `code-tool` 导出，测试断言未改。
- 文档：`docs/adr/0001`–`0003` 记录 TLS 默认、插件侧页令牌、异步索引三条决策（含替代方案与回滚）；README 加二级标题结构；AGENTS 补会话指针规则与 Node 基线单一来源。

### 验证
- `npm run verify`：typecheck / 200 测试 / build / perf guard / pack check 全绿。
- perf guard 实测：`rankRepos` 2.73 ms（预算 12）、`rankBranches` 3.75 ms（20）、冷启动 1.56 ms（25）、热查询 1.41 ms（10）、本地 git 缓存 0 ms（3）。
- 清理 `artifacts/` 下 20 个 0.5.x 归档 tgz（0.5 MB），目录保留。

## 0.7.0 — 2026-12-05

定位链路分层批次：只动本插件内部结构与索引等待方式，节点契约未改。

### 功能
- 索引等待改异步：`INDEX_PENDING` 时立即返回 `status: "indexing"` + `syncStarted` + `retryAfterMs`（60 秒），`/sync` 在后台跑，同一 `repoId`+分支只跑一条；同步不跟随调用方 signal，取消只结束本次工具调用。`Config.asyncIndexing: false` 恢复原「等 `/sync` 完再重试一次」的行为。实测首次 2.0 ms 返回，重复调用 3.3 ms 且不重复同步，1.4 秒后 `ready`（此前最长可挂 90 秒）。
- 本地 git 惰性恢复：`code({repo})` 把 provider 交给 resolver，别名命中时 0 次探测（此前被改回 eager，别名命中也要付三条 git 进程）。

### 工程
- 定位链路拆分：新增 `protocol.ts`（`/repos`、`/branches` 的唯一解析入口）、`catalog.ts`（节点读取、缓存键、可恢复错误折叠）、`repo-stage.ts`（仓库阶段）、`branch-stage.ts`（分支阶段）、`branch-page.ts`（建议窗口与翻页）、`branch-card.ts`（单分支卡与 ticket 发放）、`stage.ts`（共享依赖）。`resolver.ts` 从 592 行降到 92 行，只做参数校验与 stage 分派；`server-api.ts` 与 resolver 里两套 `/repos` 解析、两份 `TRANSPORT_REASONS` 收敛为一套。
- 新增 `perf/guard.mjs` 与 `npm run perf:guard`：5 次中位数、阈值 ×3（rankRepos 300 / rankBranches 1000 / 冷启动 3 次工具调用 / 热路径查询 / 本地 git 缓存命中），纳入 `npm run verify`。
- 新增 `test/contracts.test.mjs`：锁 13 个状态词、`code` 参数集、检索/打开窗口、65 s 与 90 s 预算、目录缓存参数、网关退路范围，以及 `/repos`「一份解析、两种投影」的契约。
- 新增 `test/tls.test.mjs` + 自签名证书 fixture：默认模式可连自签名节点；`tlsVerify: true` 以 `TLS_*` 原因拒绝；`setTlsVerify` 切换只影响下一次请求。
- 测试 185 → 197（新增 contracts 9、tls 3）。

## 0.6.0 — 2026-12-05

功能与工程优化批次（只改插件功能与工程，节点契约与宿主契约未改）。

### 功能
- 检索分页：`/search` 超过 20 条时返回 `more: {cursor, remaining}`，用 `code({cursor})` 续读；页令牌是不可变切片（TTL 10 分钟、上限 50），续页不再请求节点，同一令牌并发读结果一致。
- 批量打开：`code({refs})` 一次打开 1–3 处，逐条返回 `status`，单个引用过期不影响其余。
- 可调窗口：`before` / `after` 调整 `/open` 上下文窗口，默认仍是 20 + 79（共 100 行），上限 300；非法组合回 `invalid` 并带 `expected` / `received`。
- 节点管理：`code_server` 增加 `reset: true`（清除已保存地址，回退到配置值）、`source`（`saved` / `config` / `none`）、`tlsVerify`（`verify` / `insecure`）、`stats: true`（调用数与失败原因分布、接口缓存命中率）。
- 传输与故障分层：`unavailable` 只留给传输层与进程不可达；节点有响应但失败（`SERVICE_FAULT` / `HTTP_ERROR`）改为 `status: "error"`，不再叠加代码网关退路。
- TLS 显式化：默认仍不校验证书，但启动时输出一条 `insecure-transport` WARN，配置新增 `tlsVerify` 开关；审批文案写明证书校验状态。

### 修复
- 并行任务互相覆盖：确认目标改为按 `taskId` 分键，回答卡片沿用发起它的任务；不传 `taskId` 时沿用会话最近确认的目标。此前同一会话里第二个任务确认后会覆盖第一个任务的票。
- 同步预算：`/sync` 的 31 分钟“首次克隆”预算改为 90 秒有界超时，超时转 `indexing`，一次工具调用不再可能挂半小时。
- 本地状态写入：`node.json` / `aliases.json` 改为原子写（tmp + fsync + rename，Windows 对 `EPERM`/`EBUSY` 重试），进程中断不再留下半个 JSON。

### 工程
- 新增 `src/status.ts`（状态与原因唯一来源）、`src/search-page.ts`、`src/limits.ts`、`src/ttl-map.ts`、`src/metrics.ts`、`src/atomic-file.ts`、`src/catalog-cache.ts`、`src/server-api.ts`。
- ticket / ref / 页令牌三处 TTL+容量逻辑收敛到 `TtlMap` 一份实现（读取即前移，满时淘汰最久未用）。
- `src/resolver.ts` 从 874 行降到 593 行：节点读取、卡片构造、展示格式化拆到 `server-api.ts`，状态机保留。
- `/repos`、`/branches` 增加 60 秒短缓存（仅生产装配开启，单测保持关闭）。
- 工具声明 `timeoutMs`（`code` 65 秒、`code_server`/`code_alias` 10 秒），取消语义走宿主协作式预算。
- 脚本：新增 `npm run verify`（typecheck → test → build → pack:check）与 `npm run pack:prune`（默认 dry-run）。
- 文档：新增 `AGENTS.md`（工具契约、状态词、证据不变量、分页与会话、传输与本地状态、验证与发版）；README 补充分页、批量打开、窗口、状态词、TLS 与统计。
- 构建只压空白与语法、保留标识符（堆栈仍可读）：`lib/index.js` 从 105,686 B 降到 97,149 B，新增能力没有推高安装体积。
- 测试从 132 个增加到 179 个：新增 `search-page`、`open-multi`、`concurrency`、`server-config`、`atomic-file`、`catalog-cache`、`metrics`，并更新 `diagnostics`（`transportDown` / `serviceFault`）、`cancellation`（`syncTimeoutMs`）、`matches` 与 `presentation`。

## 0.5.68 — 2026-12-05

### 性能
- 本地 git 探测改为惰性 + 30 秒缓存（`LocalGitCache`）：别名命中时不再启动 git 进程；同一工作目录的第二次 `code({repo})` 从 353–445 ms 降到 30–31 ms。缓存最多 64 个目录，按 TTL 失效，探测失败与无 checkout 的目录同样缓存，取消不写缓存。
- 本地 git 只作为名称加速：缓存过期只会让加速失效并退回远程流程，不会给出错误目标。

### 工程
- 首次建立 git 历史与本 CHANGELOG，作为后续改动的回退点。
- 本机性能基线写入 `docs/perf-baseline.md`。

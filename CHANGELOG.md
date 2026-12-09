# Changelog

本文件从 0.5.68 起记录；0.5.0–0.5.31 没有可追溯的代码历史，对应构建产物已在 0.7.1 清理。

## 0.7.4 — 2026-12-06

结构收敛与上下文预算；节点契约、`code` 参数集与 13 个状态词均未改。

### 修复
- **错误回包单源**：新增 `error-payload.ts`，`code`、`code_server`、`code_alias` 共用 `statusOf()` 推导状态；`code_server`/`code_alias` 失败不再写两条 WARN，`reason`/`retryable` 只在 `aborted` 出现，`nodeUrl` 只在 `unavailable` 出现。
- **索引失败记忆**：后台 `/sync` 失败后 60 秒内，同一仓库/分支的检索直接回 `status: "error"`（带 reason 与 requestId），不再每 60 秒重开一条 90 秒请求；后台失败补一条 WARN，成功或记忆过期后恢复自动索引。
- **同步索引预算**：首次 `/search` 20 秒 + `/sync` 25 秒 + 重试 `/search` 15 秒 = 60 秒 < 65 秒执行预算，原先漏算首搜的 40+25 配置不再可能被宿主截成 `aborted`。
- **分支名一份实现**：新增 `branch-name.ts`，别名写入的 `origin/master` 与 `refs/heads/master` 统一归一为 `refs/heads/master`；`page`/`pageSize` 非法值改回 `status: "invalid"`，不再落到 `optionValue` 报错。
- **分支阶段单一写入**：`setBranchStage` 统一 resolution 与卡片，`branchHint`/`branchTotal` 不再因路径不同丢失；一次确认只拉一次 `/branches`，候选池优先复用已拉取的建议窗口；过期续页不再编造新 taskId。

### 上下文预算
- `/open` 单行 400 字符、单次内容 12,000 字符、3 ref 批量 24,000 字符；回包增加 `contentChars` 与 `contentTruncated`。
- 仓库卡片描述 80 字符、标题 48 字符；`repoAsk`/`branchAsk` 的 `next` 压到约 100/80 字，保留 `optionValue`、`resolutionId` 与翻页提示。
- 新增 `test/result-budget.test.mjs` 锁住检索窗口、仓库卡、单次 open 与批量上限。

### 工程
- `server-api.ts` 拆为 `cards.ts` / `args.ts` / `phrases.ts`，保留兼容 re-export；`defaultAliases` 归入 `alias.ts`。
- `resolve.ts` 拆为 `rank.ts` / `resolution-store.ts`（re-export 保持测试 import 不变）；`pickRepo` 归位 `repo-stage.ts`。
- 删除测试专用导出 `limitMatches`、`transportDown`、`serviceFault`、`SearchNode.setTlsVerify`；分页/标题常量统一到 `limits.ts`，`INDEX_RETRY_MS` 由连接文案派生。
- 测试 227 → 235。

### 验证
- `npm run verify`：typecheck / **235 测试** / build / perf guard / pack check 全绿。

## 0.7.3 — 2026-12-06

按架构评审的 2 个 P2 与 4 个 P3 修复；节点契约、`code` 参数集与 13 个状态词均未改（`BUDGET_EXHAUSTED` 只作为内部原因，对外仍是 `error`）。

### 修复
- **执行级预算**：单次节点请求 65 秒，但一次 `code` 会串行发两次 `/repos`（keyword + 全量兜底），最坏 130 秒超过宿主 75 秒，宿主先中止后只能看到 `aborted`。现在整次调用共享 65 秒 `ExecutionBudget`（宿主预算减 10 秒收尾），每个请求取 `min(自身预算, 剩余预算)`，余额不足 1 秒时不再发请求而是回 `status: "error"` + 可重试的 `next`。预算经 `AsyncLocalStorage` 传递，无预算上下文时行为等同 0.7.2；后台 `/sync` 显式绕过预算（它不被 await）。
- **分支信任边界**：0.7.2 对 `branch` 参数一律 `confirmRequired = false`，模型自行推断的分支名只要唯一命中就直接签 ticket，与 README/注释「推断的分支也要确认」不一致。现在只有卡片上看得见的候选可以直达（`optionValue` 选中，或 `branch` 与候选同名/短名）；卡外分支、以及跟仓库选择一起传的 `branch`，都要再出一次确认卡。唯一例外是卡片没有任何候选（老节点缺 `/branches`、仓库无分支），仍按用户输入交给节点校验。
- **别名坏条目不再整表失效**：`readBook` 逐条跳过非法与重名条目并计数；列表与查询照常可用并回 `skipped`，写操作（保存/替换/删除）在 `skipped > 0` 时拒绝落盘，避免顺手覆盖没读懂的行。

### 变更
- 日志分层：`SearchNode.call` 不再重复 `report`，失败只留一条 `request-finished` INFO 遥测（含 `failed`、`reason`、`durationMs`）；外露失败由 `CodeTool` 的 `onFailure` 统一上报一条带 causes 的 WARN。老节点缺 `keyword` 的正常兼容回退不再产生 WARN。
- 待确认卡片的 TTL/容量常量迁入 `limits.ts`，`ResolutionStore` 改用 `TtlMap`（`put` 指定到期时间、`replace` 不续期、`get({touch:false})` 不前移）；行为与 0.7.2 等价，新增断言钉住「更新候选不延长租期」。

### 工程
- `ttl-map.ts` 增加 `put(key, value, expiresAt)`、`replace`、`get(key, {touch})`；四个 store 共用同一实现，`CatalogCache` 作为 pending 合并的唯一例外写进 AGENTS。
- 新增 `docs/adr/0004-execution-budget.md`、`0005-branch-trust-boundary.md`（含备选与回滚）。
- 新增 `test/budget.test.mjs`（5 例）与 TTL/别名/分支边界用例，测试数 208 → 227。
- `test/contracts.test.mjs` 新增「一次调用的预算覆盖全部请求」断言（`EXECUTION_BUDGET_MS + 保留量 = toolTimeoutMs`、单请求预算仍拿满 65 秒）。

### 验证
- `npm run verify`：typecheck / **227 测试** / build / perf guard / pack check 全绿。

## 0.7.2 — 2026-12-05

按「功能与性能性价比」排序的一批修复；节点契约、宿主契约、`code` 参数集与 13 个状态词均未改。

### 修复
- 预算倒挂：`code` 的宿主预算原先是 `searchTimeoutMs`（65 s），而同步模式的 `/sync` 要 90 s，内层比外层长 25 s，宿主先中止后长索引只会被报成 `aborted`，`indexing` 兜底实际不可达。预算改为分层：`toolTimeoutMs` 75 s（工具）、`searchTimeoutMs` 65 s（单次 `/search` `/open`）、`blockingSyncTimeoutMs` 40 s + `blockingRetryTimeoutMs` 25 s（同步模式）、`syncTimeoutMs` 90 s（后台同步，不被 await）；`test/contracts.test.mjs` 新增「内层必须短于外层」断言。
- Node 基线：`engines.node` 由 `>=18` 改为 `>=18.17`。原声明与实现不符——每个节点请求都用 `AbortSignal.any`（18.17 才引入），18.0–18.16 装得上但必 TypeError。AGENTS 里残留的 `node >= 24` / `0.7.0` 一并对齐，README 补上原因。
- `code_server stats` 的假计数器：`Metrics.cache()` 全仓无调用方，`stats.cache` 却恒为 `{hit:0,miss:0}`，真值在 `catalog.stats()`。删除该字段，缓存命中率只保留一处来源。
- 文档与行为对齐：`/open` 的「三重校验」措辞收窄为「内容与 commit 必校验，节点回显行号窗口时再校验窗口」，并新增一条测试钉住「节点完全不回显行号时按请求窗口接受」这一兼容取舍。

### 性能
- 本地 git 探测改为直读 `.git`（`readGitMetadata`）：读 HEAD、`[remote "origin"]` 的 url、`refs/heads` 与 `packed-refs`，worktree 走 `commondir`；布局不认识（无 `.git`、无 origin、HEAD 读不出）一律回退原来的三条 `git` 进程并返回 `undefined`，绝不自己拼地址。真实仓库 `G:\ai\codex` 实测中位数 **5.5 ms**（三条并行 git 进程 366.7 ms），URL、当前分支、分支集合与 git 输出逐项一致。
- `LocalGitCache` TTL 30 s → 300 s：命中只是名称加速，旧值最坏让加速失效、失配仍回远程确认，因此更长 TTL 不改变目标正确性，只把「每 30 秒一次探测」降到「每 5 分钟一次」。

### 工程
- 状态词单源：`status.ts` 导出 `STATUSES` 常量，`Status` 类型、`STATUS_LABELS` 与 `Metrics` 的白名单都从它派生；此前 `metrics.ts` 手抄了第二份列表，新增状态会被静默记成 `unknown`。
- 删除 `server-api.ts` 里未使用的 `RESOLUTION_ID_PATTERN` 副本，并把文件头说明改成现状（节点读取早已迁到 `protocol.ts` / `catalog.ts`）。
- 契约测试补齐：状态词 13 个与 `STATUSES` 一致、本地 git 缓存 TTL 5 分钟、预算分层不倒挂。
- 新增 `test/local-git-dotgit.test.mjs`：普通仓库、detached HEAD、worktree（`gitdir:` + `commondir`）、packed-refs、无 `.git` 回退、无 origin 回退，共 6 例。

### 验证
- `npm run verify`：typecheck / **208 测试** / build / perf guard / pack check 全绿。
- perf guard 实测（发版门禁那一次运行）：`rankRepos` 2.49 ms（预算 12）、`rankBranches` 4.38（20）、冷启动 1.85（25）、热查询 1.34（10）、本地 git 缓存命中 0（3）。
- 直读 `.git` 与三进程的对比记录在 `docs/perf-baseline.md` §2。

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

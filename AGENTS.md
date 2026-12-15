# AGENTS.md — dsh-code-search 开发约定

本插件（dsh-code-search，当前 0.7.4）是 **host-only 的 DSH 0.2.x 插件**：只注册宿主工具
（`code` / `code_server` / `code_alias`），没有 browser/client 入口、没有连接层。
目标基线：**dsh >= 0.2.2-rc.2 < 0.3.0，node >= 18.17**（`engines.node` 是唯一来源，
实测基线 Node 22.23.2；18.0–18.16 缺 `AbortSignal.any`，不保证可用）。
宿主契约以 `node_modules/@deepseek-ai/*/lib/types/**/*.d.ts` 为准，不猜。

改动前先读本文件；验证只有一个入口：`npm run verify`（typecheck → test → build → tarball 检查）。

## 1. 工具契约

- `code` 是定位、检索、打开的唯一入口。参数分三类：定位（`text` / `repo` / `branch` / `resolutionId` / `optionValue` / `page` / `pageSize`）、检索（`query`）、读取（`ref` / `refs` / `before` / `after` / `cursor`）。新增参数前先看 `test/tool-descriptions.test.mjs` 的字符/token 预算。
- 分支直达只认卡片上看得见的候选：`optionValue` 选中候选，或 `branch` 与候选同名（含短名），才直接签 ticket；卡外分支、以及跟仓库选择一起传的 `branch`，都要再出一次确认卡（`pickBranch` / `pickRepo` 的 `confirmRequired` 必须为 `true`）。唯一例外是卡片没有任何候选（老节点缺 `/branches`、仓库无分支），此时按用户输入交给节点校验。ADR-0005。
- `code` 声明 `isConcurrencySafe: () => true`。这不只是声明：**执行期间不得改父级状态**。会话状态一律按 `sessionKey` 分桶，桶内按 `taskId` 分键；会话级默认目标指针 `session.active` 是唯一例外，且只有显式来源（显式 `taskId`、`ref` 归属、卡片归属、显式 `repo`/`text`）可以写它，`generated` 与 `active` 来源一律不回写，避免工具内部临时编号改写「最近确认的目标」。
- `code_server` 按参数判定并发安全：不传 `nodeUrl` / `reset` 时只读，可与其它调用并行；改地址或清除必须先过 `ctx.approval`，没有审批方就失败关闭（回 `denied`，地址不变）。
- `code_alias` 是本地配置写，默认不并发安全。
- `presentCall` / `presentResult` 必须是纯函数且不抛异常：宿主会在流式阶段和会话回放时反复调用。卡片标题只读 `status.ts` 的标签表，不要在 presentation 里另建一张。

## 2. 状态词与失败分类

- 对外 `status` 只允许 `status.ts` 的 13 个值：`ready` `ok` `indexing` `need_repo` `need_branch` `unknown` `invalid` `expired` `not_found` `denied` `unavailable` `error` `aborted`。新增状态要同时改 `STATUSES`（类型与标签都从它派生）、计数口径和 `test/contracts.test.mjs` 的断言。
- **`unavailable` 只留给传输层与进程不可达**（DNS / 拒绝 / 重置 / 超时 / TLS / 非法响应 / Zoekt 挂 / 依赖不可达）。节点有响应但失败（`SERVICE_FAULT`、`HTTP_ERROR`）是 `error`，只回 `requestId`，**不得**叠加"改用 dsh_hub_code_search"的网关退路——否则一次服务端 500 会把整条链路导向另一套工具。
- 只有 `NOT_CONFIGURED` 与传输层原因允许给网关退路（`allowsGatewayFallback`）；`RESOLUTION_EXPIRED` 映射成 `expired`，不是失败。
- 语义判别只认 `status`，不要让模型读 `why` 判断类型；`why` 是给人看的。

## 3. 证据不变量（不可放宽）

- `commit` 必须是完整 Git 哈希（40 或 64 位十六进制）；短哈希、`HEAD`、`unknown` 一律丢弃并计入 `skipped`。
- `path` 非空白；`line` 是安全正整数。命中全部无效时回 `unknown`，**不能**当作"没有命中"或 `ready`。
- `/open` 的结果必须校验「内容非空」与「`commit` 与请求一致」；节点回显 `startLine`/`endLine` 时，回显窗口还必须落在请求窗口内。任一不符都回 `unknown`，绝不把可疑内容当固定版本证据。老节点完全不回显行号窗口时按请求窗口接受（`test/code-tool.test.mjs` 有断言），这是兼容取舍，不要改成漏校验。
- `ref` 形如 `f_[0-9a-f]{8}`，`resolutionId` 形如 `r_[0-9a-f]{12}`，`cursor` 形如 `q_[0-9a-f]{8}`，`taskId` 形如 `task-YYYYMMDD-8hex`。引用过期回 `expired` 并指向下一步，不要静默换一个。
- 任何把"行号/路径/commit 由模型回传"的方案都不要引入：证据必须由插件自己记住。

## 4. 分页与会话状态

- 检索窗口最多 20 条。超出时插件在**自己的缓存里**做不可变切片，页令牌自带 offset 快照：读取只派生下一页，不推进共享游标，并发读同一令牌必须得到同样结果。**不要**为此给节点新增 offset/cursor 契约。
- 回包大小是契约：检索窗口 ≤20 条；`/open` 单行 400 字符、单次内容 12,000 字符、3 ref 批量 24,000 字符；仓库卡片描述 80 字符、标题 48 字符。所有上限放 `limits.ts`，`test/result-budget.test.mjs` 守着，新增文案不要另写魔法数。
- 页令牌 TTL 10 分钟、上限 50 个；`ticket` 2 小时、`ref` 30 分钟、待确认卡片 10 分钟。TTL 与容量统一在 `src/limits.ts`，四个 store 共用 `src/ttl-map.ts` 一份实现（读取即前移、满则淘汰最久未用），不要再写新的 Map+TTL 循环。待确认卡片走 `TtlMap` 的两个可选能力：`put` 指定到期时间、`replace` 原地换值不续期、`get({touch:false})` 不前移。唯一例外是 `CatalogCache`——它需要合并并发未命中（pending 共享），保留自建实现，只用于 `/repos`、`/branches`。
- 目标确认按 `taskId` 分键：显式 `taskId` → `ref` 归属 → 待确认卡片归属 → 会话最近确认的目标 → 新编号。显式给新仓库/新短语必定新开任务。回答某张卡片必须沿用**发起它的任务**，否则新任务确认后会把旧任务的票覆盖掉（2026-12-05 修过）。
- 换目标只清本任务 ticket；`pending`（暂存的 query）按 `resolutionId` 索引，不要顺手清掉别的任务。

## 5. 节点契约（不可擅自扩展）

- 接口：`POST /repos {keyword?}`、`POST /branches {repoId, gitUrl, keyword?, page?, pageSize?}`、`POST /search`、`POST /open`（≤300 行）、`POST /sync`。
- 预算分层是硬约束：被 await 的节点请求必须**短于**宿主工具预算——`toolTimeoutMs` 75 秒（`code` 的 `timeoutMs`），`searchTimeoutMs` 65 秒，同步模式按阶段预留首次 `/search` 20 秒、`/sync` 25 秒、重试 `/search` 15 秒（合计 60 秒）；后台 `/sync` 不被 await，可用 90 秒。倒挂的后果是宿主先中止，调用方只能拿到 `aborted` 而看不到 `TIMEOUT` / `indexing`。`test/contracts.test.mjs` 有断言守着，改常量必须同步改它。
- 一次 `code` 可能串行两次 `/repos`（keyword + 全量），所以整次调用共享一个 `ExecutionBudget`（65 秒 = 宿主预算 − 10 秒收尾）：每个请求取 `min(自身预算, 剩余预算)`，余额低于 1 秒直接抛 `BUDGET_EXHAUSTED`（`status: error`、可重试、不给网关退路），不再发请求。预算经 `AsyncLocalStorage` 传递，没有 store 时行为等同 0.7.2；后台 `/sync` 显式绕过预算。ADR-0004。
- `/sync` 是有界操作：插件侧 90 秒（`syncTimeoutMs`）。`INDEX_PENDING` 默认**异步**处理：立即回 `status: indexing` + `syncStarted`，`/sync` 在后台跑，同一分支只跑一条。后台失败记入 `syncs` 的失败条目（reason/requestId），`INDEX_RETRY_MS`（60 秒）内同一目标再次检索直接回 `status: error`，不再新开 `/sync`；成功或记忆过期后条目清除。`Config.asyncIndexing: false` 才退回同步等待（等 `/sync` 完成后重试一次 `/search`）。历史上那个 31 分钟的"首次克隆"预算已废弃，不要再加回来。
- 后台同步不跟随调用方 signal：取消只结束本次工具调用，不中断服务端建索引。
- 节点故障语义：`INDEX_PENDING` 触发 `/sync`（默认后台、同分支去重）；其它错误直接上报。
- 老节点缺 `keyword` / `/branches` 时退回全量列表或手输分支；这条兼容路径有测试守着。

## 6. 传输与本地状态

- TLS 默认不校验证书（兼容自签名节点），这是**显式选择**：启动时打一条 `insecure-transport` WARN，`code_server` 回显 `tlsVerify: verify|insecure`；`tlsVerify: true` 才校验证书。不要把默认改成校验（会直接打断现有部署），也不要删掉这条 WARN。
- 换节点/清节点都必须人工批准；审批文案要写清"源码会发往哪个地址、是否校验证书"。
- `node.json` / `aliases.json` 一律用 `writeJsonAtomic`（同目录 tmp + fsync + rename，Windows 上对 `EPERM`/`EBUSY` 重试 3 次）。读路径保持现有降级：文件损坏时不改名、不删除，按"未配置/空别名"处理。
- 不处理跨进程并发写（同一路径同一时刻只有一个插件实例在写）；同步写锁在 Node 单线程下是死代码，不要引入。
- home 解析链（`DSH_HOME` → profiles 反推 → APPDATA → `~/.dsh`）在四个插件里重复实现；本插件不擅自改约定，要改先对齐兄弟插件。

## 7. 缓存与计数

- `/repos`、`/branches` 的短缓存只在生产装配（`index.ts`）开启，TTL 60 秒、上限 64、并发未命中共享同一次请求、失败不缓存。**单测里必须关闭**：`test/resolver*.test.mjs` 断言的是精确的节点调用序列与计数。
- 已知限制：共享 pending 绑定首个调用方的 signal，首个调用方取消会让同批等待者一起失败（pending 随即清除，下一次调用重新发起）。同一会话内的取消通常意味着整体停止，故暂维持此约定；若要支持「单个调用取消不影响同批」，需改成共享请求不带 signal + 每个调用方各自 race，并补并发取消测试。
- 计数只记状态与失败原因（`Metrics`），不落检索内容；原因键有 40 个上限。`code_server stats:true` 是唯一出口，不引入指标库或导出。缓存命中率只有一处来源（`catalog.stats()`），不要在 `Metrics` 里再记一份。
- 日志分层：`SearchNode.call` 只抛不报，失败只留一条 `request-finished` INFO 遥测（含 `failed` / `reason` / `durationMs`）；是否需要 WARN 由决定外露的一层判断——`code` 通过 `CodeTool` 的 `onFailure` 上报一次（带 causes），`code_server` 由 `safeError` 上报一次。被 `catalog` 折叠成回退的正常兼容失败（老节点缺 `keyword`）不得产生 WARN。
- 别名文件逐条容错：读路径跳过非法/重名条目并回 `skipped`，查询好条目照常可用；写路径（保存、替换、删除）在 `skipped > 0` 时拒绝落盘，避免顺手删掉没读懂的行。
- 本地 git 探测（`readGitMetadata`）直读 `.git` 的 HEAD / `[remote "origin"]` / `refs/heads` / `packed-refs`（worktree 走 `commondir`），任何布局不认识都必须回退三条 `git` 进程并返回 `undefined`，不得自己拼地址；它只做名称加速，失败永远不影响主流程。缓存 TTL 5 分钟（`LOCAL_GIT_CACHE_TTL_MS`），旧值最坏让加速失效。

## 8. 验证与发版

- `npm run verify`：`tsc --noEmit` → 全量测试 → esbuild 构建 → 性能守卫（`perf/guard.mjs`，5 次中位数、阈值 ×3） → 打包检查（tarball 只含 `lib/index.js`、`lib/index.js.map`、`cordis.patch.yml`、`package.json`、`README.md`，且 bundle 里不得出现 client/connection 痕迹）。
- 新增行为必须有测试；改状态词、改窗口默认值、改 TTL 都要同步改断言，不要只改实现。预算相关的改动至少跑 `test/budget.test.mjs` 与 `test/contracts.test.mjs`；分支直达规则改动跑 `test/resolver.test.mjs` 的三条边界用例。
- `npm run pack:prune` 只报告历史 tgz，`--apply` 才删除；不要手工 `rm` 打包产物。
- 发版：改 `version` → 写 `CHANGELOG.md` → `npm run verify` → `npm pack`。版本号与 CHANGELOG 必须对应同一次改动。
- Node 基线只在 `package.json engines.node` 写一处：`scripts/node-target.mjs` 由它推导 esbuild target，`test/package.check.mjs` 断言两者一致。不要把版本号再写进 `build.mjs` 或 CI 脚本。

## 9. 模块职责（定位链路分层）

- 改 `/repos`、`/branches` 的字段判定只改 `protocol.ts`：`readRepoList` 是唯一解析点，`readRepoCandidates` / `readRepoEntries` 只是投影。不要再新增第二个 `/repos` 解析器。
- 节点读取、缓存键与可恢复错误折叠只放 `catalog.ts`；`isRecoverable` 有意不等同于 `status.ts` 的 `TRANSPORT_REASONS`（后者面向对外 status，把 `DEPENDENCY_UNAVAILABLE` 也算 unavailable，但那仍允许回退全量列表）。`BUDGET_EXHAUSTED` 在两边都必须不可恢复：预算用完时换接口重试只是多花时间。
- 状态机按阶段分文件：`repo-stage.ts`（别名/本地/模糊/全量/原话、`pickRepo` 仓库确认）、`branch-stage.ts`（别名分支/手输/选项确认）、`branch-page.ts`（建议窗口与翻页）、`branch-card.ts`（单分支卡与 ticket 发放）。`resolver.ts` 只做参数校验与 stage 分派，保持在 100 行以内。
- `server-api.ts` 只是兼容门面：卡片构造在 `cards.ts`、参数与分页在 `args.ts`、回包文案与原话候选词在 `phrases.ts`。新增纯函数请直接放进这三个模块，不要把读盘或状态塞回来。
- `resolve.ts` 也是门面：模糊排序在 `rank.ts`，待确认候选存储在 `resolution-store.ts`；`rank.ts` 不得反向 import 状态机。
- 阶段之间只允许 `repo-stage → branch-stage` 单向依赖；两个阶段都通过 `Stages`（`stage.ts`）拿 catalog、resolutions、tickets，禁止跨文件读对方私有状态。
- 执行预算只在 `budget.ts`：`ExecutionBudget`、`withBudget`、`budgetedTimeout`。节点请求的调用点不要自己算剩余时间；新增会被 await 的节点路径必须走 `index.ts` 装配过的 `callNode`，否则会绕过预算。

## 10. 明确不做（评审批次已确认）

按 path 直读、节点 offset/大窗口、跨仓检索、会话互斥锁、presentCall/toolview 扩展、指标导出、跨进程文件锁。
这些方向都需要同时改节点契约或宿主契约，不属于"只改本插件功能与工程"的范围。
工作集接缝不算此类：它已收口到 `dsh-plugin-kit/workset`（devDependency，随宿主产物打包，不进运行时依赖），本仓只保留声明内容。

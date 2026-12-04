# Changelog

本文件从 0.5.68 起记录；0.5.0–0.5.31 的构建产物已归档到 `artifacts/`，没有可追溯的代码历史。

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

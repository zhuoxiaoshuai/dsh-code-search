# ADR-0004：一次调用的节点请求共享执行预算

## Status
Accepted（0.7.3；0.7.4 补同步模式三段预算；0.8.6 上调时限）

## Context
单次节点请求的预算是 120 秒，宿主给 `code` 的预算是 130 秒。0.7.2 的注释写「宿主预算必须大于所有被 await 的内层请求之和」，但实际只在单请求层面成立：仓库定位在 keyword 零命中时会先查 `/repos?keyword=`、再拉全量 `/repos`，两次串行，最坏各 120 秒。节点「活着但慢」时，宿主会先中止，调用方拿到 `aborted`，看不到 `TIMEOUT` / `indexing` 这类可执行原因。

同步索引模式（`asyncIndexing: false`）还有另一笔账：首次 `/search`、`/sync`、重试 `/search` 三段被 await，旧配置 `40 + 25` 只算了后两段，首次检索吃满 120 秒时总额超出 120 秒执行预算，宿主会先中止。

## Decision
- 每次 `code` 调用创建一个 `ExecutionBudget`（120 秒 = 宿主 130 秒 − 10 秒收尾），通过 `AsyncLocalStorage` 隐式传给节点请求。
- 每个请求的 timeout 取 `min(自身预算, 剩余预算)`；余额低于 1 秒时不再发请求，直接抛 `BUDGET_EXHAUSTED`（`status: error`、可重试、不给网关退路）。
- 后台 `/sync` 不走执行预算：它不被 await，占用的是自己的 180 秒。
- 同步模式按阶段预留：首次 `/search` 40 秒、`/sync` 50 秒、重试 `/search` 25 秒，合计 115 秒 < 120 秒。三段都在宿主中止之前先超时，调用方仍能拿到 `TIMEOUT` / `indexing`。
- 没有预算上下文时（单测直接调用 `CodeTool`）行为与 0.7.2 完全一致。

## Alternatives
- **把单请求预算压到 30 秒**：两次请求能装进 130 秒，但大仓库检索会被误报 TIMEOUT。
- **显式把预算对象穿到 Resolver / Catalog 的 8 处签名**：语义同样正确，改动面更大；ALS 失败时这是备选方案。
- **不改**：依赖宿主的 `aborted`，模型无法区分「取消」与「节点超时」，也无法给出重试路径。

## Consequences
- 正面：任何失败都在宿主中止前变成结构化原因；两次定位请求共享同一个截止时间。
- 负面：一次调用里先跑 119 秒的 keyword 查询后，全量兜底会立刻失败；这是预算本意，`next` 已说明重试方式。

## Amendment（2026-12-15，0.8.6 / 0.8.7）
现场反馈「节点目录或冷索引偏慢时 65 秒不够用」。三个时限按同一比例上调，分层关系不变：
`searchTimeoutMs` 65 → 120 秒、`toolTimeoutMs` 75 → 130 秒、`syncTimeoutMs` 90 → 180 秒。
同步模式三段 0.8.7 起为 40 / 50 / 25 秒（合计 115 秒 < 120 秒预算）。
页面桥的超时同步从 80 秒提到 140 秒，必须始终大于 `toolTimeoutMs`。
只调大内层而不动外层，失败会重新变成宿主 `aborted`，因此不允许单独改一处。

## Rollback
删除 `budget.ts` 与 `index.ts` 的两处包裹、把 `callNode` 的 `budgetedTimeout` 换回原值即可；不需要改节点。

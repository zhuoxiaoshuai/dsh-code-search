# ADR-0003：索引未就绪时异步返回，不再占住工具调用

## Status
Accepted（0.7.0）

## Context
分支首次检索时节点回 `INDEX_PENDING`。旧实现同步等待 `/sync` 完成再重试一次 `/search`，历史上最长挂住 31 分钟；后来把 `/sync` 预算压到 90 秒，仍会占满一次工具调用，模型侧表现为长时间无响应，超时后还会被当成失败。

## Decision
- 默认路径：`INDEX_PENDING` 时立即返回 `status: "indexing"`、`syncStarted`、`retryAfterMs`（60 秒），`/sync` 在后台跑。
- 同一 `repoId + gitUrl + branch` 只跑一条同步，重复调用复用进行中的任务（`syncStarted: false`）。
- 后台同步不跟随调用方 signal：取消只结束本次工具调用，不中断服务端建索引。
- `Config.asyncIndexing: false` 回退为「等 `/sync` 完成再重试一次」的同步行为。

## Alternatives
- **继续扩大 `/sync` 预算**：只是把死等时间拉长，模型上下文里仍是一次无响应的调用。
- **把索引状态做成独立工具**：多一步模型交互，还要新增工具契约与状态词，收益低于成本。
- **首次检索直接失败**：用户会误判为节点故障，且没有重试路径。

## Consequences
- 正面：调用 2ms 级返回；节点建索引不再被调用方取消打断；同分支不会堆叠同步任务。
- 负面：模型必须等 60 秒再用同一参数查询；后台同步失败只在下一次检索时以 `INDEX_PENDING` 暴露，不会主动推送。

## Rollback
配置 `asyncIndexing: false` 即回退到同步重试，不需要发版，也不需要改节点。

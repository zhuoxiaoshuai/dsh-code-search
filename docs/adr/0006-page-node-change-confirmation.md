# ADR-0006：页面改节点用页内二次确认，模型路径仍走宿主审批

## Status
Accepted（0.9.3）

## Context
`code_server({nodeUrl})` / `{reset: true}` 是「把源码发往哪台机器」的开关，AGENTS.md 一直要求必须人工批准。0.8.0 起侧栏页也能改地址，实现是页面桥 `POST /plugins/code-search/tool` → `ctx.tools.execute` → 工具内部 `ctx.approval.request()`。

DSH 0.3 收紧了两件事：
- `approval.request()` 必须处在未结束的对话回合内，回合外**直接抛异常**（`approval.request() outside an open turn: …`）。抛的是普通 `Error`，没有原因码，`describe()` 只能归成 `UNKNOWN`，工具回 `status: error` + 「没有更多可用的原因信息」。
- 没有 `agent` 的调用无处路由审批：`dsh-tools` 自己的 `serviceAsk` 对这种执行直接判 `APPROVAL_UNAVAILABLE`。

页面桥调用正是不带 agent 的那种（`ToolExecutionInput.agent` 可选，只有 agent loop 会填）。于是页面改地址 100% 失败：`ms: 1`，一个 `requestId`，没有任何可读原因。

## Decision
- **模型路径不变**：`execution.agent` 存在时仍调 `ctx.approval.request()`，只有 `allowed-once` 落盘。
- **页面路径改由页面自己确认**：`code_server` 新增 `confirmed` 参数；只有**无 agent** 的调用认这个标记，且必须为 `true` 才写盘，同时留一条 `node-changed-in-page` WARN（目标地址 + TLS 模式 + 会发什么）。
- **页面披露与审批文案同源**：目标地址、仓库名与源码会发往该地址、证书是否校验；非环回明文 http 单独提示。点「确认修改」即视为本人批准这次修改。
- **审批异常不再外溢**：`approveNodeChange` 先判 agent，再 `try/catch` `request()`；`open turn` 类错误归 `outside-turn`，其余归 `unavailable`，都回 `denied` 并留 `node-approval-failed` WARN。异常不许冒到 `execute` 的 catch 里变成 UNKNOWN。
- 缺少确认的页面写入回 `denied`，并在 `next` 里给出两条路：页面点「确认修改」，或对话里让 AI 调 `code_server`。

## Alternatives
- **页面只读、改地址一律回对话**：最保守，但把一个已经做完的页面能力删掉，用户还得回到对话里贴地址。
- **页面直接写 `node.json`（无确认）**：静默改出口，等于把源码发往未知主机，违反 §6 的初衷。
- **给页面签发一次性审批令牌**：宿主没有「预授权令牌」这种输入，`ApprovalOutcome` 也不接受外部传入的 `allowed-once`。
- **让桥在回合内执行**：宿主没有对外开放「开一个回合」的 API。

## Consequences
- 正面：页面改地址可用，且有披露、有确认、有 WARN 审计；模型路径的安全边界一点没松（`confirmed` 对带 agent 的调用无效）。
- 负面：`execution.agent === undefined` 成了「页面来源」的判据，依赖宿主「桥调用不带 agent」这一事实；宿主若改成给桥补 agent，页面会退回 `denied` + 「不在回合内」的提示，不会静默写入。
- 负面：页面确认与宿主审批是两套 UI，文案需要人工保持同源（测试只盯着 WARN 里的地址与 `why`）。

## Rollback
删掉 `code_server` 的 `confirmed` 分支与页面二次确认块，恢复「页面改地址必过 `ctx.approval`」即可——代价是页面改地址在 0.3 上继续不可用。
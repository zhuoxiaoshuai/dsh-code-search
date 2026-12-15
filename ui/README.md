# dsh-code-search 本地控制台

这是插件的本地联调页，不是 DSH 客户端内置 UI。插件本身注册 `code` / `code_server` / `code_alias` 三个宿主工具，并从 0.8.0 起自带 DSH 侧栏「代码检索」页（`src/client/`）；这里的 `ui/` 是另一套独立联调台，用来观察工具的真实回包，不随 npm 包发布。

## 启动

```powershell
cd G:\ai\DSH\dsh-code-search
npm run build
node --experimental-strip-types --no-warnings ui/server.mjs
```

打开 `http://127.0.0.1:4318`。需要 Node 22.23.2 以上；当前实测 Node 22.23.2。

页面默认连进程内的演示节点（`demo://code-search-fixtures`），也可以在「工具」页切到真实节点。演示数据是虚构的，但每次操作都落到真实的 `CodeTool.execute`，不是前端 mock。

## 页面

- 概览：仓库数、分支数、调用计数、最近回包、DSH 联调状态。
- 仓库：仓库卡片、10 条一页的候选窗口、过滤。
- 分支：仓库切换、建议分支卡片、全量分支表。
- 检索：20 条窗口、续页、状态横幅、原始回包。
- 文件：按 `ref` 打开固定版本，前后行窗口、批量打开。
- 工具：`code_server` 节点信息、计数、节点切换、`code_alias` 增删与冲突。
- DSH 联调：从 `ui/dsh-e2e.json` 读取 DSH 事件流，展示真实模型发出的 tool_call 与回包。
- 自检：21 条契约检查、13 个状态演练、粘贴回包检查。

## 两种验证层级

页面上的普通操作：

```text
页面 → /api/code → CodeTool.execute → SearchNode
```

这能验证插件实现、参数校验和节点回包，但绕过了 DSH 的工具注册与 Agent 调用层。

DSH 联调：

```text
DSH 宿主 → 模型 tool_call → code / code_server / code_alias
        → 插件执行 → 回包 → 模型继续决策
```

`ui/dsh-e2e.json` 保存的就是后者：7 次真实 `tool_call`，从 `need_repo` 走到 `ready`、检索、按 `ref` 打开。页面只读这个证据文件，不在页面里伪造调用。

## 复现 DSH 联调

测试 profile 是 `%USERPROFILE%\.dsh\profiles\code-search-e2e`，基于 headless profile，装了插件并指向本地 HTTP 演示节点。启动演示节点：

```powershell
node --experimental-strip-types --no-warnings ui/fake-node.mjs
```

另开一个终端，运行真实模型。密钥只放在进程环境，不写入 profile：

```powershell
$env:FINNO_API_KEY = '<模型密钥>'
dsh --profile code-search-e2e --json '<联调提示词>' *> "$env:TEMP\dsh-e2e.jsonl"
node ui/dsh-e2e.mjs "$env:TEMP\dsh-e2e.jsonl"
```

`ui/dsh-e2e.mjs` 只解析 `--json` 事件流里的 `tool_call` / `tool_result` / `final`，不调模型，也不接触密钥。当前证据对应 `DeepSeek-V4.1-Flash-1017`、节点 `http://127.0.0.1:4319`、会话 `session-f5748c19-5032-41dc-8540-6fa03d84d29b`；`dsh-e2e.json` 不含密钥。

这份证据是 0.7.21 时期的历史快照，**不代表当前版本**。当前版本的宿主兼容以 `npm run smoke:host`（`scripts/sdk-smoke.mjs`，用宿主真实 `dsh-tools` 跑完整链路）为准。

## 边界

- `ui/` 不在 npm 包的 `files` 白名单里，不进 tarball，不影响 `npm run verify`。
- 这一套页面不注册进 DSH 客户端；DSH 内置的侧栏页在 `src/client/`，由 `dsh.client` manifest 注入，两者互不复用代码。
- 自检会临时创建 `selfcheck` 会话与别名库，跑完即弃，不改当前页面目标。

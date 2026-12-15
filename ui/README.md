# dsh-code-search 本地控制台

这是插件的本地联调台，不是 DSH 客户端内置 UI。插件本身注册 `code` / `code_server` / `code_alias` 三个宿主工具，并从 0.8.0 起自带 DSH 侧栏「代码检索」页（`src/client/`）；这里的 `ui/` 是另一套独立联调台，用来观察工具的真实回包，不随 npm 包发布。

**没有演示节点、没有假数据。** 页面上的每次点击都会打到真实节点的 HTTP 接口；节点没配好就直接报错，不会拿虚构仓库糊过去。

## 启动

```powershell
cd G:\ai\DSH\dsh-code-search
npm run build
$env:CODE_SEARCH_NODE = 'http://127.0.0.1:6070'   # 你的 Zoekt/兼容节点地址
node --experimental-strip-types --no-warnings ui/server.mjs
```

打开 `http://127.0.0.1:4318`。需要 Node 22.23.2 以上。

也可以不设环境变量：启动后进「工具」页填节点地址再点「连接节点」；地址会先规范化，非法地址当场拒绝。设置了 `CODE_SEARCH_TLS_VERIFY=1` 才会校验证书，默认与插件一致（不校验，兼容自签名）。

## 页面

- 概览：仓库数、分支数、调用计数、最近回包。
- 仓库：仓库卡片、10 条一页的候选窗口、过滤。
- 分支：仓库切换、建议分支卡片、全量分支表。
- 检索：20 条窗口、续页、状态横幅、原始回包。
- 文件：按 `ref` 打开固定版本，前后行窗口、批量打开。
- 工具：`code_server` 节点信息、计数、节点切换、`code_alias` 增删与冲突。

## 验证层级

页面上的普通操作：

```text
页面 → /api/code → CodeTool.execute → SearchNode → 真实节点
```

这能验证插件实现、参数校验、协议解析和节点回包，但绕过了 DSH 的工具注册与 Agent 调用层。要验证后者，直接在 DSH 客户端里用侧栏「代码检索」页或对话调工具。

## 说明

- 别名库放在临时目录：页面上写别名不会碰 DSH 的真实 `aliases.json`。
- 节点地址只存在这个预览进程里，不会写 `node.json`；要改 DSH 实际用的地址，请在 DSH 里操作（模型调用走宿主审批，页面里走二次确认）。
- 没有 `ref` 缓存、没有前端 mock：所有列表与内容都是当次节点回包。
# Changelog

本文件从 0.5.68 起记录；0.5.0–0.5.31 没有可追溯的代码历史，对应构建产物已在 0.7.1 清理。

## 0.9.43 — 2026-12-24

内嵌代码检索助手 + 插件帮助工具与操作手册；节点契约、`code` 参数封闭集（14 个）与 13 个状态词均未改。

### 新增
- **只读帮助工具 `code_help`**：新增 `src/help.ts`（纯函数、无 IO），提供 13 个帮助主题（插件是什么、快速上手、节点、仓库与分支确认、检索翻页、打开续读、别名、侧栏页面、助手答疑、状态词、上限与有效期、AI 工具参数速查、常见问题排查）、按当前注册工具面生成的能力概览与工具目录，以及 `query` 关键词匹配（全词命中、相关度排序、最多返回 5 个主题正文并报告省略数）。未知参数 / 非字符串参数回 `INVALID_ARGUMENTS`，未知 `topic` 回 `UNKNOWN_TOPIC` 与主题列表，不静默降级。不访问节点、不发请求，`isConcurrencySafe: () => true`。
- **内嵌「代码检索助手」**：右侧栏页面右上角「助手」进入基于 `src/chat-kit/` 公共装配的聊天面板，只允许调用本插件工具；自动注册助手记忆工具 `code_search_memory`（保存在 `<DSH_HOME>/code-search/assistant-memory.json`，按插件隔离，≤30 条、每轮注入 ≤1500 字符）。宿主 `inject` 增加 `webServer`，客户端依赖增加 `dsh-client-ui-chat` 与 `dsh-api-session-controller`。
- **操作手册 `docs/操作手册.md`**：面向客户的任务型手册（是什么、六步上手、逐页签操作、助手答疑、状态词与上限表、按现象排查），步骤使用确切界面文案；随包发布，并与 `code_help` 主题同步维护。

### 调整
- `CODE_SEARCH_AI_TOOL_NAMES` 增加 `code_help`（`code` / `code_server` / `code_alias` / `code_help`，加自动注册的 `code_search_memory`）；页面工具桥仍只允许 `code` / `code_server` / `code_alias`。
- 助手首页推荐问题增加「这个插件是什么？怎么操作？」入口；空态说明与输入框占位覆盖插件用法与报错排查。回答能力 / 操作 / 排障问题由助手调用 `code_help` 查帮助，不把能力清单写进系统提示词。
- 工作集声明的 `tools` 补齐为插件全部四个工具（`code` / `code_server` / `code_alias` / `code_help`）：此前只声明 `code`，记录页与预设目录会把其余三个工具归到自动发现的 `code` 分组；字段级 `tools` 仍只作用于 `code`。
- 文档同步：README 增加助手与帮助行、操作手册链接；AGENTS / docs/development 更新模块职责、助手与帮助约定。

### 测试
- 新增 `test/help.test.mjs`（9 条）：主题集合与字段完整性、每个主题标题在 `docs/操作手册.md` 中有一节、手册覆盖全部工具名与状态词、topic/title 查找、query 全词匹配与排序、回执（概览 / 单主题 / 命中 / 空命中 / 未知 topic）、宽泛查询截断、工具目录、参数校验（拒绝未知与非字符串参数）、白名单与描述预算。
- 新增 `test/workset-declaration.test.mjs`（1 条）：工作集声明登记全部四个插件工具且不含 `code_search_memory`，字段级 `tools` 仍只有 `code`。
- 更新 `test/package.check.mjs` 与 `test/cancellation.test.mjs`：工具清单含 `code_help` 与 `code_search_memory`，打包清单含 `docs/操作手册.md`，并实际执行 `code_help` 验证概览与查询回包。
- 全量 264 项测试通过。

## 0.9.32 — 2026-12-21

版本收口与工程门禁补齐；相对 0.9.26 无功能改动，节点契约、`code` 参数封闭集与 13 个状态词均未改。

### 工程
- 新增 `.github/workflows/ci.yml`：push 到 `master` 与 PR 触发 `npm ci` + `npm run verify`；Node 版本由 `node-version-file: package.json` 读取 `engines.node`，不在工作流里另写版本号。
- 新增 `test/client-render.test.mjs`（3 条）：用 esbuild 现场转译 TSX 后以 `react-dom/server` 渲染 `CodeSearchPage` 首屏与 `StatusPill` / `Exchange` / `LogDrawer`，补客户端渲染层冒烟，不新增依赖。全量 254 项测试通过。
- 文档：README 修正 vendor 的 plugin-kit 文件名（`0.4.0`），版本徽章、安装示例包名与测试数同步；AGENTS / docs/development 同步当前版本与测试数。
- 版本：0.9.27–0.9.31 是本地试装时的空版本号提升，无对应改动；本版统一收口为 0.9.32，并重打安装包。

## 0.9.26 — 2026-12-18

调查闭环增强：单文件续读 + 零命中搜索式引导。节点契约、`code` 参数封闭集（14 个）与 13 个状态词均未改。

### 新增
- **单文件续读**：`code({ref})` 成功回包新增 `more: {next?, prev?}`，值是同形 `f_` 续读引用，直接 `code({ref})` 打开同一 commit/path 的相邻窗口（≤300 行/窗口，沿用 12,000 字符裁剪与批量 24,000 字符预算）。窗口从实际交付到的行接续（含字符裁剪的 head/tail 两种省略），不重不漏；向上在首行之前有内容时发 `prev`，向下只在字符裁剪省略了行或节点 `truncated === true` 时发 `next`，老节点无 `truncated` 不猜文件末尾。
- 续读引用记录在 `ResultStore` 里（`ResultRecord.span`，复用 30 分钟 TTL / 500 条上限），沿用原命中的 repoId / gitUrl / branch / commit / path / line / taskId；打开续读引用忽略合法的 `before` / `after`（非法值仍 `invalid`）；空续读窗口回 `unknown` 并提示可能已到文件末尾，不放宽证据不变量。见 ADR-0007。
- **零命中引导**：新增 `src/query-hint.ts` 纯函数，0 命中时按查询式形态在 `next` 里给出 ≤3 条具体改写（去 `sym:`、去 `file:` / `-file:`、`case:yes` → `case:no`、去正则元字符、缩到单个标识符），条数上限 `ZERO_HIT_HINT_MAX` 在 `limits.ts`。

### 测试
- 新增 `test/open-continuation.test.mjs`（8 条）：前后续读不重不漏并回到第 1 行、字符裁剪 head/tail 两种接续、老节点不猜 next、续读忽略 before/after、空续读窗口、并发读与 task 归属、批量 refs 混用。
- 新增 `test/query-hint.test.mjs`（4 条）：限定符 / 正则 / 多词 / 兜底与 0 命中集成 next。
- 全量 251 项测试通过。

### 文档
- 新增 `docs/adr/0007-open-continuation.md`；README / AGENTS / docs/development 同步；包清单加入新 ADR。

## 0.9.11 — 2026-12-16

修分支候选只列本地已下载分支：`code({repo})` 命中本地检出时直接拿 `.git/refs/heads` 当分支候选，
远端还没 fetch 过的分支不会出现在确认卡片里。

### 修复
- 分支候选统一来自节点 `POST /branches`（节点用 `ls-remote --heads` 读远端全量分支，`lastUpdated` 只标注是否已下载）；删除 `repo-stage.ts` 的 `localHit` 捷径，不再读本地检出 `refs/heads`。
- 随之移除 `src/local-git.ts`、`LocalGitCache` 与 `code({repo})` 的本地探测装配（`index.ts` / `code-tool.ts` / `resolver.ts`）；它原先唯一的用途就是这条本地分支捷径，且会让候选不完整。
- `docs/perf-baseline.md` 的本地 git 探测章节与 `perf/guard.mjs` 的本地缓存基准标记为历史/移除。

### 测试
- `test/resolver.test.mjs` 新增 2 条回归：远端独有分支（未下载）会出现在候选并可被选中；带远端独有分支线索时按 `/branches` 结果出确认卡。
- 删除 `test/local-git*.test.mjs` 与 `contracts.test.mjs` 的本地 git TTL 断言；全量 239 项测试通过。

## 0.9.10 — 2026-12-16

侧栏页只保留右侧栏页签，不再在聊天输入框下方重复占一个入口按钮。

### 变更
- `registerSidebarPage` 传 `entry: false`，去掉宿主自动注册的 `conversation.input.left` 按钮；右侧栏的「代码检索」页签与图标保持不变。
- `package.check` 增加断言：client 源码必须带 `entry: false`，避免以后误加回输入框入口。

## 0.9.9 — 2026-12-16

修正页面把「节点有响应但请求失败」一律标成「节点不可达」的问题。

### 修复
- 连通性标签改读 `probe.status`：`error`（如 HTTP 400/500）显示「执行失败」，`unavailable`（拒绝连接、超时）才显示「节点不可达」。此前所有 `reachable: false` 都回退到 `unavailable`，与同一行的「节点已响应」自相矛盾。
- 连通性文案同步区分：`节点有响应，但请求失败 · why` / `不可达 · why` / `未测试，还没有配置节点地址`。

## 0.9.4 — 2026-12-16

`code_server` 不再只回显配置里的地址：每次调用都真的向节点发一次 `/repos`，`reachable` 才是校验结论。

### 修复
- 只读回显会把「配了个死地址」显示成成功（页面 `ms: 1`、地址正常、其实一个包都没发）。现在读路径固定发一次 `POST /repos {keyword: "dsh-code-search"}`（5 秒超时），回包带 `reachable`、`probe.path`、`probe.ms`、成功时的 `probe.repos`；失败时带 `status` / `why` / `next` / `requestId`。
- 写入地址后同样对新地址做这次校验：`saved: true` 只代表写盘成功，`reachable: false` 说明节点连不上，两个结论分开给。
- 未配置地址时不发请求，直接回 `reachable: false` + 「还没有配置节点地址」。

### 变更
- `code_server` 超时从 10 秒提到 15 秒（一次 5 秒校验 + 审批余量）。
- 校验失败计入 `stats.status`（不再一律记 `ok`），`code_server stats:true` 能看到真实失败次数。
- 页面：「校验节点并读别名」按钮；服务端地址块显示 `连通性：可达 · /repos N ms · 返回 M 个仓库` 或 `不可达 · 原因`。

### 测试
- 补 3 条：本地桩节点返回仓库列表时 `reachable: true` 且 `probe.repos` 正确、端口关闭时 `reachable: false` + `unavailable` + 有 `requestId`、未配置时明确说没配。

## 0.9.3 — 2026-12-15

修侧栏页改地址必然失败：页面桥调用 `code_server({nodeUrl})` 一直回 `status: error` + UNKNOWN。

### 根因
- 宿主审批要求调用处在未结束的对话回合内。页面桥走 `ctx.tools.execute` 时**不带 agent**，`approval.request()` 会直接抛 `outside an open turn`；`dsh-tools` 自己的 `serviceAsk` 对无 agent 的调用也是判 `APPROVAL_UNAVAILABLE`。异常冒到 `execute` 的 catch 后被 `describe()` 归为 UNKNOWN，于是页面只拿到一句「没有更多可用的原因信息」。

### 修复
- `approveNodeChange` 先判 `execution.agent`：没有 agent 直接回 `outside-turn`，不再调 `approval.request`；`request()` 抛错也在这里吞掉（`outside-turn` / `unavailable`），并留一条 `node-approval-failed` WARN（带原始 message）。异常不再冒到工具层变成 UNKNOWN。
- 页面改地址改成页内二次确认：`code_server` 新增 `confirmed` 参数，页面点「确认修改」后才带 `confirmed: true`；工具侧只对**无 agent 的调用**认这个标记，并留一条 `node-changed-in-page` WARN（含目标地址、TLS 模式）。模型调用即使传 `confirmed: true` 也必须过宿主审批。
- 缺确认的页面写入回 `denied`，并说明「在页面里点确认修改」或「在对话里让 AI 调 `code_server`」，地址保持原值。

### 说明
- 审批口头径不变：`allowed-once` 才落盘，`denied` / `cancelled` / `unavailable` 都保持原值。
- 页面新增披露行：目标地址、会发什么（仓库名与源码）、证书是否校验；非环回的明文 http 仍单独提示。
- 补 4 条测试：页面缺确认被拒且不碰审批、页面确认后写入并留 WARN、`confirmed` 不能替模型跳过审批、审批抛错回 `denied` 而不是 UNKNOWN。

### 开发工具（`ui/`，不随包发布）
- 删除演示节点与全部假数据：`ui/fake-node.mjs`、`ui/fixtures.mjs`、`ui/dsh-e2e.json`、`ui/dsh-e2e.mjs`、`ui/selfcheck.mjs`。
- 控制台只连真实节点：`CODE_SEARCH_NODE` 或页面里填地址后连接；未配置回 `NOT_CONFIGURED`，节点不在回 `CONNECTION_REFUSED`，不再拿虚构仓库兜底。
- 页面移除「DSH 联调」「自检」「切回演示节点」三个入口，保留概览/仓库/分支/检索/文件/工具六页。
- `smoke:host` 同步改成覆盖两条来源（页面无确认被拒 → 页面确认写入 → 模型调用过审批 → 页面确认清除），在桌面版 0.3.0-rc.1 的 `dsh-tools@0.3.0-rc.1` 上跑通；`package.check` 的 tarball 清单加入 ADR-0006。

## 0.9.2 — 2026-12-15

修一处安全可见性错误，并把清单元数据补到宿主真正读取的字段上。

### 修复
- 侧栏页 TLS 回显按布尔判断，而 `code_server` 回的是 `'verify' | 'insecure'`：字符串 `'insecure'` 恒为真，默认不校验证书的节点会被显示成「校验证书」。改为 `tlsText()` 只认两个字面值，`contracts.ts` 的字段类型同步从 `boolean` 改成 `'verify' | 'insecure'`。
- 这个分支此前没有测试覆盖；补一条：布尔值、大小写变体、`undefined` 都必须落到 `undefined`，不许再被当成「已校验」。

### 变更
- 兼容区间改两段式 `>=0.2.2-rc.2 <0.3.0 || >=0.3.0-0 <0.4.0`（peer 同理）。单段 `>=0.2.2-rc.2 <0.4.0` 在标准 semver 下收不到 `0.3.0-rc.1`——预发布版本只有在区间内含同号预发布比较符时才匹配。宿主侧靠 `includePrerelease` 侥幸通过，npm/pnpm 的 peer 校验会报 unmet。
- 清单元数据补齐宿主实际读取的字段：`locale/en.json`、`locale/zh.json`（`{"meta":{"title","description"}}`）、`assets/icon.svg`；`exports` 增加 `./locale/*.json`，根 `icon` 指向图标。依据是 app-boot 的 `readPluginMeta`：读 `<pkg>/locale/*.json` 与根 `icon`，图标限 SVG/PNG/JPEG/WebP 且 ≤256 KiB。
- `scripts/sdk-smoke.mjs` 接入 `npm run smoke:host`（仍需 `DSH_SDK_NODE_MODULES` 指向宿主依赖目录）。

### 说明
- 0.9.1 未单独记录，只有版本号推进，改动并入本节。
- `readPluginMeta` 只读 `meta.title` / `meta.description`，没有 `detail` 字段；清单里不要再补宿主不认的键。

## 0.9.0 — 2026-12-15

发版阻塞项收敛：安装链路、兼容声明与文档口径。节点契约、13 个状态词、预算分层与页面行为均未改。

### 修复
- 删除 `dependencies` 里的自引用（`file:D:/dev-cache/…/dsh-code-search-0.8.0.tgz`）。源码从未 `import` 本包，它只会让干净机器安装失败，并把 `node_modules` 钉在 0.8.0 副本上。
- `vendor/dsh-plugin-kit-0.3.2.tgz` 纳入版本库。`.gitignore` 里早有放行规则，但文件从未 `git add`，换机后 `npm install` 必失败。
- `test/package.check.mjs` 补三类断言：`file:` 依赖必须存在且被 git 跟踪；tarball 清单必须含 `docs/`；README 相对链接必须在包内可达。原先「断言 `engines.dsh === undefined`」反转为「断言等于声明值」。
- 启动日志补两条 WARN：地址来自配置（启动即生效、未经人工审批）、非环回地址使用明文 http。默认行为与 ADR-0001 不变。

### 变更
- `engines.node` 由 `>=18.17` 提到 `>=22.23.2`（实测基线）；esbuild target 随之从 `node18` 变 `node22`。
- 新增 `engines.dsh: ">=0.2.2-rc.2 <0.4.0"`；peer `@deepseek-ai/dsh-tools` 由 `*` 收紧为 `>=0.2.3-alpha.2 <0.4.0`。
- devDependencies 对齐宿主：`@deepseek-ai/dsh-tools` / `dsh-agent` / `dsh-session` 等切到 `^0.3.0-rc.1`，cordis 切到 `^4.2.0`。桌面版 0.3.0-rc.1 的加载冒烟记录见 `docs/development.md`。
- `docs/` 与 `AGENTS.md` 进入发布包，README 里的相对链接不再指向包外。
- 侧栏页主按钮改用 `--dsw-alias-brand-primary` / `--dsw-alias-label-primary-inverted`，`#0f766e` 只作兜底。

### 说明
- 0.8.8–0.8.9 未单独记录，改动并入本节；0.8.x 的侧栏页、工具桥与 workset 字段在 0.8.0 条目下已有描述。
- 根目录遗留的 0.7.12 / 0.8.6 tgz 已清理，只保留最近一个历史包。

## 0.8.7 — 2026-12-15

同步模式（`asyncIndexing: false`）的三段预算同步上调；异步模式与节点契约不受影响。

### 变更
- `blockingSearchTimeoutMs` 20 → 40 秒、`blockingSyncTimeoutMs` 25 → 50 秒、`blockingRetryTimeoutMs` 15 → 25 秒，合计 115 秒，仍短于 120 秒执行预算。
- `test/contracts.test.mjs` 的三段合计断言同步改为 115 秒。

## 0.8.6 — 2026-12-15

节点时限整体上调，预算分层不变；节点契约、参数集与状态词均未改。

### 变更
- `searchTimeoutMs` 65 → 120 秒，`toolTimeoutMs` 75 → 130 秒（仍保留 10 秒收尾），`syncTimeoutMs` 90 → 180 秒；同步模式三段仍为 20 / 25 / 15 秒（合计 60 秒）。
- 页面工具桥 `TOOL_BRIDGE_TIMEOUT_MS` 80 → 140 秒，保证长于 `toolTimeoutMs`，页面验收不再先于工具超时。
- 同步更新 `test/contracts.test.mjs`、`test/matches.test.mjs`、`test/cancellation.test.mjs` 与 ADR-0004 的数字。

## 0.8.0 — 2026-12-14

从 host-only 工具插件扩展为同一个 DSH 插件内的「三个工具 + 原生客户端页面」；节点契约、`code` 参数集与 13 个状态词均未改。

### 新增
- **DSH 侧栏「代码检索」页**：原生 React 页面，覆盖目标确认、代码检索、按 `ref` 打开、`code_server` / `code_alias` 只读查看、节点地址保存/清除和页面级验收；页面所有业务动作都走已注册工具。
- **通用工具桥**：`POST /plugins/code-search/tool`，只接受 `{name,args}` 且只允许 `code` / `code_server` / `code_alias`；`auth: 'required'`，64KB 请求体、2MB 响应体、30 秒读体超时。桌面 `dsh-app://` 请求直接走 `ctx.webServer.register`，不再使用 kit 的 `registerJsonRoute`。
- **请求/返回值同屏**：页面顶部固定显示最近一次调用的请求值与完整返回值，回包日志与验收步骤也保留每一步 request/response，排障时能直接对上工具契约。
- **节点地址可读可改**：读 `code_server {}` 不需要审批；保存地址或 `reset:true` 仍必须过 `ctx.approval`，被拒绝或没有审批方时地址保持原值。
- **页面只留一处原始回包**：目标页去掉与「最近一次调用」重复的内部状态 JSON；别名改为紧凑列表（名字、分支、仓库地址），写别名仍只在工具层做。

### 工程
- 新增 `src/client/`、`scripts/build-client.mjs`、`lib/client.js`；React 以 peer dependency 交给宿主模块表，插件 bundle 不打包 React。
- `package.json` 增加 `./client` export、`dsh.client` manifest、`pluginKit` 页面声明与 `build:client` 脚本。
- `test/package.check.mjs` 改为校验 host + client 双产物：client bundle 通过 `window.__ModuleLoader__` 注册、不打包 react-dom，tarball 含 `lib/client.js` 与 map；host bundle 仍不得出现 client/connection 痕迹。
- 测试 241 项全绿；`npm run pack:check` 通过。

### 已知边界
- 换节点需要 DSH 宿主审批；页面没有 Agent 时审批方是否可用取决于宿主，不可用时 `code_server` 回 `denied` 且地址不变。
- 页面验收只覆盖当前节点与页面链路，不替代 `npm test`、`npm run pack:check` 和真实模型 headless 会话。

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

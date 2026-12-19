# DSH 代码检索（`dsh-code-search`）

给在 DSH（DeepSeek Harness）会话里干活的人和 AI 用：要回答「这段代码在哪、这一行在某个固定
commit 上长什么样」，不用切出 IDE，也不让模型去猜仓库、分支、路径或 commit 哈希。

插件提供一个右侧栏页签「代码检索」和三个宿主工具。检索节点由**你自己**部署（Zoekt 兼容），
插件负责和你一起确认仓库与分支，然后把命中固定到完整的 Git commit 上。

![version](https://img.shields.io/badge/version-0.9.30-blue)
![license](https://img.shields.io/badge/license-Apache--2.0-green)
![node](https://img.shields.io/badge/node-%3E%3D22.23.2-339933)
![DSH](https://img.shields.io/badge/DSH-%3E%3D0.2.2--rc.2%20%3C0.4.0-5B5BD6)
![search](https://img.shields.io/badge/index-your%20own%20Zoekt%20node-00ADD8)
![tools](https://img.shields.io/badge/tools-3-blueviolet)

[English（`README.md`）](README.md) | 中文（仅仓库可见，不在 npm 包里）

本文件、`package.json` 与 `npm pack` 产物里的版本号都是 `0.9.30`；这个数字是什么、不是什么，
见[版本与兼容](#版本与兼容)。

## 目录

1. [截图状态](#截图状态)
2. [为什么用它](#为什么用它)
3. [前置条件](#前置条件)
4. [安装](#安装)
5. [最快三步](#最快三步)
6. [首次使用](#首次使用)
7. [侧栏页面说明](#侧栏页面说明)
8. [工具](#工具)
9. [状态词](#状态词)
10. [权限与凭证](#权限与凭证)
11. [本地文件](#本地文件)
12. [Zoekt 节点契约](#zoekt-节点契约)
13. [故障排查](#故障排查)
14. [救急路径](#救急路径)
15. [版本与兼容](#版本与兼容)
16. [开发](#开发)
17. [已知边界](#已知边界)
18. [本地联调台（`ui/`）](#本地联调台ui)
19. [文档](#文档)
20. [许可](#许可)

## 截图状态

本仓没有任何截图。2026-12-20 核对：树内没有 `.png` / `.jpg` / `.webp`，也没有任何文档引用图片。
侧栏页面改由[侧栏页面说明](#侧栏页面说明)逐元素描述。补一张真实宿主截图本轮是 **NOT_RUN**
（沙箱里没有 DSH 宿主）。

## 为什么用它

- **目标是被确认的，不是猜出来的。** 仓库/分支推断一律回一张带 `optionValue` 的卡片；只有分支已经
  出现在你正在回答的那张卡片上才会跳过确认。分支来自节点的 `/branches`（底层 `ls-remote --heads`），
  所以远端还没 fetch 下来的分支也在候选里。
- **证据可固定。** 每条命中都带完整的 40 位或 64 位 commit。内容为空、节点回显的 commit 与请求
  不一致、回显行号窗口落在请求窗口之外，任一情况都回 `unknown`（`src/open-flow.ts:224-298`）。
- **源码只发往你选定的一个地址。** 没有第三方索引、没有托管 API：一次操作一个 `POST`，发给你自己的
  节点。改这个地址需要人工批准（对话里走宿主审批，页面里走二次确认）。
- **上下文有上限。** 每次检索 20 条、预览 240 字符、单行 400 字符、单次打开 12,000 字符、3 个 ref
  批量 24,000 字符，全在 `src/limits.ts`，而不是把节点回包整段塞进对话。
- **零命中给可执行建议。** 没命中时按查询式形态在 `next` 里给最多 3 条具体改写（去 `sym:` /
  `file:`、`case:yes` → `case:no`、去正则元字符、缩到单个标识符；`src/query-hint.ts`）。

## 前置条件

| 项 | 值 | 出处 |
|---|---|---|
| DSH 宿主 | `>=0.2.2-rc.2 <0.3.0 \|\| >=0.3.0-0 <0.4.0` | `package.json` 的 `engines.dsh` |
| `@deepseek-ai/dsh-tools` | `>=0.2.3-alpha.2 <0.3.0 \|\| >=0.3.0-0 <0.4.0` | `package.json` peer |
| React | 19.x，由宿主提供，不打包进插件 | `package.json` peer |
| Node | `>=22.23.2`（实测基线，不是理论最低值） | `package.json` 的 `engines.node` |
| 检索节点 | **需要你自己准备**——实现 5 个接口的 Zoekt 兼容 HTTP 节点 | [Zoekt 节点契约](#zoekt-节点契约) |

版本区间写成两段，是为了让标准 semver 的 npm/pnpm 也能收下桌面宿主实际在跑的 `0.3.0-rc.x`。
已验证的组合：DSH 0.3.0-rc.1 + `dsh-tools@0.3.0-rc.1`（冒烟记录见
[`docs/development.md`](docs/development.md)）。本轮文档整理没有起宿主，所以宿主兼容按「已声明、
此前冒烟过」处理，不按本轮实测（**NOT_RUN**）。

## 安装

两条路径，最后都是同一条命令：装**你自己从这个仓打出来的 tgz**。没有 registry 下载——本包不在
npm 上，抄命令前先看[名称与分发](#名称与分发)。下面每条命令本轮都是 **NOT_RUN**：沙箱没有
`node_modules`、没有 `dsh` CLI（`command -v dsh` 退出 1），也没有在这份检出里装依赖。registry 元数据
是能读的（`npm view dsh-code-search version` 回 `0.1.0`），下面那条同名包核对就是这么做的。

`--profile desktop` 装的是桌面端。DSH 把桌面端和网页宿主分成两个 profile，装进其中一个的插件在
另一个里看不到；用的是网页宿主，就把下面每条 `dsh plugin` 命令里的 `desktop` 换成该宿主的 profile 名。

**路径 A —— 手上已有 `dsh-code-search-0.9.30.tgz`。** 这个文件来自检出里的 `npm run pack:tgz`
（路径 B 最后一步），或者由别人打好给你。

```bash
dsh plugin --profile desktop add ./dsh-code-search-0.9.30.tgz   # NOT_RUN: no dsh CLI in sandbox
```

**Result:** 命令结束时 profile 依赖列表里是 `dsh-code-search 0.9.30`，重载 DSH 窗口后右侧栏出现
「代码检索」页签。这是预期结果，本轮没在宿主上看过（沙箱里没有宿主，**未验证**）。

**路径 B —— 从源码**

```bash
git clone https://github.com/zhuoxiaoshuai/dsh-code-search.git
cd dsh-code-search
npm install          # NOT_RUN: no dependency install performed in this round
npm run verify       # typecheck → 251 tests → bundle → perf guard → tarball check
npm run pack:tgz     # writes dsh-code-search-0.9.30.tgz in the repo root
dsh plugin --profile desktop add ./dsh-code-search-0.9.30.tgz   # NOT_RUN
```

**Result:** `npm run verify` 退出 0，`npm run pack:tgz` 打印 tgz 的名字与大小，最后一步的落点与
路径 A 相同。五条命令本轮全部 **NOT_RUN**；tgz 文件名由 `package.json` 的 `name` + `version`
推出，不是实测到的。

`--profile` 放在子命令前面（`plugin --profile desktop add <target>`）是 DSH 桌面版自己的安装器传给
内置 CLI 的形状；本轮的 CLI 没跑过，具体写法当**未验证**处理。安装时若报
`ERR_PNPM_IGNORED_BUILDS`，在该 profile 的 `pnpm-workspace.yaml` 里把本包加进 `allowBuilds`
（**未验证**）。

`vendor/dsh-plugin-kit-0.4.0.tgz` 已提交进仓，干净 clone 不需要额外步骤。装好的副本里不要手改
`lib/`，它是 `npm run build` 生成的。

### 名称与分发

npm 上的 `dsh-code-search` 是**另一个包**。2026-12-20 查
`https://registry.npmjs.org/dsh-code-search`：只发布过 `0.1.0` 一个版本，维护者 `zhujunjie12`，
描述是「本地索引会话工作区的语义检索插件，注册 `code_search` 工具」。那不是本插件，本文件里没有
任何一句在讲它。

这意味着：

- `dsh plugin add dsh-code-search`（不带路径、不带版本）装的是**那个包**。本插件不要用这条命令；
  registry 上没有任何本插件的版本可钉。
- 本仓不发 npm。唯一的产物是 `npm run pack:tgz` 打出的 tgz，内容按 `package.json` 的 `files`
  清单：host bundle、client bundle、`cordis.patch.yml`、`README.md`、`AGENTS.md`、`docs/`、
  `locale/`、`assets/icon.svg`、`LICENSE`、`NOTICE`。
- `README.zh.md` 只在仓库里。`files` 清单里只有 `README.md`，而 `test/package.check.mjs` 对打包
  清单做的是精确断言，所以装好的副本里没有中文版。要看中文版，在仓库里看，不在装好的插件里看。

插件读三个配置键（`src/index.ts:28`）：

| 键 | 默认 | 含义 |
|---|---|---|
| `nodeUrl` | 空 | 检索节点基地址 |
| `tlsVerify` | `false` | `false` 接受自签名证书，启动时打一条 `insecure-transport` 警告 |
| `asyncIndexing` | `true` | 立即回 `indexing`，而不是在调用里等索引 |

配置里给的地址在启动时直接生效，并打一条 `node-configured` 警告——因为它没经过运行时那次审批。
profile patch 怎么写这三个键由宿主决定，**本轮未验证**；已验证的路径是下面 `code_server` 那条。

## 最快三步

1. 打开右侧栏页签「代码检索」。
   **Result:** 页面出现标题、五个页签（`目标` / `检索` / `文件` / `工具` / `验收`）和「读取仓库候选」按钮。
2. 进 `工具` → 填节点地址（例如 `http://127.0.0.1:6070`）→ `保存地址` → `确认修改`。
   **Result:** 显示 `连通性：可达 · /repos 12 ms · 返回 3 个仓库`，或 `连通性：不可达 · <原因>`。
   地址只有在确认之后才会写进 `node.json`。
3. 回 `目标` → `读取仓库候选` → 选仓库 → 选分支 → `去检索` → 输入检索词 → `检索`。
   **Result:** 最多 20 行命中，每行是 `path:line` 加短 commit 和可点的 `f_…` 引用。点该行的
   `打开` 会看到该 commit 下的文件窗口。

## 首次使用

同一套流程从对话侧发起，由模型驱动工具：

1. `code({text: "pay-center master"})` → **Result:** `status: "need_repo"`，带 `ask.options[]`，
   每项的 `value` 形如 `repo:<repoId>`。这张卡片就是预期的第一步，不是报错。
2. `code({resolutionId: "r_…", optionValue: "repo:<repoId>"})` → **Result:** 分支卡
   （`need_branch`，选项 `value` 是 `refs/heads/<name>`）或直接 `ready`。
3. `code({resolutionId: "r_…", optionValue: "refs/heads/master"})` → **Result:** `ready`，带
   `ticket`、`repo: {name, gitUrl, repoId}`、`branch` 和一句 `announce`。把回包里的 `taskId` 带上，
   它才是「这次排查」和「下次排查」的分界。
4. `code({query: "OrderService timeout", taskId: "task-…"})` → **Result:** `ready`，带 `total`、
   最多 20 条 `matches[]`（`path`、`line`、`commit`、`preview`、`ref`），窗口被切时还有
   `more: {cursor, remaining}`。
5. `code({ref: "f_…"})` → **Result:** `ok`，带 `path`、`commit`、`startLine`–`endLine`、
   `content`，文件没读完时还有 `more.next` / `more.prev`。把续读引用再传回来，打开的是同一
   commit、同一路径的相邻窗口。
6. `code({cursor: "q_…"})` → **Result:** 下一页命中。不打节点、不换查询，页令牌自带偏移快照。

第 4–6 步的数字出自 `src/limits.ts` 与 `src/search-flow.ts`；回包形状出自
`src/search-flow.ts:143-160` 与 `src/open-flow.ts:284-297`。

## 侧栏页面说明

页面文案是硬编码中文，下表直接写屏幕上的字，英文读者照此找按钮。

| 元素 | 做什么 | 备注 |
|---|---|---|
| 页签「代码检索」 | 右侧栏页面。 | 注册时带 `entry: false`，所以聊天输入框下不会多一个同名按钮（`src/client/index.tsx:17-27`）。 |
| 标题区 | 标题、`仓库 / 分支` 一行、状态徽标。 | 分支确认后徽标是 `ready`。 |
| `刷新候选` | 调 `code({})` 重新出仓库卡。 | 新卡片回来之后才替换当前目标。 |
| 页签 `目标` `检索` `文件` `工具` `验收` | 同一个会话目标的五个视图。 | 状态在页面里，键是 `taskId`。 |
| `最近一次调用` | 上一次请求和原始回包，原样展示。 | 页面不改写任何字段。 |
| `回包日志` | 可展开的最近 80 次调用，每条带 `请求/返回`。 | `清空` 清掉；不落盘（`src/client/state/call-log.ts:15`）。 |
| `/` 键 | 焦点跳到检索输入框。 | 正在输入框/文本域里打字时不触发。 |
| `目标` 的 `选择仓库` | 仓库候选卡，每项有标题、描述和 `推荐` 标记。 | 翻页是工具参数（`page`/`pageSize`）；页面只显示当前窗口，候选还有下一页时会明说。 |
| `目标` 的 `确认分支` | 节点返回的分支候选。 | 只显示短名，回传的是完整 `refs/heads/…`。 |
| `目标` 的 `候选外分支` + `按分支名确认` | 输入卡片上没有的分支。 | 这条路一定会再出一次确认卡。 |
| `目标` 的已确认面板 | 显示仓库、`gitUrl`、`taskId`、`ticket` 前缀，以及 `去检索` / `重新选目标`。 | 没有这块面板就说明目标还没确认。 |
| `检索` 页签 | 检索词输入框、`检索` 按钮、`总命中 N，剩余 M`、命中行。 | 每行：`打开`、`path:line`、短 commit、`f_…` 引用（点一下复制）、预览。 |
| `检索` 的 `续页 · N` | 用游标取后面 20 条。 | 只有节点还有更多时才出现。 |
| `文件` 页签 | `f_` 引用输入框、`前` / `后` 行数、`打开`、`复制 ref`。 | 默认命中行前 20 行；`before + after + 1` 不超过 300。 |
| `文件` 页签正文 | 带行号的文件窗口，命中行高亮。 | `内容已截断（N 字符）` 表示字符级裁剪。 |
| `文件` 的 `批量打开（最多 3 个）` | 一次打开最多 3 个引用。 | 逐条给状态；整批上限 24,000 字符。 |
| `工具` 的 `校验节点并读别名` | 依次调 `code_server({stats:true})` 和 `code_alias({})`。 | 读地址会真的发一次 `POST /repos`，不改任何东西。 |
| `工具` 的地址行 | 显示地址、`来源：saved/config/none`、`TLS：verify/insecure`、连通性。 | `可达 · /repos 12 ms · 返回 N 个仓库`，或 `不可达 · <原因>`。 |
| `工具` 的 `保存地址` / `清除已保存` | 打开确认面板。 | 面板会重复三件事：目标地址、此后发往该地址的内容、证书是否校验——非环回的明文 `http:` 还会额外提示。`确认修改` 才落盘，`取消` 保持原值。 |
| `工具` 的 `别名` | 别名表，带 `跳过 N 条` 计数。 | 页面从不写别名。 |
| `工具` 的 `参数与状态` | 速查表：`code` 参数与 13 个状态词。 | 与本文件一致。 |
| `验收` 的 `开始验收` | 顺序跑最多 8 次固定调用：取仓库 → 选仓库 → 选分支 → 检索 `order` → 打开命中 → `after: 999`（应回 `invalid`）→ `f_00000000`（应回 `expired`）→ 批量打开。 | 被跳过的步骤（没有仓库、没有命中）不算通过。这只验证页面契约，不替代 `npm test`，也不替代真实模型会话。 |

## 工具

三个宿主工具。名称与数量对照 `src/index.ts`、`src/status.ts` 核对过。

| 工具 | 用来干什么 | 参数 | 返回 |
|---|---|---|---|
| `code` | 定位、确认、检索、翻页、打开 | `text`、`repo`、`branch`、`resolutionId`、`optionValue`、`page`、`pageSize`、`query`、`taskId`、`ref`、`refs`、`cursor`、`before`、`after` | 卡片（`need_repo` / `need_branch`）、`ready` 加命中与 ref，或 `ok` 加文件内容与 `more.next` / `more.prev` |
| `code_server` | 读或改节点地址 | `nodeUrl`、`reset`、`stats`、`confirmed` | 地址加 `source`、`tlsVerify`，以及真打一次 `POST /repos` 得到的 `reachable` 与 `probe: {path, ms, repos}`；未获批准时回 `denied` |
| `code_alias` | 记住口语别名 | `name`、`repoId`、`gitUrl`、`branch`、`replace`、`remove` | 存下的那条、`found: false`、`conflict: true` 加现有条目，或列表加 `skipped` |

`code` 的几条要点：

- `optionValue` 必须是卡片真的产出过的值。仓库选项是 `repo:<repoId>`，分支选项是
  `refs/heads/<name>`，短名也能匹配。
- 卡外分支，或者跟仓库选择一起传的 `branch`，一定会再出一次确认卡。唯一例外是卡片根本没有候选
  （节点没有 `/branches`），此时按你输入的名字交给节点校验。
- `before` / `after` 是 `0..299` 的整数，且必须满足 `before + after + 1 <= 300`。
- `refs` 最多 3 个；单条失败只标那一条，不影响整批。

## 状态词

13 个值，唯一来源 `src/status.ts:9-14`。判别只看 `status`，不要读 `why` 判断类型；`why` 是给人看的。

| 状态 | 含义 | 下一步 |
|---|---|---|
| `ready` | 目标已确认，或检索窗口已返回 | 用 ref，或发检索词 |
| `ok` | 拿到了内容 | 按正文回答；要更多上下文用 `more.next` / `more.prev` |
| `indexing` | 分支索引正在构建 | 等 60 秒，再用同样参数调一次 |
| `need_repo` | 仓库卡 | 用 `optionValue` 回答 |
| `need_branch` | 分支卡 | 用 `optionValue` 回答，或手输分支名换一张确认卡 |
| `unknown` | 没有可用命中，或这次打开不成立（内容空、commit 不符、窗口不符） | 不要当成「没有命中」；重新检索 |
| `invalid` | 参数越界 | 按 `field` / `expected` 改那个字段 |
| `expired` | ref、游标、卡片或 ticket 失效 | 重新检索；不要重放旧令牌 |
| `not_found` | 节点上一个仓库都没有 | 检查节点地址和它的仓库配置 |
| `denied` | 改地址被拒（没有审批，或没有页面确认） | 地址保持原值；让用户手动确认 |
| `unavailable` | **只表示传输层**：DNS、拒绝、重置、超时、TLS 失败、非法响应、节点进程挂掉、依赖不可达 | 查节点、VPN、DNS、TLS；只有这一类才可能指向备用网关 |
| `error` | 节点有响应但失败（`SERVICE_FAULT`、`HTTP_ERROR`、`NOT_CONFIGURED`、`BUDGET_EXHAUSTED`） | 留 `requestId`，收窄请求；不要绕道网关 |
| `aborted` | 调用方取消了 | 不要自行重试 |

为什么要这样分：一次节点 500 不该把整条链路推给另一套检索后端，插件自己的时限也不是网络问题。
所以 `BUDGET_EXHAUSTED` 归 `error`，只有 `NOT_CONFIGURED` 或传输层原因才允许网关退路。映射见
`src/status.ts:40-59`。

## 权限与凭证

**每一次检索、每一次打开，都只发往你确认过的那个 `nodeUrl`。** 插件没有内置默认节点，也没有第三方
索引；地址是空的时候工具回 `NOT_CONFIGURED`，不会自己挑一个。

**TLS 默认不校验**（`tlsVerify: false`）。自签名节点能用，你和节点之间多了个中间人也能用。宿主启动时
打一条 `insecure-transport` 警告，页面上显示 `TLS：insecure`。要强制校验就设 `tlsVerify: true`。

| 动作 | 你（侧栏页面） | AI（对话回合） | 什么会离开本机 |
|---|---|---|---|
| 读节点地址、做连通性校验 | 允许；发一次 `POST /repos`，不写任何东西 | 允许，不需要审批 | 地址，以及校验用的关键词 `dsh-code-search` |
| 改或清节点地址 | 两步：`保存地址` → `确认修改`，后者发 `confirmed: true`；否则拒绝 | 需要宿主审批，且只认 `allowed-once`；没有对话回合时失败关闭为 `denied` | 先发新地址，之后每次调用的仓库名、分支、检索词与读出的源码都发往那里 |
| 检索与打开源码 | 允许 | 允许 | 仓库名、分支、检索词发往节点；文件内容回到宿主并进入模型上下文 |
| 写别名 | 不提供 | 允许（写本地文件） | 无 |
| 读调用记录 / 计数 | 页面内存里最近 80 次；另有 `stats` 计数 | 通过 `code_server({stats:true})` 看同一份计数 | 只有计数：状态与失败原因，不含检索词与内容（`src/metrics.ts`） |

凭证边界：

- 插件**不保存**任何 Git 凭证、token 或 npm 源凭证。Git 访问权限在节点那边；节点读不到仓库时你
  拿到的是 `ACCESS_DENIED` 加「去修节点的凭证配置」，不会向你要密码。
- `node.json` 只存一个字符串（`nodeUrl`）；`aliases.json` 只存名字、repoID、URL 与分支。两者都不
  含文件内容、检索词或回包。
- TLS **默认不校验证书**（`tlsVerify: false`），为的是自签名节点能用。这是记录在案的决策
  （`docs/adr/0001-default-insecure-tls.md`），启动时打一条 `insecure-transport` 警告，页面上显示
  `TLS：insecure`。要强制校验就设 `tlsVerify: true`。非环回的 `http:` 节点还会额外打一条
  `plaintext-transport`，页面确认面板在保存前也会提示。
- 这不是硬沙箱：你确认了哪个地址，那个地址就会收到你的检索词并返回你的源码。确认之前先看清地址。

结果不确定时怎么办：

- `unknown` 不是「没有命中」，也不是成功。重新检索；固定不到 commit 的结果不算证据。
- `error` 表示节点有响应但失败了——记下 `requestId` 交给节点维护方，不要原样反复打。
- `denied` 表示地址没改。用 `code_server({})` 核实，它回的是真正在用的地址。
- `indexing` 表示节点上已经开工。取消这次工具调用不会取消节点那边的后台索引任务。

## 本地文件

两个文件都在 DSH home 下，解析顺序（`src/node-address.ts:37-48`）：`DSH_HOME` → 由插件自身路径
反推的 `profiles` 目录 → `%APPDATA%` 的桌面布局 → `~/.dsh`。

| 文件 | 内容 | 损坏时的行为 |
|---|---|---|
| `<dsh home>/code-search/node.json` | `{"nodeUrl": "https://…"}`，运行时保存的地址 | JSON 读不出来或字段不合法，按「没有保存过地址」处理：回落到配置里的 `nodeUrl`，没有就是未配置。文件**不**改名、不删除（`src/node-address.ts:61-69`）。 |
| `<dsh home>/code-search/aliases.json` | `{"aliases": [{"name", "repoId", "gitUrl", "branch"?}]}` | 校验不过或重名的行被跳过并计入 `skipped`，好行照常可用。只要 `skipped > 0`，任何写入——保存、替换、删除——都以 `CONFIG_READ_FAILED` 拒绝，避免把没读懂的行顺手覆盖掉。上限 200 条，名字不超过 80 字符，`repoId` 必须是 64 位小写十六进制，`gitUrl` 必须是 `http(s)`（`src/alias.ts:10-11,48-60,98-131`）。 |

两个文件都是原子写（同目录临时文件 + fsync + rename；Windows 上对 `EPERM`/`EBUSY` 重试 3 次）。
不支持两个进程同时写同一个 home：一个 home 一个插件实例。

一条容易踩的别名限制：`repoId` 必须是 64 位十六进制，`gitUrl` 必须是 `http(s)`。节点如果上报的是
`git@host:path.git` 这类地址或短 ID，检索照常可用，但这种行存不进别名，`code_alias` 会回
`ALIAS_INVALID`。

## Zoekt 节点契约

节点**不在**本仓里，也不由本仓实现。`docs/development.md:5-6` 写得很直白：插件只是宿主工具的注册层
外加一个侧栏页，不含服务端，也不含替代的 HTTP 客户端。仓里只有消费它的那一侧。

所以：**节点由部署方提供，必须实现下面 5 个接口。** 下表形状来自解析它们的那部分客户端代码，以及
测试里替代节点的假回包；本轮没有对接过真实 Zoekt 节点（**NOT_RUN / 未验证**）。

| 接口 | 请求体 | 必须返回 | 消费点 |
|---|---|---|---|
| `POST /repos` | `{}` 或 `{keyword}` | `{"repositories": [{"repoId", "gitUrl", "name"?, "branches"?: [{"name", "lastUpdated"?}]}]}` | `src/protocol.ts:44-60` |
| `POST /branches` | `{repoId, gitUrl, keyword?, page?, pageSize?}` | `{"branches": [{"name", "exact"?, "lastUpdated"?}], "total"?, "page"?, "pageSize"?, "hasMore"?}` | `src/protocol.ts:82-104` |
| `POST /search` | `{repoId, gitUrl, branch, query}` | `{"matches": [{"commit", "path", "line", "preview"?}], "truncated"?}` | `src/search-flow.ts:57-62,98-140` |
| `POST /open` | `{repoId, gitUrl, branch, commit, path, startLine, endLine}` | `{"content", "commit"?, "startLine"?, "endLine"?, "truncated"?}` | `src/open-flow.ts:226-297` |
| `POST /sync` | `{repoId, gitUrl, branch}` | 任意 JSON 对象；构建中回 `INDEX_PENDING` | `src/search-flow.ts:88,187-190` |

### 最快自检（两条命令）

自检的是你已经在跑的节点，不教你怎么搭一个。

先只打节点，在 shell 里：

```bash
curl -s -X POST http://127.0.0.1:6070/repos \
  -H 'content-type: application/json' -d '{"keyword":"dsh-code-search"}'
```

**Result:** 一个带 `repositories` 数组的 JSON 对象，例如
`{"repositories":[{"repoId":"<64 位小写十六进制>","gitUrl":"https://git.example/pay-center.git","name":"pay-center"}]}`。
空数组也是合格答案——节点在跑，只是没索引任何仓库。返回不是 JSON、跳到 HTML，或直接连不上，就不用
往下走了：此后每次调用都会是 `error`（`HTTP_ERROR`）或 `unavailable`。

再用插件打同一个探针，页面上和工具里用的就是它。在对话回合里调用，改地址需要审批。

```
code_server({nodeUrl: "http://127.0.0.1:6070"})
```

**Result:** 一条这样的回包（字段取自 `src/index.ts:296-311`；`ms` 和 `repos` 是你自己的数）：

```json
{"nodeUrl":"http://127.0.0.1:6070","source":"saved","tlsVerify":"insecure","reachable":true,"probe":{"path":"/repos","ms":12,"repos":3},"saved":true,"pluginVersion":"0.9.30"}
```

看三个字段就够：

- `reachable: true` 且 `probe.repos > 0` —— 地址、传输、回包形状都通了；下一次
  `code({text: "<仓库> <分支>"})` 应该回一张仓库卡。
- `reachable: false` —— `why` / `next` 说哪里断了，`probe.status` 给分类（`unavailable` 是没人应，
  `error` 是应了但拒了），`requestId` 交给节点维护方。
- `saved: true` 只表示地址写进了 `node.json`，跟连不连得上无关；这两件事故意分成两个字段。成功的
  回包没有顶层 `status`，只有 `denied` 和失败才有。

客户端会较真的几条，节点必须对得上：

- **分支名是完整 ref。** `refs/heads/…`，其它形状直接从候选里丢掉。
- **commit 是完整哈希。** 40 或 64 位十六进制。短哈希、`HEAD`、`unknown` 一律丢弃并计入 `skipped`；
  全部无效时检索回 `unknown`，不是 `ready`。
- **`/open` 的行窗口。** `endLine - startLine + 1 ≤ 300`。节点如果回显 `startLine` / `endLine`，回显
  必须落在请求窗口内，否则这次打开回 `unknown`。
- **内容必须非空**，回显的 `commit` 必须等于请求的 commit。完全不回显行号的老节点按请求窗口接受
  （兼容路径，`test/code-tool.test.mjs` 有断言）。
- **`truncated: true`** 是唯一允许客户端签发 `more.next` 的信号。没有它只会产出 `more.prev`。
- **错误**是 JSON 对象，可选字段 `error`、`reason`、`stage`、`message`、`suggestion`、`requestId`、
  `retryable`。`reason: "INDEX_PENDING"` 才会触发 `/sync`；其它原因原样上报
  （`src/diagnostics.ts:95-103`）。非 2xx 且 body 不是可解析 JSON 对象的，算 `HTTP_ERROR`。
- **传输细节：** 每次调用带 `Content-Type: application/json` 与 `X-Request-ID`；响应超过 2 MB 直接
  拒绝；基地址可以带路径前缀（`https://host/zoekt` → `https://host/zoekt/repos`）。地址会先规范化：
  不允许 userinfo、query、fragment，没写 scheme 时按 `https` 处理（`src/gateway-url.ts:1-13`）。
- **节点要守的时限：** 单次 `/search` 与 `/open` 120 秒，后台 `/sync` 180 秒，`code_server` 校验 5 秒，
  同步模式的三个阶段分别是 40 / 50 / 25 秒（`src/core.ts:7-22`）。

对老节点的兼容是有意留的：没有 `keyword` 的节点走全量仓库列表，没有 `/branches` 的退回手输分支，
不回显行号窗口的按请求窗口接受。

节点怎么拿到，不在本包范围内。`docs/development.md:5` 已经这么写了；本仓没有节点源码、没有 compose
文件、也没有节点的构建脚本，所以**任何「执行这条命令就能拿到节点」的说明都是编的，这里不提供**。

## 故障排查

| 症状 | 实际发生了什么 | 去做 |
|---|---|---|
| `status: unavailable`，或页面显示 `连通性：不可达` | 地址上没有任何服务响应 | 先 `code_server({})` 拿原因码，再查地址、VPN、DNS、TLS。回包里的 `probe.ms` 是这次真实往返 |
| `status: error` 且原因 `NOT_CONFIGURED` | 还没配地址 | 在 `工具` 页填地址保存，或在对话里调 `code_server({nodeUrl})` 并过审批 |
| 卡在 `need_repo` / `need_branch` | 目标还没确认 | 用卡片上某个 `optionValue` 回答；重复输入同一句话只会再出同一张卡 |
| 分支候选为空，或只列出一部分 | 节点 `/branches` 没给出可用结果 | 在 `候选外分支` 里手输分支名交给节点校验。`BRANCH_UNAVAILABLE` 表示节点不认识这个分支 |
| 每次都是 `indexing` | 索引还在建，或后台任务反复失败 | 等 60 秒，再试一次。反复失败会被记住 60 秒，之后直接回 `error` 并带节点原因 |
| ref 或游标 `expired` | ref 30 分钟、游标 10 分钟、待确认卡 10 分钟、ticket 2 小时，且重启即全失效 | 重新检索；上一次会话的令牌不能复用 |
| 检索看着正常，打开却是 `unknown` | 命中缺少可用的 commit/path/行号，或打开没过证据校验 | 当成「不是证据」，重新检索；反复出现就留 `requestId` |
| `code_alias` 回 `ALIAS_INVALID` | `repoId` 不是 64 位十六进制，或 `gitUrl` 不是 `http(s)`（例如 `git@host:path.git`） | 不用别名直接检索；URL 格式问题找节点维护方 |
| `code_alias` 拒绝写入，并报跳过了若干行 | `aliases.json` 里有插件读不懂的行 | 先列出来，手工改或删掉 `<dsh home>/code-search/aliases.json` 里那几行；在文件能干净解析之前写操作一直被挡 |
| `error` 且原因 `BUDGET_EXHAUSTED` | 这次调用的 120 秒预算用完（该调用内所有节点请求共享） | 用更窄的查询重试一次，不要连着打多次 |
| 装完页签不出现 | 客户端 bundle 没加载，或宿主版本落在声明区间外 | 核对宿主版本，重装 tgz，重载窗口 |
| 对话里工具回包正常，页面一片空白 | 页面桥依赖宿主 webServer；headless/CLI 会话没有侧栏页 | 在对话里用工具 |

## 救急路径

**页面一直不出现。** 先确认宿主版本落在 `engines.dsh` 区间内，再确认装好的副本里有
`lib/client.js`，然后重载 DSH 窗口。
**Result:** 重载后右侧栏出现「代码检索」页签。还是不出现也不影响使用——页面消费的就是那三个工具，
对话里照常能用。

**节点连不上。** `code_server({})` 会告诉你当前在用的地址和上一次校验结果。要清掉一个坏地址，用
`code_server({reset: true})`（需要审批）或页面上的 `清除已保存`；插件随后的回落到配置里的 `nodeUrl`，
没有就是 `NOT_CONFIGURED`——这是一个可读状态，不是崩溃。
**Result:** 先看到 `reachable: false` 和 `why`，清掉地址后下一次检索回 `NOT_CONFIGURED`（或
`unavailable`）——一个能读的状态，不是卡住。

**改地址被拒。** 缺审批时回 `denied` 是正确行为：对话回合里没拿到 `allowed-once`，或页面调用没带
`confirmed: true`。去能路由审批的地方重做这次修改：页面的 `确认修改`，或一个对话回合。
**Result:** 回包里是 `denied`，`nodeUrl` 还是旧值；用 `code_server({})` 核实——它读的是真正在用的地址。

**所有令牌都过期了。** 插件重载或宿主重启会让 ref、游标、ticket、待确认卡一起失效。会话日志里还留着
旧令牌，读它们只会得到 `expired`。
**Result:** 旧 ref 回 `expired`；重新调一次 `code({query, taskId})` 拿到的新 ref 回 `ok`。

**回退到上一个版本。** 留着能用那一版的 tgz，照路径 A 装回去。本仓没有打 git tag，也没发 npm，
所以手上没有旧 tgz 时，只能回到那一版对应的 commit（`git log` 找，然后
`npm install && npm run pack:tgz`）。

```bash
dsh plugin --profile desktop add ./dsh-code-search-0.9.26.tgz   # NOT_RUN: no dsh CLI in sandbox
```

**Result:** profile 里重新变成旧版本。`node.json` 与 `aliases.json` 照旧可用——里面没有跟版本绑定的
东西，不需要迁移。旧副本在你 profile 里的具体路径取决于宿主布局，本轮未验证。

**彻底卸载。**

```bash
dsh plugin --profile desktop remove dsh-code-search   # NOT_RUN: no dsh CLI in sandbox
```

**Result:** 包从 profile 里消失，重载后页签也没了；数据还在。卸载不会删 `<dsh home>/code-search/`，
想连保存的地址和别名表一起清掉，得自己删这个目录。

**确认错了目标。** 再调一次 `code({text: …})`，或点 `刷新候选` / `重新选目标`。
**Result:** 先出针对新一句话的仓库卡，确认后拿到新的 `taskId`；旧 ref 在过期前仍可用，回包里会带
`sourceTaskId`。

## 版本与兼容

本文档对应 `0.9.30`（`package.json`）。几条得直说的事实：

- `CHANGELOG.md` 最新条目是 `0.9.26`，`0.9.27`–`0.9.30` 还没写。README、`package.json` 与 tgz 文件名
  三处都是 `0.9.30`，是 changelog 落后了。
- 测试数 `251` 是对 `test/*.test.mjs` 里 `test(...)` 用例的静态计数（2026-12-20 核对），与 `0.9.26`
  changelog 的记录一致。本轮**没有执行**：沙箱里没有 `node_modules`。
- 宿主区间、peer 区间、Node 基线只以 `package.json` 为准。此前对 DSH 0.3.0-rc.1 /
  `dsh-tools@0.3.0-rc.1` 做过冒烟（记录在 [`docs/development.md`](docs/development.md)），本轮未复跑。
- `AGENTS.md` 第一行还写着 `0.9.26`。它是维护者文档，不在本轮改动范围内；版本以 `package.json` 为准。

## 开发

命令都在 `package.json` 的 `scripts` 里：

| 命令 | 跑什么 | 前置 |
|---|---|---|
| `npm install` | 装依赖，含 vendor 里的 `dsh-plugin-kit` | Node `>=22.23.2` |
| `npm run verify` | typecheck → 测试 → 构建 → 性能守卫 → 打包检查 | — |
| `npm test` | `node --experimental-strip-types --test test/*.test.mjs` | — |
| `npm run typecheck` | `tsc --noEmit` | — |
| `npm run build` | 生成 host bundle 与 client bundle | — |
| `npm run perf:guard` | 5 次取中位数，预算为基线 3 倍 | — |
| `npm run pack:check` | 校验 tarball 清单、bundle 形状、locale 元数据 | — |
| `npm run pack:tgz` | `npm pack` 到仓库根目录 | — |
| `npm run pack:prune` | 只列出历史 tgz；`-- --apply` 才删 | — |
| `DSH_SDK_NODE_MODULES=<dir> npm run smoke:host` | 用真实 SDK 打一个本地 HTTP 节点做冒烟 | 一个装着 `@deepseek-ai/dsh-tools` 的目录 |

本地联调台（跟 DSH 页面是两套东西）：

```bash
npm run build
CODE_SEARCH_NODE=http://127.0.0.1:6070 node --experimental-strip-types --no-warnings ui/server.mjs
```

模块分层、发版顺序与 Node 基线看 [`docs/development.md`](docs/development.md)；性能数据看
[`docs/perf-baseline.md`](docs/perf-baseline.md)；贡献规则看仓库根的 `AGENTS.md`。

自动化结果与真实宿主结果分开报：本轮没有构建、没有跑测试、没有开宿主会话——`NOT_RUN` 清单见
[版本与兼容](#版本与兼容)与本轮报告。

## 已知边界

- **没有跨仓检索。** 一个目标就是一个仓库一个分支。
- **不能按路径直读。** 读任意文件不是本插件的能力；你打开的是检索产出的 ref。拿一个编出来的 ref 调
  `code({ref})` 只会得到 `expired`。
- **会话状态在内存里。** ref、游标、ticket、待确认卡都不跨重启、不跨插件重载。
- **续读依赖节点。** 既不回显行号窗口、也不给 `truncated: true` 的节点，只能拿到 `more.prev`；`more.next`
  从不靠猜发放。
- **TLS 默认不校验。** 记录在案的决策，启动时一条警告。
- **页面文案只有中文。** `locale/en.json` 与 `locale/zh.json` 只有插件标题与描述；页面内部没有 i18n 层
  （`src/status.ts` 的状态标签也是中文）。
- **没有截图。** 见[截图状态](#截图状态)。

## 本地联调台（`ui/`）

`ui/` 是这个仓库的本地联调台，不是插件的一部分，**不随 npm 包发布**（`package.json` 的 `files` 里没有
它）。它在 `127.0.0.1:4318` 起一个小页面，直接打节点，绕过 DSH 的工具注册与审批层，状态放在临时目录，
不会弄脏你真实的 `aliases.json`。用它看节点原始回包；验证随包发布的那条链路请用 DSH 侧栏页。细节见
`ui/README.md`。

## 文档

- [`docs/development.md`](docs/development.md) —— 模块分层、验证门禁、发版顺序
- [`docs/perf-baseline.md`](docs/perf-baseline.md) —— 性能基线与实测记录
- ADR：[TLS 默认不校验](docs/adr/0001-default-insecure-tls.md)、
  [插件侧页令牌](docs/adr/0002-page-tokens-plugin-side.md)、
  [异步索引](docs/adr/0003-async-indexing.md)、
  [执行级预算](docs/adr/0004-execution-budget.md)、
  [分支信任边界](docs/adr/0005-branch-trust-boundary.md)、
  [页面改节点确认](docs/adr/0006-page-node-change-confirmation.md)、
  [单文件续读](docs/adr/0007-open-continuation.md)

## 许可

[Apache-2.0](LICENSE) © 2026 刘帅卓。商标不在本许可范围内。

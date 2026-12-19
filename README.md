# Code Search for DSH (`dsh-code-search`)

For developers and AI agents working in a DSH (DeepSeek Harness) session who need to answer
"where is this code, and what does that line look like at a fixed commit" without leaving the
IDE and without letting the model guess a repository, a branch, a path or a commit hash.

The plugin adds one right-sidebar page (`代码检索`) and three host tools. You point it at a
Zoekt-compatible search node that *you* run; the plugin resolves a repo and branch with you,
then returns hits pinned to a full Git commit.

![version](https://img.shields.io/badge/version-0.9.30-blue)
![license](https://img.shields.io/badge/license-Apache--2.0-green)
![node](https://img.shields.io/badge/node-%3E%3D22.23.2-339933)
![DSH](https://img.shields.io/badge/DSH-%3E%3D0.2.2--rc.2%20%3C0.4.0-5B5BD6)
![search](https://img.shields.io/badge/index-your%20own%20Zoekt%20node-00ADD8)
![tools](https://img.shields.io/badge/tools-3-blueviolet)

English | [中文（仅仓库可见，不在 npm 包里）](https://github.com/zhuoxiaoshuai/dsh-code-search/blob/HEAD/README.zh.md)

Version string in this file, `package.json` and the `npm pack` output is `0.9.30`; see
[Version and compatibility](#version-and-compatibility) for what that number is and is not.

## Contents

1. [Screenshot status](#screenshot-status)
2. [Why use it](#why-use-it)
3. [Requirements](#requirements)
4. [Install](#install)
5. [Fastest 3 steps](#fastest-3-steps)
6. [First use](#first-use)
7. [Sidebar page reference](#sidebar-page-reference)
8. [Tools](#tools)
9. [Status words](#status-words)
10. [Permissions and credentials](#permissions-and-credentials)
11. [Local files](#local-files)
12. [Zoekt node contract](#zoekt-node-contract)
13. [Troubleshooting](#troubleshooting)
14. [Emergency paths](#emergency-paths)
15. [Version and compatibility](#version-and-compatibility)
16. [Development](#development)
17. [Known boundaries](#known-boundaries)
18. [Local dev console (`ui/`)](#local-dev-console-ui)
19. [Docs](#docs)
20. [License](#license)

## Screenshot status

There is no screenshot in this repository. Checked 2026-12-20: no `.png` / `.jpg` / `.webp`
anywhere in the tree, and no image is referenced by any document. The sidebar page is
described element by element in [Sidebar page reference](#sidebar-page-reference) instead.
Capturing a real host screenshot is **NOT_RUN** for this round (no DSH host in the sandbox).

## Why use it

- **The target is confirmed, not guessed.** A repo/branch inference always comes back as a
  card with `optionValue`s. A branch skips the card only when it is already visible on the card
  you are answering. Branches come from the node's `/branches` (`ls-remote --heads`), so remote
  branches you have not fetched are still candidates.
- **Evidence is pinned.** Every hit carries a full 40- or 64-character commit. An open is
  rejected as `unknown` when the content is empty, the echoed commit differs, or the echoed
  line window falls outside the requested window (`src/open-flow.ts:224-298`).
- **Your source goes to one address you chose.** No third-party index, no hosted API: one
  `POST` per operation to your node. Changing that address needs human approval (chat) or an
  in-page confirmation (sidebar page).
- **Bounded context.** 20 hits per search, 240-character previews, 400 characters per line,
  12,000 characters per open, 24,000 per 3-ref batch, all in `src/limits.ts` — instead of a
  node response pasted into the conversation.
- **Zero hits is actionable.** A search with no hits turns the query shape into up to three
  concrete rewrites in `next` (drop `sym:` / `file:`, `case:yes` → `case:no`, drop regex
  metacharacters, narrow to one identifier; `src/query-hint.ts`).

## Requirements

| Item | Value | Source |
|---|---|---|
| DSH host | `>=0.2.2-rc.2 <0.3.0 \|\| >=0.3.0-0 <0.4.0` | `package.json` `engines.dsh` |
| `@deepseek-ai/dsh-tools` | `>=0.2.3-alpha.2 <0.3.0 \|\| >=0.3.0-0 <0.4.0` | `package.json` peer |
| React | 19.x, provided by the host, not bundled | `package.json` peer |
| Node | `>=22.23.2` (measured baseline, not a theoretical minimum) | `package.json` `engines.node` |
| Search node | **you must provide one** — a Zoekt-compatible HTTP node implementing 5 endpoints | [Zoekt node contract](#zoekt-node-contract) |

The two-segment version range exists so standard semver readers (npm, pnpm) also accept the
`0.3.0-rc.x` prereleases the desktop host ships. Verified shape: DSH 0.3.0-rc.1 with
`dsh-tools@0.3.0-rc.1` (smoke recorded in [`docs/development.md`](docs/development.md)).
This documentation round did not run a host, so treat host compatibility as declared and
previously smoke-tested, not re-tested here (**NOT_RUN**).

## Install

Two paths, both ending in the same command: install a **tarball you built from this repository**.
There is no registry download, because this package is not on npm — read
[Name and distribution](#name-and-distribution) before copying anything. Every command below is
**NOT_RUN** in this documentation round: the sandbox has no `node_modules`, no `dsh` CLI
(`command -v dsh` → exit 1), and no dependency install was performed here. Registry metadata *is*
readable (`npm view dsh-code-search version` → `0.1.0`), which is how the name check below was made.

`--profile desktop` installs into the desktop app. DSH keeps the desktop app and the web host in
two separate profiles, so a plugin installed into one is not visible in the other. On a web host,
use that host's profile name in place of `desktop` in every `dsh plugin` command below.

**Path A — you already have `dsh-code-search-0.9.30.tgz`.** That file comes from `npm run pack:tgz`
in a checkout (Path B, last step), or from whoever built it for you.

```bash
dsh plugin --profile desktop add ./dsh-code-search-0.9.30.tgz   # NOT_RUN: no dsh CLI in sandbox
```

**Result:** the command ends by listing the profile's dependencies as `dsh-code-search 0.9.30`,
and the right sidebar shows the tab `代码检索` after a window reload. Expected, not observed this
round — no host in the sandbox (**unverified**).

**Path B — from source**

```bash
git clone https://github.com/zhuoxiaoshuai/dsh-code-search.git
cd dsh-code-search
npm install          # NOT_RUN: no dependency install performed in this round
npm run verify       # typecheck → 251 tests → bundle → perf guard → tarball check
npm run pack:tgz     # writes dsh-code-search-0.9.30.tgz in the repo root
dsh plugin --profile desktop add ./dsh-code-search-0.9.30.tgz   # NOT_RUN
```

**Result:** `npm run verify` exits 0, `npm run pack:tgz` prints the tarball name and size, and the
install ends in the same state as Path A. All five commands are **NOT_RUN** this round; the
`pack:tgz` output name is derived from `package.json` `name` + `version`, not observed.

The flag position (`plugin --profile desktop add <target>`) is the shape DSH Desktop's own installer
passes to its bundled CLI; that CLI was not executed here, so treat the exact spelling as
**unverified**. If the install stops with `ERR_PNPM_IGNORED_BUILDS`, add the package to
`allowBuilds` in your profile's `pnpm-workspace.yaml` (**unverified**).

`vendor/dsh-plugin-kit-0.4.0.tgz` is committed, so a clean clone installs without extra steps.
Do not edit `lib/` inside the installed copy; it is generated (`npm run build`).

### Name and distribution

The npm name `dsh-code-search` belongs to **a different package**. Checked 2026-12-20 against
`https://registry.npmjs.org/dsh-code-search`: one published version, `0.1.0`, maintained by
`zhujunjie12`, described as a local semantic-search plugin that indexes the session workspace and
registers a `code_search` tool. It is not this plugin, and nothing in this README describes it.

What that means in practice:

- `dsh plugin add dsh-code-search` (no path, no version) installs **that** package. Never use it
  for this plugin; there is no version of this plugin on the registry to pin.
- This repository publishes nothing to npm. Its only artifact is the tarball `npm run pack:tgz`
  writes, built from the `files` list in `package.json`: host bundle, client bundle,
  `cordis.patch.yml`, `README.md`, `AGENTS.md`, `docs/`, `locale/`, `assets/icon.svg`, `LICENSE`,
  `NOTICE`.
- `README.zh.md` exists in the repository only. The `files` list ships `README.md` alone and
  `test/package.check.mjs` asserts the packed file list exactly, so an installed copy has no
  Chinese README. Read the Chinese version in the repository, not in the installed plugin.

The plugin reads three config keys (`src/index.ts:28`):

| Key | Default | Meaning |
|---|---|---|
| `nodeUrl` | empty | base address of the search node |
| `tlsVerify` | `false` | `false` accepts self-signed certificates and logs one `insecure-transport` warning |
| `asyncIndexing` | `true` | return `indexing` immediately instead of waiting inside the call |

An address supplied through configuration takes effect at startup and logs one
`node-configured` warning, because it did not pass the runtime approval. How a profile patch
passes these keys is host-side and **not verified here**; the supported, exercised path is the
`code_server` tool described below.

## Fastest 3 steps

1. Open the right sidebar tab `代码检索`.
   **Result:** the page shows the header, five tabs (`目标` / `检索` / `文件` / `工具` / `验收`)
   and a button `读取仓库候选`.
2. Click `工具` → type the node address (e.g. `http://127.0.0.1:6070`) → `保存地址` →
   `确认修改`.
   **Result:** `连通性：可达 · /repos 12 ms · 返回 3 个仓库`, or `连通性：不可达 · <reason>`.
   The address is written to `node.json` only after the confirmation.
3. Back on `目标` → `读取仓库候选` → pick a repository → pick a branch → `去检索` → type a
   query → `检索`.
   **Result:** up to 20 hit rows, each `path:line` with a short commit and a clickable `f_…` ref.
   Click `打开` on a row to see the file window at that commit.

## First use

The same flow from the chat side, where the model drives the tools:

1. `code({text: "pay-center master"})` → **Result:** `status: "need_repo"` with
   `ask.options[]`; each option's `value` is `repo:<repoId>`. This card is the intended first
   answer, not an error.
2. `code({resolutionId: "r_…", optionValue: "repo:<repoId>"})` → **Result:** either a branch
   card (`need_branch`, option `value` is `refs/heads/<name>`) or `ready`.
3. `code({resolutionId: "r_…", optionValue: "refs/heads/master"})` → **Result:** `ready` with
   `ticket`, `repo: {name, gitUrl, repoId}`, `branch` and an `announce` sentence. Keep the
   `taskId` from the reply — it is what separates one investigation from another.
4. `code({query: "OrderService timeout", taskId: "task-…"})` → **Result:** `ready` with
   `total`, at most 20 `matches[]` (`path`, `line`, `commit`, `preview`, `ref`), and
   `more: {cursor, remaining}` when the window was cut.
5. `code({ref: "f_…"})` → **Result:** `ok` with `path`, `commit`, `startLine`–`endLine`,
   `content`, and `more.next` / `more.prev` when the file continues. Passing a continuation ref
   back opens the adjacent window of the same commit and path.
6. `code({cursor: "q_…"})` → **Result:** the next page of hits. No node call, no new query; the
   page token carries its own offset snapshot.

Numbers in step 4-6 come from `src/limits.ts` and `src/search-flow.ts`; the reply shape from
`src/search-flow.ts:143-160` and `src/open-flow.ts:284-297`.

## Sidebar page reference

The page ships hard-coded Chinese copy; the labels below are the literal strings, so an English
reader can still find the button on screen.

| Element | What it does | Notes |
|---|---|---|
| Tab `代码检索` | Right sidebar page. | Registered with `entry: false`, so there is no duplicate button under the chat input (`src/client/index.tsx:17-27`). |
| Header | Title, `repo / branch` line, status pill. | The pill shows `ready` once a branch is confirmed. |
| `刷新候选` | Calls `code({})` and reopens the repository card. | Discards the current target only after the new card arrives. |
| Tabs `目标` `检索` `文件` `工具` `验收` | Five views of the same session target. | State lives in the page; `taskId` is the key. |
| `最近一次调用` | Last request and raw response, verbatim. | Nothing is rewritten by the page. |
| `回包日志` | Collapsible log of the last 80 calls, each with `请求/返回`. | `清空` empties it; nothing is persisted (`src/client/state/call-log.ts:15`). |
| `/` key | Moves focus to the search input. | Ignored while typing in an input or textarea. |
| `目标` tab, `选择仓库` | Card of repository candidates, each with label, description and a `推荐` mark. | Paging (`page`/`pageSize`) is a tool parameter; the page shows the current window and says so when more candidates exist. |
| `目标` tab, `确认分支` | Branch candidates from the node. | Short names only; the full `refs/heads/…` value is what gets sent back. |
| `目标` tab, `候选外分支` + `按分支名确认` | Accepts a branch the card does not list. | This always goes back for one more confirmation card. |
| `目标` tab, confirmed panel | Shows repo, `gitUrl`, `taskId`, `ticket` prefix, and `去检索` / `重新选目标`. | No panel means the target is not confirmed yet. |
| `检索` tab | Query input, `检索` button, `总命中 N，剩余 M`, hit rows. | Each row: `打开`, `path:line`, short commit, the `f_…` ref (click copies), preview. |
| `检索` tab, `续页 · N` | Loads the next 20 hits via the cursor. | Appears only when the node had more. |
| `文件` tab | `f_` ref input, `前` / `后` line counts, `打开`, `复制 ref`. | Window is 20 lines before the hit by default; `before + after + 1` may not exceed 300. |
| `文件` tab, body | File window with line numbers, the hit line highlighted. | `内容已截断（N 字符）` marks character-level clipping. |
| `文件` tab, `批量打开（最多 3 个）` | Opens up to three refs in one call. | Per-item status; the batch total is capped at 24,000 characters. |
| `工具` tab, `校验节点并读别名` | Calls `code_server({stats:true})` then `code_alias({})`. | A read really sends one `POST /repos`; it changes nothing. |
| `工具` tab, address row | Shows address, `来源：saved/config/none`, `TLS：verify/insecure`, reachability. | `可达 · /repos 12 ms · 返回 N 个仓库` or `不可达 · <reason>`. |
| `工具` tab, `保存地址` / `清除已保存` | Opens the confirmation panel. | The panel repeats the target address, what will be sent there, and whether TLS is verified — including a plaintext warning for a non-loopback `http:` address. `确认修改` writes; `取消` keeps the old value. |
| `工具` tab, `别名` | Alias book with a `跳过 N 条` counter. | The page never writes aliases. |
| `工具` tab, `参数与状态` | Cheat sheet: `code` parameters and the 13 status words. | Same lists as this README. |
| `验收` tab, `开始验收` | Runs up to eight fixed calls: read repos → pick repo → pick branch → search `order` → open a hit → `after: 999` (expects `invalid`) → `f_00000000` (expects `expired`) → batch open. | Skipped steps (no repo, no hits) are not a pass. This validates the page contract only, not `npm test` and not a real model session. |

## Tools

Three host tools. Numbers and names are checked against `src/index.ts` and `src/status.ts`.

| Tool | Use it for | Parameters | Returns |
|---|---|---|---|
| `code` | Locate, confirm, search, page, open | `text`, `repo`, `branch`, `resolutionId`, `optionValue`, `page`, `pageSize`, `query`, `taskId`, `ref`, `refs`, `cursor`, `before`, `after` | A card (`need_repo` / `need_branch`), `ready` with hits and refs, or `ok` with file content plus `more.next` / `more.prev` |
| `code_server` | Read or change the node address | `nodeUrl`, `reset`, `stats`, `confirmed` | Address with `source` and `tlsVerify`, plus `reachable` and `probe: {path, ms, repos}` from a real `POST /repos`; `denied` when a change was not approved |
| `code_alias` | Remember a spoken name | `name`, `repoId`, `gitUrl`, `branch`, `replace`, `remove` | The stored row, `found: false`, `conflict: true` with the existing row, or the list plus `skipped` |

`code` details worth knowing:

- `optionValue` must be a value the card actually produced. Repo options are `repo:<repoId>`;
  branch options are `refs/heads/<name>`, and the short name also matches.
- A branch outside the card, or a `branch` sent together with a repo choice, always produces
  one more confirmation card. The single exception is a card with no candidates at all (a node
  without `/branches`); then the typed name goes to the node for validation.
- `before` / `after` are integers `0..299` and must satisfy `before + after + 1 <= 300`.
- `refs` accepts at most three refs; each entry fails on its own without failing the batch.

## Status words

Thirteen values, single-sourced in `src/status.ts:9-14`. Judge by `status`, not by `why`; `why`
is prose for humans.

| Status | Meaning | Next action |
|---|---|---|
| `ready` | Target confirmed, or search window returned | Use the refs, or send the query |
| `ok` | Content returned | Answer from the text; continue with `more.next` / `more.prev` |
| `indexing` | The branch index is being built | Wait 60 seconds, then repeat the same call once |
| `need_repo` | Repository card | Answer with `optionValue` |
| `need_branch` | Branch card | Answer with `optionValue`, or type a branch name to get one more card |
| `unknown` | No usable hit, or an unverifiable open (empty content, commit mismatch, window mismatch) | Do not treat it as "no hits"; re-run the search |
| `invalid` | A parameter is out of range | Fix the field named in `field` / `expected` |
| `expired` | Ref, cursor, card or ticket is gone | Start a fresh search; do not replay the token |
| `not_found` | The node has no repositories at all | Check the node address and its repository config |
| `denied` | An address change was refused (no approval, or no in-page confirmation) | The old address is unchanged; ask the user |
| `unavailable` | **Transport only**: DNS, refused, reset, timeout, TLS failure, invalid response, node process down, dependency unreachable | Check node, VPN, DNS, TLS; this is the only status that may point at a gateway |
| `error` | The node answered and failed (`SERVICE_FAULT`, `HTTP_ERROR`, `NOT_CONFIGURED`, `BUDGET_EXHAUSTED`) | Keep `requestId`, narrow the request; no gateway detour |
| `aborted` | The caller cancelled | Do not retry on your own |

Why this split matters: a single node `500` must not push the whole chain to a different
search backend, and a deadline set by the plugin is not a network problem. `BUDGET_EXHAUSTED`
is therefore `error`, and only `NOT_CONFIGURED` or a transport reason allows a gateway.
Mapping in `src/status.ts:40-59`.

## Permissions and credentials

**Every search and every open goes to exactly one address: the `nodeUrl` you confirmed.** There is
no built-in default node and no third-party index; if the address is empty, the tools answer
`NOT_CONFIGURED` instead of picking one.

**TLS is not verified by default** (`tlsVerify: false`). A self-signed node works, and so does
whatever sits between you and it. The host logs one `insecure-transport` warning at startup and
the page shows `TLS：insecure`. Set `tlsVerify: true` to enforce certificates.

| Action | You (sidebar page) | AI (chat turn) | What leaves the machine |
|---|---|---|---|
| Read node address, run the reachability probe | Allowed; one `POST /repos`, nothing written | Allowed, no approval | Address, and the probe keyword `dsh-code-search` |
| Change or clear the node address | Two-step: `保存地址` → `确认修改`, which sends `confirmed: true`; refused otherwise | Requires host approval, `allowed-once` only; a turn-less call fails closed as `denied` | The new address, then the repository name, branch, query and source text of later calls |
| Search and open source | Allowed | Allowed | Repository name, branch, query to the node; file content comes back to the host and into the model context |
| Write an alias | Not offered | Allowed (local file write) | Nothing |
| Read call history / metrics | Last 80 calls in page memory; `stats` counters otherwise | Same counters via `code_server({stats:true})` | Counters only: status and failure reason, never query text or content (`src/metrics.ts`) |

Credential boundary:

- The plugin stores **no** Git credentials, **no** tokens, **no** npm registry credentials. Git
  access belongs to the node; when a repository is not readable by the node you get
  `ACCESS_DENIED` with a suggestion to fix the node's credentials, not a prompt for yours.
- `node.json` holds one string (`nodeUrl`); `aliases.json` holds names, repo IDs, URLs and
  branches. Neither contains file content, query text, or responses.
- TLS is **not verified by default** (`tlsVerify: false`) so self-signed nodes keep working.
  That is a recorded decision (`docs/adr/0001-default-insecure-tls.md`), surfaced as one
  `insecure-transport` warning at startup and as `TLS：insecure` on the page. Set
  `tlsVerify: true` to enforce certificates. A non-loopback `http:` node additionally logs
  `plaintext-transport`, and the page's confirmation panel says so before you save it.
- Nothing about this is a hard sandbox: whatever address you confirm receives your queries and
  serves your source. Check the address before you confirm it.

When a result is uncertain:

- `unknown` is not "no hits" and not success. Re-run the search; a result that cannot be pinned
  to a commit is not evidence.
- `error` means the node answered and failed — read `requestId`, keep it for the node operator,
  and do not fire the same call repeatedly.
- `denied` means the address did not change. Verify with `code_server({})`; it returns the
  address that is actually in use.
- `indexing` means work started on the node. Cancelling the tool call does not cancel that
  background index job.

## Local files

Both files live under the DSH home, resolved in this order (`src/node-address.ts:37-48`):
`DSH_HOME` → the `profiles` directory derived from the plugin's own path → `%APPDATA%` desktop
layout → `~/.dsh`.

| File | Content | Tolerated damage |
|---|---|---|
| `<dsh home>/code-search/node.json` | `{"nodeUrl": "https://…"}` — the address saved at runtime | Unreadable or invalid JSON is treated as "no saved address": the plugin falls back to the configured `nodeUrl`, or to none. The file is **not** renamed or deleted (`src/node-address.ts:61-69`). |
| `<dsh home>/code-search/aliases.json` | `{"aliases": [{"name", "repoId", "gitUrl", "branch"?}]}` | Rows that fail validation, or repeat a name, are skipped and counted in `skipped`; valid rows keep working. While `skipped > 0`, any write — save, replace, delete — is refused with `CONFIG_READ_FAILED`, so the file is never silently rewritten. Limit 200 rows, names up to 80 characters, `repoId` must be 64 lowercase hex, `gitUrl` must be `http(s)` (`src/alias.ts:10-11,48-60,98-131`). |

Both files are written atomically (temp file in the same directory, fsync, rename; on Windows
`EPERM`/`EBUSY` is retried three times). Concurrent writers from two processes are not
supported — one plugin instance per home.

An important alias limitation: `repoId` must be 64 hex characters and `gitUrl` must be
`http(s)`. A node that reports `git@host:path.git` style URLs or short IDs can be searched
normally, but such a row cannot be stored as an alias and `code_alias` answers `ALIAS_INVALID`.

## Zoekt node contract

The node is **not** part of this repository and is not implemented here. `docs/development.md:5-6`
states it: the plugin is a host-tool registration layer plus a sidebar page, with no server and
no substitute HTTP client. What exists in this repository is the client side that consumes it.

So: **the node is provided by whoever deploys the plugin, and it must implement these five
endpoints.** The shapes below are read from the client code that parses them plus the test
doubles that stand in for a node; no real Zoekt node was exercised this round
(**NOT_RUN / 未验证**).

| Endpoint | Request body | Response it must return | Consumed at |
|---|---|---|---|
| `POST /repos` | `{}` or `{keyword}` | `{"repositories": [{"repoId", "gitUrl", "name"?, "branches"?: [{"name", "lastUpdated"?}]}]}` | `src/protocol.ts:44-60` |
| `POST /branches` | `{repoId, gitUrl, keyword?, page?, pageSize?}` | `{"branches": [{"name", "exact"?, "lastUpdated"?}], "total"?, "page"?, "pageSize"?, "hasMore"?}` | `src/protocol.ts:82-104` |
| `POST /search` | `{repoId, gitUrl, branch, query}` | `{"matches": [{"commit", "path", "line", "preview"?}], "truncated"?}` | `src/search-flow.ts:57-62,98-140` |
| `POST /open` | `{repoId, gitUrl, branch, commit, path, startLine, endLine}` | `{"content", "commit"?, "startLine"?, "endLine"?, "truncated"?}` | `src/open-flow.ts:226-297` |
| `POST /sync` | `{repoId, gitUrl, branch}` | Any JSON object; `INDEX_PENDING` while building | `src/search-flow.ts:88,187-190` |

### Fastest self-check (two commands)

This checks a node you already run. It does not tell you how to build one.

First the node alone, from a shell:

```bash
curl -s -X POST http://127.0.0.1:6070/repos \
  -H 'content-type: application/json' -d '{"keyword":"dsh-code-search"}'
```

**Result:** a JSON object with a `repositories` array, e.g.
`{"repositories":[{"repoId":"<64 lowercase hex>","gitUrl":"https://git.example/pay-center.git","name":"pay-center"}]}`.
An empty array is a valid answer too — the node runs but indexes nothing. A non-JSON body, an HTML
redirect or a connection error means stop here: every later call will be `error` (`HTTP_ERROR`) or
`unavailable`.

Then the same probe through the plugin, which is what the page and the tools actually use. Call it
from a chat turn: an address change needs approval.

```
code_server({nodeUrl: "http://127.0.0.1:6070"})
```

**Result:** one reply shaped like this (`src/index.ts:296-311`; `ms` and `repos` are your numbers):

```json
{"nodeUrl":"http://127.0.0.1:6070","source":"saved","tlsVerify":"insecure","reachable":true,"probe":{"path":"/repos","ms":12,"repos":3},"saved":true,"pluginVersion":"0.9.30"}
```

Three fields decide the next move:

- `reachable: true` with `probe.repos > 0` — address, transport and response shape all work; the
  next `code({text: "<repo> <branch>"})` should come back as a repository card.
- `reachable: false` — `why` / `next` say what failed, `probe.status` classifies it (`unavailable`
  = nothing answered, `error` = it answered and refused), `requestId` is for the node operator.
- `saved: true` means the address reached `node.json`. It says nothing about reachability; those are
  separate fields on purpose. A successful reply carries no top-level `status` — only `denied` and
  failures do.

Rules the client enforces, which a node has to match:

- **Branch names are full refs.** `refs/heads/…`; anything else is dropped from candidates.
- **Commits are full hashes.** 40 or 64 hex characters. Short hashes, `HEAD` or `unknown` are
  discarded and counted in `skipped`; if every hit is invalid the search returns `unknown`, not
  `ready`.
- **`/open` line window.** `endLine - startLine + 1 ≤ 300`. If the node echoes `startLine` /
  `endLine`, the echo must fall inside the requested window, otherwise the open is `unknown`.
- **Content must be non-empty** and the echoed `commit` must equal the requested one. Nodes
  that echo nothing are accepted on the requested window (compatibility path, asserted in
  `test/code-tool.test.mjs`).
- **`truncated: true`** is the only signal that lets the client mint a `more.next` ref. Without
  it, only `more.prev` is ever produced.
- **Errors** are JSON objects with optional `error`, `reason`, `stage`, `message`, `suggestion`,
  `requestId`, `retryable`. `reason: "INDEX_PENDING"` is what triggers `/sync`; any other reason
  is reported as-is (`src/diagnostics.ts:95-103`). A non-2xx body without a parseable JSON
  object becomes `HTTP_ERROR`.
- **Transport details:** `Content-Type: application/json`, `X-Request-ID` sent on every call,
  responses above 2 MB are rejected, and a base URL may carry a path prefix
  (`https://host/zoekt` → `https://host/zoekt/repos`). URLs are normalized: no userinfo, query
  or fragment; a missing scheme is assumed `https` (`src/gateway-url.ts:1-13`).
- **Timeouts the node must respect:** 120 s per `/search` and `/open`, 180 s for a background
  `/sync`, 5 s for the `code_server` probe, and 40 s / 50 s / 25 s for the three stages in
  synchronous mode (`src/core.ts:7-22`).

Compatibility with older nodes is deliberate: a node without `keyword` gets the full repository
list, a node without `/branches` falls back to manual branch input, and a node that does not
echo the line window is accepted on the requested window.

How to obtain a node is outside this package. `docs/development.md:5` says so; this repository
contains no node source, no compose file and no build script for one, so **any "run this
command to get a node" instruction would be invented and is not provided here**.

## Troubleshooting

| Symptom | What is actually happening | Do this |
|---|---|---|
| `status: unavailable`, or the page says `连通性：不可达` | Nothing answered at the address | `code_server({})` for the reason code, then check address, VPN, DNS, TLS. The reply carries `probe.ms` from a real attempt |
| `status: error` with `NOT_CONFIGURED` | No address configured | Save one on the `工具` tab, or `code_server({nodeUrl})` from chat with approval |
| Stuck on `need_repo` / `need_branch` | Target not confirmed | Answer the card with one of its `optionValue`s; re-typing the phrase produces the same card |
| Branch candidates empty, or only some branches | The node's `/branches` returned nothing usable | Type the branch name on the `候选外分支` field; the node then validates it. `BRANCH_UNAVAILABLE` means the node does not know that branch |
| `indexing` on every call | Index still building, or the background job keeps failing | Wait 60 s, repeat once. A repeated failure is remembered for 60 s and comes back as `error` with the node's reason |
| `expired` on a ref or cursor | Refs live 30 min, cursors 10 min, pending cards 10 min, tickets 2 h, and any restart drops all of them | Re-run the search; tokens from an earlier session are not reusable |
| `unknown` right after a search that looked fine | Every hit was missing a usable commit/path/line, or the open failed its evidence checks | Treat it as "not evidence", re-run; keep `requestId` if it repeats |
| `code_alias` answers `ALIAS_INVALID` | `repoId` is not 64 hex characters, or `gitUrl` is not `http(s)` (e.g. `git@host:path.git`) | Search without an alias; ask the node operator about the URL format |
| `code_alias` refuses to write, reports skipped rows | `aliases.json` contains rows the plugin cannot parse | List them, fix or delete them by hand in `<dsh home>/code-search/aliases.json`; writes stay blocked until the file parses cleanly |
| `error` with `BUDGET_EXHAUSTED` | The 120 s per-call budget ran out (shared by all node requests in that call) | Retry once with a narrower query instead of firing several calls |
| Page tab missing after install | The client bundle did not load, or the host version is outside the declared range | Check the host version, reinstall the tarball, reload the window |
| Tool replies look right in chat but the page shows nothing | Page bridge requires the host's web server; a headless/CLI session has no sidebar page | Use the tools from chat |

## Emergency paths

**The page never appears.** Confirm the host version is inside `engines.dsh`; confirm
`lib/client.js` exists in the installed copy; reload the DSH window.
**Result:** the tab `代码检索` shows up after the reload. If it does not, the tools still work from
chat — the page is a consumer of the same three tools.

**Nothing is reachable.** `code_server({})` tells you the address in use and whether the last
probe worked. Clear a bad saved address with `code_server({reset: true})` (approval required) or
`清除已保存` on the `工具` tab; the plugin then falls back to the configured `nodeUrl`, or to
`NOT_CONFIGURED`, which is a readable state, not a crash.
**Result:** `reachable: false` with a `why`, then `NOT_CONFIGURED` (or `unavailable`) on the next
search — an address you can read, not a hang.

**An address change was refused.** `denied` is the correct outcome when approval is missing: no
approval in a chat turn (`allowed-once` not granted) or no `confirmed: true` from the page. Re-do
the change where the approval can be routed: the page's `确认修改`, or a chat turn.
**Result:** `denied` in the reply and `nodeUrl` still the old value — `code_server({})` is the
proof, it reads the address actually in use.

**Every token is stale.** A plugin reload or host restart drops refs, cursors, tickets and
pending cards. The session log keeps the old tokens, which now resolve to `expired`.
**Result:** the old ref answers `expired`; one fresh `code({query, taskId})` returns new refs that
answer `ok`.

**Roll back to the previous version.** Keep the tarball of a version that worked and install it the
same way as Install Path A. This repository has no git tags and publishes nothing to npm, so without
a kept tarball the only way back is the commit that carries that version (`git log`, then
`npm install && npm run pack:tgz`).

```bash
dsh plugin --profile desktop add ./dsh-code-search-0.9.26.tgz   # NOT_RUN: no dsh CLI in sandbox
```

**Result:** the profile lists the older version again. `node.json` and `aliases.json` keep working —
nothing in them is version-specific, so there is no migration step. Where the profile keeps the
installed copy depends on the host layout and is not verified here.

**Remove the plugin.**

```bash
dsh plugin --profile desktop remove dsh-code-search   # NOT_RUN: no dsh CLI in sandbox
```

**Result:** the package is gone from the profile and the tab disappears after a reload; the plugin's
data does not. Removing the package leaves `<dsh home>/code-search/` in place — delete that directory
yourself if you also want to drop the saved address and the alias book.

**Wrong target confirmed.** Call `code({text: …})` again, or click `刷新候选` / `重新选目标`.
**Result:** a repository card for the new phrase, a new `taskId` after confirmation, and old refs
that still work until they expire, reported with `sourceTaskId`.

## Version and compatibility

This documentation set corresponds to `0.9.30` (`package.json`). Facts worth stating plainly:

- `CHANGELOG.md` latest entry is `0.9.26`; `0.9.27`–`0.9.30` are not written up there yet. The
  README, `package.json` and the tarball name all say `0.9.30`; the changelog is behind.
- Test count `251` is a static count of `test(...)` cases across `test/*.test.mjs` (checked
  2026-12-20) and matches the `0.9.26` changelog. Executing them is **NOT_RUN** this round: no
  `node_modules` in the sandbox.
- Host range, peer range and Node baseline come from `package.json` only. They were smoke-tested
  against DSH 0.3.0-rc.1 / `dsh-tools@0.3.0-rc.1` in an earlier round (recorded in
  [`docs/development.md`](docs/development.md)); not re-run here.
- `AGENTS.md` still says `0.9.26` in its first line. It is the maintainer document and was out
  of scope for this round; treat `package.json` as the version source.

## Development

Commands, all defined in `package.json` `scripts`:

| Command | What it runs | Prerequisite |
|---|---|---|
| `npm install` | dependencies, including the vendored `dsh-plugin-kit` | Node `>=22.23.2` |
| `npm run verify` | typecheck → tests → build → perf guard → tarball check | — |
| `npm test` | `node --experimental-strip-types --test test/*.test.mjs` | — |
| `npm run typecheck` | `tsc --noEmit` | — |
| `npm run build` | host bundle + client bundle | — |
| `npm run perf:guard` | median of five runs, budget 3× baseline | — |
| `npm run pack:check` | tarball contents, bundle shape, locale metadata | — |
| `npm run pack:tgz` | `npm pack` into the repo root | — |
| `npm run pack:prune` | lists stale tarballs; `-- --apply` deletes | — |
| `DSH_SDK_NODE_MODULES=<dir> npm run smoke:host` | real SDK smoke against a local HTTP node | a directory containing `@deepseek-ai/dsh-tools` |

Local dev console (separate from the DSH page):

```bash
npm run build
CODE_SEARCH_NODE=http://127.0.0.1:6070 node --experimental-strip-types --no-warnings ui/server.mjs
```

Module layout, release order and the Node baseline: [`docs/development.md`](docs/development.md).
Performance numbers: [`docs/perf-baseline.md`](docs/perf-baseline.md). Contributor rules:
`AGENTS.md` in the repository root.

Automated results are reported separately from real-host results. This round ran no build, no
test and no host session — see [Version and compatibility](#version-and-compatibility) and the
round report for the `NOT_RUN` list.

## Known boundaries

- **No cross-repository search.** One repo and one branch per target.
- **No path direct read.** Reading arbitrary files is not a feature; you open refs that came from
  a search. `code({ref})` with a made-up ref is `expired`.
- **Session state is in memory.** Refs, cursors, tickets and pending cards do not survive a
  restart or a plugin reload.
- **Continuation depends on the node.** A node that neither echoes the line window nor sets
  `truncated: true` only ever gets `more.prev`; `more.next` is never guessed.
- **TLS is not verified by default.** Recorded decision, one warning at startup.
- **Chinese-only page copy.** `locale/en.json` and `locale/zh.json` carry the plugin title and
  description only; there is no i18n layer inside the page (`src/status.ts` also labels status
  words in Chinese).
- **No screenshot.** See [Screenshot status](#screenshot-status).

## Local dev console (`ui/`)

`ui/` is a local test bench for this repository — not part of the plugin and **not published in
the npm package** (`files` in `package.json` does not include it). It serves a small page on
`127.0.0.1:4318` that calls the node directly, skipping DSH's tool registration and approval
layer, and keeps its state in a temp directory so it cannot damage your real `aliases.json`.
Use it to inspect raw node responses; use the DSH sidebar page to validate the shipped path.
Details: `ui/README.md`.

## Docs

- [`docs/development.md`](docs/development.md) — module map, verification gates, release order
- [`docs/perf-baseline.md`](docs/perf-baseline.md) — performance baseline and measurements
- ADRs: [TLS defaults](docs/adr/0001-default-insecure-tls.md),
  [page tokens are plugin-side](docs/adr/0002-page-tokens-plugin-side.md),
  [async indexing](docs/adr/0003-async-indexing.md),
  [execution budget](docs/adr/0004-execution-budget.md),
  [branch trust boundary](docs/adr/0005-branch-trust-boundary.md),
  [page node-change confirmation](docs/adr/0006-page-node-change-confirmation.md),
  [open continuation](docs/adr/0007-open-continuation.md)

## License

[Apache-2.0](LICENSE) © 2026 刘帅卓. Trademarks are not covered by this license.

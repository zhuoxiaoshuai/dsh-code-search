# dsh-code-search — Zoekt-backed code search plugin for DSH

Code search tools for DSH: four host tools (`code`, `code_server`, `code_alias`, `code_help`), an embedded in-sidebar
assistant with its own isolated memory, and a native sidebar page. It resolves a repository and branch,
confirms the target with the user, then searches code through a Zoekt node and opens
files at pinned commits. Built for agents that must not guess a repo, a branch, a path
or a commit hash.

![version](https://img.shields.io/badge/version-0.9.43-blue)
![node](https://img.shields.io/badge/node-%3E%3D22.23.2-339933)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6)
![build](https://img.shields.io/badge/bundle-esbuild-FFCF00)
![search](https://img.shields.io/badge/index-Zoekt-00ADD8)
![tests](https://img.shields.io/badge/tests-264%20passing-brightgreen)
![DSH](https://img.shields.io/badge/DSH-0.3.x%20host%2Bclient-5B5BD6)

## Feature highlights

| Capability | What you get | Where it lives |
|---|---|---|
| Target resolution with confirmation | Repository and branch are ranked from aliases or the node's repo list. Branch candidates always come from the node's `/branches` (all remote branches, including ones not downloaded to the mirror yet). Inferred targets always come back as a card; a branch skips the card only when it is already visible on it. | `repo-stage.ts`, `branch-stage.ts`, `branch-card.ts`, ADR-0005 |
| Commit-pinned evidence | Every hit carries a full 40- or 64-character commit. An open is rejected as `unknown` when content is empty, the commit differs, or the echoed line window falls outside the request. | `open-flow.ts`, `protocol.ts` |
| Context budget | 20 hits per search; 400 characters per line; 12,000 per open; 24,000 per three-ref batch. `contentChars` / `contentTruncated` report what was clipped. | `limits.ts`, `open-flow.ts`, `test/result-budget.test.mjs` |
| File continuation | An open returns `more.next` / `more.prev` refs (same `f_` shape) for the adjacent window of the same commit and path. The next window starts at the first undelivered line, so clipped or truncated windows continue without gaps or repeats; no new `code` parameter and no path direct read. | `open-flow.ts`, `result-store.ts`, ADR-0007 |
| Zero-hit guidance | A search with no hits turns the query shape into up to three concrete rewrites in `next` (drop `sym:` / `file:` qualifiers, `case:yes` → `case:no`, drop regex metacharacters, narrow to one identifier). | `query-hint.ts`, `limits.ts` |
| Per-call execution budget | One `code` call shares 120 seconds of node time inside the host's 130-second tool budget; an exhausted budget is a retryable `BUDGET_EXHAUSTED` instead of a host `aborted`. | `budget.ts`, `core.ts`, ADR-0004 |
| Task isolation | State is bucketed by `taskId`; a ref opened under a different task carries `sourceTaskId`; only explicit sources move the session pointer. | `code-tool.ts`, ADR-0002 |
| Full remote branch list | `/branches` runs `ls-remote --heads` on the node, so remote-only branches appear beside downloaded ones; `lastUpdated` only marks branches already mirrored. The plugin never derives candidates from a local checkout's `refs/heads`. | `branch-stage.ts`, `branch-page.ts`, `test/resolver.test.mjs` |
| Alias book with tolerance | Bad rows are skipped and counted; reads still work; writes refuse to overwrite a file that holds unreadable rows. | `alias.ts` |
| Async indexing with failure memory | `INDEX_PENDING` returns `indexing` + `syncStarted` immediately; `/sync` runs in the background (180 s cap, one job per branch). A failed job is remembered for 60 s so the next search reports `error` instead of silently retrying. | `search-flow.ts` |
| Safe node handling | Address changes need approval — host approval for model calls, an in-page confirmation for the sidebar page; self-signed TLS is accepted by default with one startup warning; local JSON is written atomically. | `index.ts`, `core.ts`, `atomic-file.ts` |
| In-DSH console | A native sidebar page shows repository candidates, branch confirmation, search hits, commit-pinned file views, tool readouts and per-step request/response. All business calls use the registered tools through one generic bridge. | `src/client/`, `tool-bridge.ts` |
| Embedded assistant | The page's 「助手」 button opens 「代码检索助手」: a host-side chat session whose tool whitelist is only this plugin's five tools (`code`, `code_server`, `code_alias`, `code_help`, `code_search_memory`). It has its own long-term memory (`<DSH_HOME>/code-search/assistant-memory.json`), isolated from other plugins and normal sessions. | `src/chat-kit/`, `src/client/code-search-chat.tsx` |
| In-plugin help | `code_help` is a read-only tool (no node call, no network) that answers "what is this plugin / how do I do X / why did Y fail" with 13 help topics, a tool catalog and keyword search. Content is kept in sync with the Chinese user manual `docs/操作手册.md`. | `src/help.ts`, `docs/操作手册.md` |

## Tech stack

- **TypeScript 5.9**, compiled to a single esbuild host bundle (`lib/index.js`) and a
  client bundle (`lib/client.js`), Node `>=22.23.2` (the measured baseline; every node
  request also relies on `AbortSignal.any`).
- **Host compatibility:** `engines.dsh: ">=0.2.2-rc.2 <0.3.0 || >=0.3.0-0 <0.4.0"`, peer
  `@deepseek-ai/dsh-tools: ">=0.2.3-alpha.2 <0.3.0 || >=0.3.0-0 <0.4.0"`. The range is
  written in two segments so standard-semver readers (npm, pnpm) also accept the
  `0.3.0-rc.x` prereleases the desktop host actually ships; the window is exercised
  against DSH 0.3.0-rc.1 with `dsh-tools@0.3.0-rc.1` (see `docs/development.md`).
- **Runtime deps:** only `@deepseek-ai/schemastery`; `@deepseek-ai/cordis`,
  `@deepseek-ai/dsh-tools`, `react` and `react-dom` are peer dependencies. React is
  provided by DSH's module table and is not bundled into the plugin.
- **Tests:** Node's built-in test runner, 264 tests, plus a host+client tarball check
  and a perf guard (median of five runs, budget = 3× baseline).
- **Node contract:** `POST /repos`, `POST /branches`, `POST /search`, `POST /open`
  (≤300 lines), `POST /sync` — the plugin never extends it, and older nodes without
  `keyword` or `/branches` fall back to full lists or manual branch input.
- **13 status words**, single-sourced in `status.ts`: `ready`, `ok`, `indexing`,
  `need_repo`, `need_branch`, `unknown`, `invalid`, `expired`, `not_found`, `denied`,
  `unavailable`, `error`, `aborted`.

Module map, release flow and the Node baseline live in
[docs/development.md](docs/development.md); design decisions in [docs/adr/](docs/adr/).

## Install

1. Clone the repository and run `npm install`. The vendored plugin kit
   (`vendor/dsh-plugin-kit-0.4.0.tgz`) is tracked in git, so a clean checkout installs
   without extra steps.
2. `npm run verify` — typecheck, 264 tests, bundle, perf guard, tarball check.
3. `npm run pack:tgz` produces `dsh-code-search-0.9.43.tgz` in the repository root.
4. Install that tarball into your DSH profile with the profile's plugin install flow.
   Do not edit `lib/` inside the installed copy. The profile must resolve React 19 from
   the DSH host; the plugin does not ship it.
5. Point the plugin at a Zoekt node: `code_server({nodeUrl: "https://search.example:7443"})`
   at runtime, or `nodeUrl` in the profile patch. Runtime address changes from the model
   require host approval (a model turn is open); from the sidebar page they use the in-page
   "确认修改" confirmation (`confirmed: true`), because the page bridge has no turn to route
   approval through. An address supplied by configuration takes effect at startup and logs
   one `node-configured` warning.
6. Confirm wiring with `code({text: "pay-center master"})`.

**Result:** the first call returns a `need_repo` card — that is the intended first
step, not an error.

## Quick start

```text
code({text: "pay-center master"})                       // repository card
code({resolutionId: "r_…", optionValue: "repo:…"})      // branch card or ready
code({resolutionId: "r_…", optionValue: "branch:refs/heads/master"})
code({query: "OrderService timeout"})                   // hits with refs
code({ref: "f_…"})                                      // content at the pinned commit
code({ref: "f_…"})                                      // more.next / more.prev: adjacent windows of the same file
code({cursor: "q_…"})                                   // next page, no node call
```

Keep the `taskId` from the result on follow-up calls; that is what keeps one
investigation separate from another.

## Tools

| Tool | Use it for | Key inputs | Returns |
|---|---|---|---|
| `code` | Locate, search, page, open | `text`, `repo`, `branch`, `query`, `resolutionId`, `optionValue`, `page`, `pageSize`, `taskId`, `ref`, `refs`, `cursor`, `before`, `after` | Card (`need_repo` / `need_branch`), hits with `ref` + `commit`, or file content plus `more.next` / `more.prev` continuation refs |
| `code_alias` | Remember spoken names | `name`, `repoId`, `gitUrl`, `branch`, `replace`, `remove` | Stored alias, `conflict`, `found: false`, or `skipped` rows |
| `code_server` | Inspect or change the node | `nodeUrl`, `reset`, `stats`, `confirmed` | Address with `source` and TLS mode, plus `reachable` / `probe` from a real `POST /repos` (latency, repo count, or the failure reason) |
| `code_help` | Ask what the plugin is, how to operate it, or how to troubleshoot | `topic`, `query` | Help topic body, capability overview with the live tool catalog, or keyword matches; read-only, never touches the node |

`code_search_memory` is registered automatically by the chat wiring for the embedded assistant and is
part of its whitelist only; the page bridge still allows only `code` / `code_server` / `code_alias`.

## Status words

| Status | Next action |
|---|---|
| `ready` | Target confirmed. Send the query. |
| `ok` | Content returned. Use the refs or answer from the text. |
| `indexing` | Branch index is building. Wait 60 seconds, then repeat the call. |
| `need_repo` | Answer the card with `optionValue`. |
| `need_branch` | Answer the branch card, or type a branch name to get a confirmation. |
| `unknown` | No usable hit, or an unverifiable open. Broaden the query or re-run the search. |
| `invalid` | Fix the field named in `field` / `expected`, then retry. |
| `expired` | Cursor, ref, or card lease is gone. Start a fresh search. |
| `not_found` | The node has no repositories at all. Check the node address. |
| `denied` | The host refused an address change (or the change came without confirmation); the old address is unchanged. |
| `unavailable` | Transport failure or unreachable node. Check node, VPN, DNS; only this case allows the gateway. |
| `error` | The node answered with a failure, or the budget ran out. Keep `requestId`; narrow the scope. |
| `aborted` | The caller cancelled. Do not retry on your own. |

## Configuration

| Key | Default | Effect |
|---|---|---|
| `nodeUrl` | empty | Zoekt node base address. Model calls change it through host approval, page calls through the in-page confirmation; `code_server({reset: true})` clears it. |
| `tlsVerify` | `false` | `false` accepts self-signed nodes and logs one `insecure-transport` warning; `true` verifies certificates. |
| `asyncIndexing` | `true` | `true` returns `indexing` immediately; `false` waits through sync-then-retry, bounded to 40 / 50 / 25 seconds. |

Local state: `code-search/node.json`, `code-search/aliases.json` and
`code-search/assistant-memory.json` under the DSH home, all written atomically. Alias
rows the plugin cannot read are skipped and counted; the memory file is isolated per
plugin assistant and only injected into the embedded assistant's sessions.

Session state — `taskId` buckets, confirmed-target tickets, `f_` refs, `q_` cursors and
pending cards — lives in process memory only. Restarting DSH or reloading the plugin
expires everything the earlier session issued; the session log still shows the tokens,
so re-run the search instead of replaying them.

## Troubleshooting

**`status: "unavailable"`** — node unreachable. Check the address with `code_server`,
then VPN / DNS / TLS. This is the only status that suggests the `dsh_hub_code_search`
gateway.

**Stuck on `need_repo` or `need_branch`** — the target is not confirmed yet. Answer the
card with one of its `optionValue`s; re-typing the phrase produces the same card.

**`indexing` on every call** — index still building, or the background job keeps
failing. Wait 60 seconds and repeat once; an `error` reply carries the node reason and
`requestId`.

**`expired` on a ref or cursor** — refs live 30 minutes, cursors 10 minutes, and a
plugin restart drops all of them. Re-run the search; do not replay the token.

**`error` with `BUDGET_EXHAUSTED`** — the 120-second budget ran out. Retry once with a
narrower request rather than firing several calls.

**Nothing hits** — read the rewrite hints in `next` (for example drop a `sym:` or `file:`
qualifier, or search one identifier at a time). An empty query falls back to "换关键词或搜索式后重试".

**A file is longer than the open window** — pass `more.next` (or `more.prev`) back as
`code({ref})`. Continuation refs stay on the same commit and path; valid `before`/`after`
are ignored for them. If the `next` ref returns `unknown` with the tail message, the file
has ended.

## Development

```bash
npm install
npm run verify        # typecheck, tests, build, perf guard, tarball check
npm run pack:tgz
DSH_SDK_NODE_MODULES=<dir with @deepseek-ai/dsh-tools> npm run smoke:host
```

`npm run pack:prune` lists stale packs; only `--apply` deletes. Module layout, release
steps and the Node baseline: [docs/development.md](docs/development.md). Contributor
rules: [AGENTS.md](AGENTS.md).

## Docs

- [用户操作手册（中文，含操作步骤与故障排查）](docs/操作手册.md) — the same content the assistant's `code_help` tool serves
- [Development and release](docs/development.md)
- [Performance baseline](docs/perf-baseline.md)
- ADRs: [TLS defaults](docs/adr/0001-default-insecure-tls.md),
  [plugin-side page tokens](docs/adr/0002-page-tokens-plugin-side.md),
  [async indexing](docs/adr/0003-async-indexing.md),
  [execution budget](docs/adr/0004-execution-budget.md),
  [branch trust boundary](docs/adr/0005-branch-trust-boundary.md),
  [page node change confirmation](docs/adr/0006-page-node-change-confirmation.md),
  [open continuation](docs/adr/0007-open-continuation.md)

## Known boundaries

- **Session state is in memory.** Refs, cursors, tickets and pending cards do not survive
  a restart or a plugin reload; re-derive them from a fresh search.
- **Continuation depends on the node's `truncated` flag.** Older nodes that neither echo
  the line window nor return `truncated: true` only get `more.prev` (lines before the
  window are known to exist); `more.next` is never guessed. Every open also mints up to
  two `f_` tokens that share the 500-entry LRU and the 30-minute TTL with hit refs.
- **TLS is not verified by default.** Self-signed nodes are accepted with one
  `insecure-transport` warning; set `tlsVerify: true` to enforce certificates. A
  non-loopback `http:` node additionally logs `plaintext-transport`. The default is a
  recorded decision, not an oversight (`docs/adr/0001-default-insecure-tls.md`).
- **Chinese-only UI copy.** The sidebar page and the tool descriptions ship hard-coded
  Chinese strings. The package does carry host-read metadata in `locale/en.json` and
  `locale/zh.json` (plugin title and description only), plus `assets/icon.svg`; that is
  the whole localisation surface — the page itself has no i18n layer.

## License

[Apache-2.0](LICENSE) © 2026 刘帅卓。商标不在本许可范围内。

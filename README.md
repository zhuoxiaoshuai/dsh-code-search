# dsh-code-search — Zoekt-backed code search plugin for DSH

Code search tools for DSH: a host-only plugin that resolves a repository and branch,
confirms the target with the user, then searches code through a Zoekt node and opens
files at pinned commits. Built for agents that must not guess a repo, a branch, a path
or a commit hash.

![version](https://img.shields.io/badge/version-0.7.14-blue)
![node](https://img.shields.io/badge/node-%3E%3D18.17-339933)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6)
![build](https://img.shields.io/badge/bundle-esbuild-FFCF00)
![search](https://img.shields.io/badge/index-Zoekt-00ADD8)
![tests](https://img.shields.io/badge/tests-235%20passing-brightgreen)
![DSH](https://img.shields.io/badge/DSH-0.2.x%20host--only-5B5BD6)

## Feature highlights

| Capability | What you get | Where it lives |
|---|---|---|
| Target resolution with confirmation | Repository and branch are ranked from aliases, the local checkout, or the node's repo list. Inferred targets always come back as a card; a branch skips the card only when it is already visible on it. | `repo-stage.ts`, `branch-stage.ts`, `branch-card.ts`, ADR-0005 |
| Commit-pinned evidence | Every hit carries a full 40- or 64-character commit. An open is rejected as `unknown` when content is empty, the commit differs, or the echoed line window falls outside the request. | `open-flow.ts`, `protocol.ts` |
| Context budget | 20 hits per search; 400 characters per line; 12,000 per open; 24,000 per three-ref batch. `contentChars` / `contentTruncated` report what was clipped. | `limits.ts`, `open-flow.ts`, `test/result-budget.test.mjs` |
| Per-call execution budget | One `code` call shares 65 seconds of node time inside the host's 75-second tool budget; an exhausted budget is a retryable `BUDGET_EXHAUSTED` instead of a host `aborted`. | `budget.ts`, `core.ts`, ADR-0004 |
| Task isolation | State is bucketed by `taskId`; a ref opened under a different task carries `sourceTaskId`; only explicit sources move the session pointer. | `code-tool.ts`, ADR-0002 |
| Fast local checkout probe | Reads `HEAD`, `[remote "origin"]`, refs and `packed-refs` straight from `.git` (worktrees follow `commondir`): 5.5 ms median against 366.7 ms for three git processes, cached for 5 minutes. | `local-git.ts`, `docs/perf-baseline.md` |
| Alias book with tolerance | Bad rows are skipped and counted; reads still work; writes refuse to overwrite a file that holds unreadable rows. | `alias.ts` |
| Async indexing with failure memory | `INDEX_PENDING` returns `indexing` + `syncStarted` immediately; `/sync` runs in the background (90 s cap, one job per branch). A failed job is remembered for 60 s so the next search reports `error` instead of silently retrying. | `search-flow.ts` |
| Safe node handling | Address changes need host approval; self-signed TLS is accepted by default with one startup warning; local JSON is written atomically. | `index.ts`, `core.ts`, `atomic-file.ts` |

## Tech stack

- **TypeScript 5.9**, compiled to a single esbuild bundle (`lib/index.js`), Node `>=18.17`
  (every node request relies on `AbortSignal.any`).
- **Runtime deps:** only `@deepseek-ai/schemastery`; `@deepseek-ai/cordis` and
  `@deepseek-ai/dsh-tools` are peer dependencies. No HTTP client, no logger library.
- **Tests:** Node's built-in test runner, 235 tests, plus a tarball check and a perf
  guard (median of five runs, budget = 3× baseline).
- **Node contract:** `POST /repos`, `POST /branches`, `POST /search`, `POST /open`
  (≤300 lines), `POST /sync` — the plugin never extends it, and older nodes without
  `keyword` or `/branches` fall back to full lists or manual branch input.
- **13 status words**, single-sourced in `status.ts`: `ready`, `ok`, `indexing`,
  `need_repo`, `need_branch`, `unknown`, `invalid`, `expired`, `not_found`, `denied`,
  `unavailable`, `error`, `aborted`.

Module map, release flow and the Node baseline live in
[docs/development.md](docs/development.md); design decisions in [docs/adr/](docs/adr/).

## Install

1. `npm install`, then `npm run verify` — typecheck, 235 tests, bundle, perf guard,
   tarball check.
2. `npm run pack:tgz` produces `dsh-code-search-0.7.14.tgz` in the repository root.
3. Install that tarball into your DSH profile with the profile's plugin install flow.
   Do not edit `lib/` inside the installed copy.
4. Point the plugin at a Zoekt node: `code_server({nodeUrl: "https://search.example:7443"})`
   at runtime, or `nodeUrl` in the profile patch. Address changes require host approval.
5. Confirm wiring with `code({text: "pay-center master"})`.

**Result:** the first call returns a `need_repo` card — that is the intended first
step, not an error.

## Quick start

```text
code({text: "pay-center master"})                       // repository card
code({resolutionId: "r_…", optionValue: "repo:…"})      // branch card or ready
code({resolutionId: "r_…", optionValue: "branch:refs/heads/master"})
code({query: "OrderService timeout"})                   // hits with refs
code({ref: "f_…"})                                      // content at the pinned commit
code({cursor: "q_…"})                                   // next page, no node call
```

Keep the `taskId` from the result on follow-up calls; that is what keeps one
investigation separate from another.

## Tools

| Tool | Use it for | Key inputs | Returns |
|---|---|---|---|
| `code` | Locate, search, page, open | `text`, `repo`, `branch`, `query`, `resolutionId`, `optionValue`, `page`, `pageSize`, `taskId`, `ref`, `refs`, `cursor`, `before`, `after` | Card (`need_repo` / `need_branch`), hits with `ref` + `commit`, or file content |
| `code_alias` | Remember spoken names | `name`, `repoId`, `gitUrl`, `branch`, `replace`, `remove` | Stored alias, `conflict`, `found: false`, or `skipped` rows |
| `code_server` | Inspect or change the node | `nodeUrl`, `reset`, `stats` | Address with `source`, TLS mode, or process counters |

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
| `denied` | The host refused an address change; the old address is unchanged. |
| `unavailable` | Transport failure or unreachable node. Check node, VPN, DNS; only this case allows the gateway. |
| `error` | The node answered with a failure, or the budget ran out. Keep `requestId`; narrow the scope. |
| `aborted` | The caller cancelled. Do not retry on your own. |

## Configuration

| Key | Default | Effect |
|---|---|---|
| `nodeUrl` | empty | Zoekt node base address. Changing it needs host approval; `code_server({reset: true})` clears it. |
| `tlsVerify` | `false` | `false` accepts self-signed nodes and logs one `insecure-transport` warning; `true` verifies certificates. |
| `asyncIndexing` | `true` | `true` returns `indexing` immediately; `false` waits through sync-then-retry, bounded to 20 / 25 / 15 seconds. |

Local state: `code-search/node.json` and `code-search/aliases.json` under the DSH home,
written atomically. Rows the plugin cannot read are skipped and counted.

## Troubleshooting

**`status: "unavailable"`** — node unreachable. Check the address with `code_server`,
then VPN / DNS / TLS. This is the only status that suggests the `dsh_hub_code_search`
gateway.

**Stuck on `need_repo` or `need_branch`** — the target is not confirmed yet. Answer the
card with one of its `optionValue`s; re-typing the phrase produces the same card.

**`indexing` on every call** — index still building, or the background job keeps
failing. Wait 60 seconds and repeat once; an `error` reply carries the node reason and
`requestId`.

**`expired` on a ref or cursor** — refs live 30 minutes, cursors 10 minutes. Re-run the
search; do not replay the token.

**`error` with `BUDGET_EXHAUSTED`** — the 65-second budget ran out. Retry once with a
narrower request rather than firing several calls.

**Nothing matches** — pass `text` as repository and branch words only, not a whole
sentence. A miss falls back to the full repository list.

## Development

```bash
npm install
npm run verify        # typecheck, tests, build, perf guard, tarball check
npm run pack:tgz
```

`npm run pack:prune` lists stale packs; only `--apply` deletes. Module layout, release
steps and the Node baseline: [docs/development.md](docs/development.md). Contributor
rules: [AGENTS.md](AGENTS.md).

## Docs

- [Development and release](docs/development.md)
- [Performance baseline](docs/perf-baseline.md)
- ADRs: [TLS defaults](docs/adr/0001-default-insecure-tls.md),
  [plugin-side page tokens](docs/adr/0002-page-tokens-plugin-side.md),
  [async indexing](docs/adr/0003-async-indexing.md),
  [execution budget](docs/adr/0004-execution-budget.md),
  [branch trust boundary](docs/adr/0005-branch-trust-boundary.md)

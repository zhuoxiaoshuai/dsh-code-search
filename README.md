# dsh-code-search

Host-only DSH plugin. It finds the repository you mean, confirms it once, then searches
and opens code at pinned commits — without asking the model to guess a repo, a branch,
a path, or a commit hash.

![version](https://img.shields.io/badge/version-0.7.14-blue)
![node](https://img.shields.io/badge/node-%3E%3D18.17-339933)
![tests](https://img.shields.io/badge/tests-235%20passing-brightgreen)
![DSH](https://img.shields.io/badge/DSH-0.2.x%20host--only-5B5BD6)

## Why this plugin

Four behaviours separate it from a thin wrapper around a search endpoint:

- **No guessed targets.** A repository or branch inferred from a fuzzy phrase always
  goes through a confirmation card. A branch is accepted directly only when it is one
  of the candidates already on the card; anything else earns another confirmation.
- **Evidence stays pinned.** Every hit carries a full 40- or 64-character commit. An
  open is rejected as `unknown` when the content is empty, the commit differs from the
  request, or the echoed line window falls outside the requested one.
- **Context has a ceiling.** A search returns at most 20 hits. An open clips each line
  to 400 characters, one reference to 12,000 characters, and a three-ref batch to
  24,000 in total; `contentChars` and `contentTruncated` report what was cut.
- **One call, one budget.** A `code` call runs under a single 65-second execution
  budget inside the host's 75-second tool budget, so two sequential `/repos` requests
  cannot overrun the host and come back as `aborted`.

Two supporting paths matter in daily use: the local `.git` probe answers in a few
milliseconds (three git processes only as a fallback), and an unreachable node is the
only case that points at the code gateway — a server-side 500 stays `error` with a
`requestId`.

## Install

1. Run `npm install`, then `npm run verify`. That gate covers typecheck, the 235-test
   suite, the esbuild bundle, the perf guard, and the tarball check.
2. Run `npm run pack:tgz`. The tarball `dsh-code-search-0.7.14.tgz` appears in the
   repository root.
3. Install the tarball into your DSH profile using the same plugin install flow you
   use for other DSH plugins. Do not edit `lib/` inside the installed copy.
4. Point the plugin at a search node, either at runtime with
   `code_server({nodeUrl: "https://search.example:7443"})` or with `nodeUrl` in the
   profile patch. Changing the address always asks the host for approval.
5. Run one search to confirm the wiring: `code({text: "pay-center master"})`.

**Result:** the first call returns a `need_repo` card instead of a search result. That
is the intended first step — the plugin is asking you to confirm the target.

## Quick start

```text
code({text: "pay-center master"})                       // repository card
code({resolutionId: "r_…", optionValue: "repo:…"})      // branch card or ready
code({resolutionId: "r_…", optionValue: "branch:refs/heads/master"})
code({query: "OrderService timeout"})                   // hits with refs
code({ref: "f_…"})                                      // content at the pinned commit
code({cursor: "q_…"})                                   // next page, no node call
```

Follow-up calls keep the same `taskId` the result returned. That is what keeps one
investigation from leaking into another; a `ref` opened under a different task adds
`sourceTaskId` so reused evidence is labelled.

## Tools

| Tool | Use it for | Key inputs | Returns |
|---|---|---|---|
| `code` | Locate, search, page, open | `text`, `repo`, `branch`, `query`, `resolutionId`, `optionValue`, `page`, `pageSize`, `taskId`, `ref`, `refs`, `cursor`, `before`, `after` | A card (`need_repo` / `need_branch`), hits with `ref` + `commit`, or file content; all under one `status` |
| `code_alias` | Remember spoken names | `name`, `repoId`, `gitUrl`, `branch`, `replace`, `remove` | Stored alias, `conflict`, `found: false`, or `skipped` rows |
| `code_server` | Inspect or change the node | `nodeUrl`, `reset`, `stats` | Address with `source`, TLS mode, or process counters |

## How a call flows

1. **Locate.** `text` is ranked against aliases, the local checkout, and the node's
   repository list. A miss falls back to the full list instead of failing.
2. **Confirm.** Cards carry `resolutionId` and stable `optionValue`s. Nothing is
   searched until the repository — and every branch the user has not seen — is
   confirmed.
3. **Search.** Hits are compact: `ref`, path, line, full commit, clipped preview. Hits
   without a full commit or a safe line are skipped and counted.
4. **Open.** `ref` pins the commit; `refs` opens up to three in one call and reports
   per-entry status, so one expired ref does not hide the rest.

When a branch is not indexed yet, the reply is `indexing` with `syncStarted` and
`retryAfterMs`; `/sync` runs in the background, bounded to 90 seconds per branch, one
job per branch. A failed background job is remembered for 60 seconds — the next search
returns `error` with the node reason and request id instead of silently starting
another sync.

## Status words

Thirteen values, shared by the tools and the result cards. The second column is what to
do when you see it.

| Status | Next action |
|---|---|
| `ready` | Target confirmed. Send the query. |
| `ok` | Content returned. Use the refs or answer from the text. |
| `indexing` | Branch index is building. Wait 60 seconds, then repeat the same call. |
| `need_repo` | Answer the card with `optionValue`. |
| `need_branch` | Answer the branch card, or type a branch name to get a confirmation. |
| `unknown` | No usable hit, or an unverifiable open. Broaden the query or re-run the search. |
| `invalid` | Fix the field named in `field` / `expected`, then retry. |
| `expired` | The cursor, ref, or card lease is gone. Start a fresh search. |
| `not_found` | The node has no repositories at all. Check the node address. |
| `denied` | The host refused an address change; the old address is unchanged. |
| `unavailable` | Transport failure or unreachable node. Check the node, VPN, or DNS; only this case allows the gateway. |
| `error` | The node answered with a failure, or the budget ran out. Keep `requestId`; narrow the scope. |
| `aborted` | The caller cancelled. Do not retry on your own. |

## Configuration

| Key | Default | Effect |
|---|---|---|
| `nodeUrl` | empty | Search node base address. Changing it needs host approval; `code_server({reset: true})` clears it. |
| `tlsVerify` | `false` | `false` accepts self-signed nodes and logs one `insecure-transport` warning at startup; `true` verifies certificates. |
| `asyncIndexing` | `true` | `true` returns `indexing` immediately; `false` waits through sync-then-retry, with the three stages bounded to 20 / 25 / 15 seconds. |

Local state lives under the DSH home: `code-search/node.json` and
`code-search/aliases.json`. Both are written atomically (temp file, fsync, rename), so
a crash cannot leave half a JSON document. Alias rows the plugin cannot read are
skipped and counted; every write refuses to overwrite a file that still holds
unreadable rows.

## Troubleshooting

**`status: "unavailable"`** — the plugin could not reach the node. Check the address
with `code_server`, then the network path (VPN, DNS, TLS). This is the only status that
suggests the `dsh_hub_code_search` gateway.

**Stuck on `need_repo` or `need_branch`** — the target is not confirmed yet. Answer the
card with one of its `optionValue`s. Re-typing the same phrase will produce the same
card.

**`indexing` every time** — the branch is still being indexed or the background job
kept failing. Wait 60 seconds and repeat once; if it returns `error`, use the
`requestId` when checking the node.

**`expired` on a ref or cursor** — evidence leases are 30 minutes for refs and 10
minutes for cursors. Re-run the search; do not replay the old token.

**`error` with `BUDGET_EXHAUSTED`** — the 65-second budget ran out before the node
answered. Retry once with a narrower request (a confirmed repo, one query) rather than
firing several calls in a row.

**Nothing matches** — pass `text` as the repository and branch words only, not a whole
sentence. A miss falls back to the full repository list, so a card still comes back.

## Development

```bash
npm install
npm run verify        # typecheck, tests, build, perf guard, tarball check
npm run pack:tgz
```

`npm run pack:prune` lists stale packs; only `--apply` deletes them. Module layout,
release steps, and the Node baseline are documented in
[docs/development.md](docs/development.md); contributor rules live in
[AGENTS.md](AGENTS.md).

## Docs

- [Development and release](docs/development.md)
- [Performance baseline](docs/perf-baseline.md)
- ADRs: [TLS defaults](docs/adr/0001-default-insecure-tls.md),
  [plugin-side page tokens](docs/adr/0002-page-tokens-plugin-side.md),
  [async indexing](docs/adr/0003-async-indexing.md),
  [execution budget](docs/adr/0004-execution-budget.md),
  [branch trust boundary](docs/adr/0005-branch-trust-boundary.md)

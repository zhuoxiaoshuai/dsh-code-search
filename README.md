# DSH Code Search

This directory is the single maintained source for the DSH code search plugin,
located at `G:/ai/DSH/dsh-code-search`.
The search service is the sibling `node-agent/`; Zoekt stays on the server loopback.
`G:/project/code-search/dsh-code-search` is only a compatibility junction to
this directory; do not maintain a second copy there. The older implementation
is retained only as an archived backup under `G:/project/code-search/deploy/backups/`.

This is a host-only DSH 0.2.x plugin. It registers host tools; it has no browser
entry, client manifest, or connection layer. Long searches, including branch
indexing, honor the host tool execution's cancellation signal and return a
structured `status: "aborted"` result. Each `code` call also runs under one
execution budget (65 seconds of node work inside the host's 75-second tool
budget), so two sequential `/repos` requests cannot overrun the host and be
reported as `aborted`; an exhausted budget is `status: "error"` with a retry
hint instead.

## Quick start

Run `npm run verify` here (typecheck, tests, build, perf guard, tarball check),
then pack with `npm pack --cache G:/project/code-search/toolchain/npm-cache`.
`npm run pack:prune` reports stale `dsh-code-search-*.tgz` files and only deletes
them with `--apply`; `--keep N` sets how many recent packs stay.
The resulting `dsh-code-search-<version>.tgz` stays in this maintained directory.
Install the resulting package into the target DSH profile and set `nodeUrl`
in that profile's patch. Do not edit installed `lib/` files.

## Tools

The plugin registers three tools: `code`, `code_alias`, and `code_server`.
`code` is the only entry for locating and reading code. It accepts `text`
(distilled repository/branch words, not a whole sentence), `repo`, `branch`,
`query`, `taskId`, or a `ref` from an earlier result.
When the repository is unknown, call `dsh_hub_project_list` first if the
project id is unknown, then `dsh_hub_project_get_context` to list the project's
registered services, repositories and branches, and pass the chosen repository
name/alias (or its `git_url`) and branch here; do not guess a repository. Fuzzy repository and
branch matching, the full-list fallback, repository and branch paging, and the follow-up
search after confirmation all happen inside the plugin; the agent only answers
`resolutionId` with `optionValue` or `branch`. Inferred repositories always go through a
confirmation card, and so does every branch the user has not seen: a branch is accepted
directly only when it is one of the candidates on the current card (by `optionValue`, or by
the same name in `branch`). A branch outside that card, or a `branch` sent together with the
repository pick, gets the branch card again before any ticket is issued. The one exception is
a card with no candidates at all — an older node without `/branches`, or a repository with no
branches — where the typed branch is passed to the node for validation. An empty node is the only `not_found`; an unreachable node returns
`status: "unavailable"` with the node address. When the search node itself is down,
fall back to the project knowledge base code gateway (`dsh_hub_code_search` /
`dsh_hub_code_open`) and label that source instead of retrying or guessing.
`code_alias` stores spoken names in the local DSH home `code-search/aliases.json`;
one name maps to one repository, or one repository and branch. Rows the plugin
cannot validate are skipped and counted: listing returns them as `skipped`, a
lookup of a good name still works, and every write refuses to overwrite a file
that still contains unreadable rows, so a typo cannot silently delete them.
Branch names are normalized once (`branch-name.ts`): `origin/master`,
`heads/master` and `refs/heads/master` all become `refs/heads/master`.
`code_server` shows or changes the node address.

Local git is only a naming shortcut: the checkout probe is skipped entirely when
an alias already names the target. The probe reads `HEAD`, `[remote "origin"]`
and `refs/heads` (plus `packed-refs`, and `commondir` for worktrees) straight
from `.git` in a few milliseconds, and falls back to three `git` processes only
when that layout is not understood; its result is reused per working directory
for five minutes. A stale entry can only make the shortcut miss; the remote flow
still decides.

## Evidence rules

Search results are compact: each hit carries a short `ref`, path, line, fixed
`commit` (a full 40- or 64-character git hash), and a clipped preview. Hits
without a full commit, a non-blank path, or a safe positive line are skipped and
counted in `skipped`; a batch with no usable hit is `unknown`, never fixed
evidence.

## Pagination and refs

A search returns at most 20 hits. When the node window holds more, the reply
carries `more: {cursor, remaining}` and the next page is read with
`code({cursor})` — no extra node request, and the same cursor can be read twice
concurrently without advancing anything. Cursors are immutable snapshots with a
10-minute TTL and are capped at 50 live entries; an expired cursor is
`status: "expired"` and needs a fresh search.

`code({ref})` opens a window at the recorded commit, so the agent never passes
`commit` or `path` itself. The window defaults to 20 lines above and 79 below
(100 lines, the node limit is 300); `before`/`after` adjust it and a total above
300 is rejected as `invalid` with `expected`/`received`. `code({refs: [...]})`
opens up to three hits in one call and reports per-entry status, so one expired
ref does not hide the rest. Every open checks that the content is non-empty and
that the node honored the requested commit; when the node echoes
`startLine`/`endLine`, that echoed window must fall inside the request, and
anything outside is reported as `unknown` instead of being relabeled. A node that
echoes no window at all is accepted at the requested window, for compatibility
with older nodes. Every open is budgeted for the context: each line is clipped to
400 characters, one open to 12,000 characters, and a three-ref batch shares a
24,000-character total; `contentChars` and `contentTruncated` show what was cut.
When a branch is not indexed yet, the
plugin returns `status: "indexing"` with `syncStarted` and `retryAfterMs`
immediately and builds the index in the background (`/sync`, bounded 90 seconds
per branch, one job per branch). If that background job fails, the failure is
remembered for 60 seconds: the next search returns `status: "error"` with the
node reason and request id instead of silently starting another `/sync`.
`asyncIndexing: false` restores the blocking sync-and-retry behavior, where the
three awaited steps are bounded to 20, 25 and 15 seconds (60 < 65).

Every code result carries the same `taskId`; pass it back on follow-up calls so
the whole investigation stays under one task. An invalid `taskId` is rejected
with `status: "invalid"` before any node call. Confirmed targets are keyed per
`taskId`, and a call without a `taskId` reuses the session's most recent target,
which only an explicit source (an explicit `taskId`, a `ref`, a confirmation
card, or an explicit `repo`/`text`) can move; tool-internal ids never rewrite it.
When a different `taskId` is passed, opening a `ref` from another task adds
`sourceTaskId`, so reused evidence is never mistaken for this task's own result.

## Status words

Status vocabulary is fixed and shared by the tools and the result cards:
`ready`, `ok`, `indexing`, `need_repo`, `need_branch`, `unknown`, `invalid`,
`expired`, `not_found`, `denied`, `unavailable`, `error`, `aborted`.
`unavailable` is reserved for transport failures and an unreachable node
(DNS, refused, reset, timeout, TLS, malformed response, Zoekt down); a node that
answers but fails (`SERVICE_FAULT`, `HTTP_ERROR`) is `status: "error"` with a
`requestId` and no gateway detour, so one server-side 500 does not reroute the
whole search path. An exhausted execution budget is also `status: "error"`, with
the retry hint in `next` and no gateway fallback.

## Configuration and local state

`code_server` reports the address plus `source` (`saved` / `config` / `none`),
the TLS mode (`verify` / `insecure`) and, with `stats: true`, process counters
(calls, status distribution, failure reasons, catalog cache hit/miss). `reset:
true` clears the saved address after approval and falls back to the configured
one. Changing or clearing the address always requires host approval; without an
approval provider the call fails closed. TLS verification stays off by default
to match existing self-signed nodes, and startup logs one `insecure-transport`
warning so the choice is visible rather than implicit; set `tlsVerify: true` to
verify certificates. Local state (`node.json`, `aliases.json`) is written
atomically (temp file + fsync + rename), so a crash cannot leave half a JSON
document behind.

## Node contract

The node exposes `POST /repos` (`keyword` optional, returns `repoId`, `gitUrl`,
and `name`, never branches) and `POST /branches` (`repoId`, `gitUrl`, optional
`keyword`, `page`, and `pageSize`, returns remote heads with `lastUpdated`).
The plugin ranks locally. An older node that rejects `keyword` or `/branches`
gets the full repository list or manual branch input instead.
`POST /sync` indexes one branch and keeps already-indexed branches refreshed
(the node re-checks them every five minutes). `/search` returns a single-line
`preview` per match; `/open` returns at most 300 lines at the recorded commit.
Git username and token stay in the server environment.

## Verification

`npm run verify` is the single release gate: typecheck, full test suite,
esbuild bundle, `perf/guard.mjs` (median of five runs, budget = 3× the recorded
baseline) and the tarball check. The guard covers local ranking, the local-git
cache hit path and a three-call in-memory flow, so a reintroduced synchronous
cost on the hot path fails the build.

## Version baseline

`engines.node` (`>=18.17`) only filters obviously impossible installs;
`scripts/node-target.mjs` derives the esbuild target from it, so the declared
range and the emitted syntax cannot drift apart. The floor is 18.17 rather than
18.0 because every node request relies on `AbortSignal.any`, which 18.0–18.16
do not ship. The measured baseline is Node 22.23.2, where typecheck, the full
suite, the build, the perf guard and the tarball check all pass. A lower runtime
is not blocked: it logs one `low-node-runtime` warning at startup and reports its
own errors unwrapped, so a missing API shows up as the original stack rather than
a plugin-level message.

## Decisions

Architecture decisions are recorded under `docs/adr/`:
TLS defaults (`0001`), plugin-side page tokens (`0002`), async indexing
(`0003`), the execution budget (`0004`) and the branch trust boundary (`0005`).
Each entry carries context, alternatives and a rollback path.

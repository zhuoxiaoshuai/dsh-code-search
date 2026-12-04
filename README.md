# DSH Code Search

This directory is the single maintained source for the DSH code search plugin,
located at `G:/ai/DSH/dsh-code-search`.
The search service is the sibling `node-agent/`; Zoekt stays on the server loopback.
`G:/project/code-search/dsh-code-search` is only a compatibility junction to
this directory; do not maintain a second copy there. The older implementation
is retained only as an archived backup under `G:/project/code-search/deploy/backups/`.

This is a host-only DSH 0.2.x plugin (Node.js >=24). It registers host tools;
it has no browser entry, client manifest, or connection layer. Long searches,
including branch indexing, honor the host tool execution's cancellation signal
and return a structured `status: "aborted"` result.

Local git is only a naming shortcut: the checkout probe is skipped entirely when
an alias already names the target, and its result is reused per working
directory for 30 seconds instead of spawning three git processes on every call.
A stale entry can only make the shortcut miss; the remote flow still decides.

Run `npm run check` here, then `npm run pack:check` to validate the npm tarball,
or pack with `npm pack --cache G:/project/code-search/toolchain/npm-cache`.
The resulting `dsh-code-search-<version>.tgz` stays in this maintained directory.
Install the resulting package into the target DSH profile and set `nodeUrl`
in that profile's patch. Do not edit installed `lib/` files.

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
`resolutionId` with `optionValue` or `branch`. Inferred repositories and branches,
including a branch stored in an alias, always go through a confirmation card; nothing
is searched until the user confirms both. An empty node is the only `not_found`; an unreachable node returns
`status: "unavailable"` with the node address. When the search node itself is down,
fall back to the project knowledge base code gateway (`dsh_hub_code_search` /
`dsh_hub_code_open`) and label that source instead of retrying or guessing.
`code_alias` stores spoken names in the local DSH home `code-search/aliases.json`;
one name maps to one repository, or one repository and branch. `code_server` shows
or changes the node address.

Search results are compact: each hit carries a short `ref`, path, line, fixed
`commit` (a full 40- or 64-character git hash), and a clipped preview. Hits
without a full commit, a non-blank path, or a safe positive line are skipped and
counted in `skipped`; a batch with no usable hit is `unknown`, never fixed
evidence. `code({ref})` opens a 100-line window at the recorded commit, so the
agent never passes `commit` or `path` itself; a node window outside the request
is reported as `unknown` instead of being relabeled. When a branch is not
indexed yet, the plugin calls `/sync` once and retries the search.
Every code result carries the same `taskId`; pass it back on follow-up calls so
the whole investigation stays under one task. An invalid `taskId` is rejected
with `status: "invalid"` before any node call. When a different `taskId` is
passed, opening a `ref` from another task adds `sourceTaskId`, so reused evidence
is never mistaken for this task's own result.

The node exposes `POST /repos` (`keyword` optional, returns `repoId`, `gitUrl`,
and `name`, never branches) and `POST /branches` (`repoId`, `gitUrl`, optional
`keyword`, `page`, and `pageSize`, returns remote heads with `lastUpdated`).
The plugin ranks locally. An older node that rejects `keyword` or `/branches`
gets the full repository list or manual branch input instead.
`POST /sync` indexes one branch and keeps already-indexed branches refreshed
(the node re-checks them every five minutes). `/search` returns a single-line
`preview` per match; `/open` returns at most 300 lines at the recorded commit.
Git username and token stay in the server environment.

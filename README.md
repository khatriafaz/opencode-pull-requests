# opencode-pull-requests

A pull request panel for OpenCode Desktop, modelled on T3 Code's pull request panel and its
"several pull requests linked to one thread" model (pinned at T3 Code commit `ea9bf204`). GitHub only.

## What it adds

- **Linked items** (side panel tab): every pull request linked to the session, with state, checks, review state,
  why it was linked, and Watch / Unlink. A session can link any number of pull requests, from any repository.
- **Pull request tab** (one per pull request): header with primary action (Merge, Ready for review, Resolve
  conflicts, auto-merge), a "…" menu, check out here or in a worktree, and three tabs:
  - **Summary**: reviewers, labels, description (editable), checks, comments.
  - **Timeline**: opened, commits, comments, reviews, merged or closed.
  - **Code**: files changed, per-commit scope, unified or split diff, viewed files (synced to GitHub), inline
    review comments.
  - A floating composer to comment or submit a review (approve, request changes, comment).
- **Pull requests** (side panel tab): the repository's pull requests with filters, sort, saved views.
- **Composer pill and header chip**: the session's pull request state at a glance.
- **Links**: a pull request URL clicked in the chat opens in the panel.
- **Agent tools** in the `pull_requests` namespace: `link`, `link_many`, `unlink`, `unlink_many`, `list_linked`,
  `watch`, `unwatch`, `read`, `list`, `create`, `update`, `respond`, `review`.
- **Watches**: a watched pull request wakes the session's agent when checks finish, someone comments, the branch
  conflicts, or it is merged or closed.

## How pull requests get linked

| Source | When |
| --- | --- |
| Linked by you | "Link pull request" (URL, `123`, `#123`, or a `gh pr checkout 123` command), or "Link to this session" on a pull request |
| Created from this session | The agent ran `gh pr create` in the shell, the `pull_requests.create` tool opened it, or it is the open pull request of the session's branch |
| Linked by the agent | The agent called `pull_requests.link` or `pull_requests.watch` |

Links are stored in the plugin's server storage, keyed by session, and mirrored into the session's metadata
(`metadata.pullRequests`). Unlinking the session branch's own pull request leaves a tombstone so it does not come back.

## Requirements

- OpenCode Desktop 2.5.x (the GUI plugin API is experimental and may change between releases).
- GitHub access: `GH_TOKEN` or `GITHUB_TOKEN` in the server's environment, or a signed-in GitHub CLI (`gh auth login`).
  Tokens are only sent to `github.com` (and to the host named by `GH_HOST`, when set).

## Install

The plugin is loaded from a folder, so clone it and build the GUI bundle once:

```sh
git clone https://github.com/khatriafaz/opencode-pull-requests.git
cd opencode-pull-requests
bun install
bun run bundle
```

Then add the folder to the `plugins` array of your OpenCode config (`~/.config/opencode/opencode.json`):

```json
{
  "plugins": ["/absolute/path/to/opencode-pull-requests"]
}
```

Reload the OpenCode window. Settings › Extensions › Plugins should list `pull-requests`. The panel is under the side
panel's **+** menu ("Linked items", "Pull requests"), in the command palette ("Pull requests" group), and behind the
composer pill.

To update, `git pull`, then `bun install && bun run bundle` and reload the window. To remove it, delete the entry from
`plugins`; stored links are inert without the plugin.

## Status

Early release. The GUI plugin API it builds on is experimental, the plugin has been used on macOS only, and several
GitHub write paths (merge, review, labels) are covered by unit tests with a fake transport but have seen little real
use. Try it on a pull request you do not mind experimenting with, and please report what breaks.

## Develop

```sh
bun install
bun run check       # typecheck, unit tests and bundle, in that order
bun run dev         # rebuilds the GUI bundle on change; the app reloads it
```

The steps `check` runs are also available one at a time:

```sh
bun run typecheck   # tsc --noEmit
bun test            # unit tests
bun run bundle      # builds dist/gui-experimental.cjs (required after GUI changes)
```

Layout: `src/index.ts` (server part), `src/server/**` (GitHub client, link store, sync, watches, tools),
`src/rpc.ts` and `src/types.ts` (contract shared by both parts), `src/gui.tsx` and `src/gui/**` (Desktop part).

## Differences from T3 Code

- No badge on session-list rows (OpenCode has no plugin slot there); the composer pill and header chip replace it.
- The pull request list is a side panel tab, not a full page; no popout windows.
- Desktop only; GitHub only.
- No review guide and no stacks.
- Destructive menu actions use a confirmation dialog; primary buttons use the two-click confirm.

## Licence

MIT. Portions adapted from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.); see `NOTICE.md`.

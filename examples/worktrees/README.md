# Set up only the checkouts you need

When several projects share a workspace, opening it can trigger an install in every checkout. This example lets you select the projects that need dependencies. Two setups can run in different worktrees without writing to the same install directory.

## Install

Use Git, Python 3.9 or newer, and Node.js on macOS or Linux. Each project needs a pnpm lockfile and an exact `packageManager` version in `package.json`. If you have no `pnpm` on your path, install Corepack first.

1. Copy [t3-work](t3-work) to `worktrees/t3-work` in your own Ender Chest config checkout.
2. Add the file entry and setup step from [ender-chest.toml](ender-chest.toml) to your [config](../../docs/config.md). Keep your existing file entries.
3. Put `~/.local/bin` on your path and run `ec sync`. The file entry leaves an existing `t3-work` alone. The setup step skips machines that already have pnpm. Elsewhere it enables Corepack's pnpm shim, which downloads the pinned version on first use.

The helper runs `pnpm install --frozen-lockfile` directly. Only run it in projects whose install scripts you trust.

## Choose a project

Run `t3-work setup` at the root of a single checkout. To group sibling checkouts, put their folder names in a file named `.t3-repos` in a separate folder beside them. For example, with `work/home`, `work/web` and `work/api`, run these commands from `work/home`.

```sh
printf 'web\napi\n' > .t3-repos
t3-work setup       # list the choices without installing anything
t3-work setup web   # install in ../web
t3-work setup all   # install in ../web and ../api in order
```

Two batch installs wait for each other. A single install waits only when another setup holds the same checkout's lock. The lock lives in the worktree's Git directory and releases when the process exits.

## Remove a worktree

From another checkout of the same repository, run `t3-work drop ../finished-branch`. Use your workspace manager for worktrees it owns.

**Git deletes ignored files too.** Save anything you need first. The helper stops if the worktree is locked or contains uncommitted changes or untracked files. It moves ignored `node_modules` directories into a temporary sibling folder, then runs `git worktree remove` without force. If Git refuses, the helper puts the directories back. On success you can reuse the branch immediately. The files in the temporary folder are deleted in the background.

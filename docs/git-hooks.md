# Formatting and git hooks

oxfmt formats TypeScript, JSON, CSS and Markdown, with its settings in `.oxfmtrc.json`. `pnpm format` formats everything, and CI fails on any file `pnpm format:check` would change. Rust goes through `cargo fmt`.

## Hooks

lefthook runs the hooks in `lefthook.yml`:

- pre-commit runs on staged files only, in parallel: oxlint, oxfmt (formats and re-stages), and rustfmt (formats and re-stages) when `.rs` files are staged. rustfmt also formats the child modules of a staged `lib.rs` or `mod.rs`. Without rustfmt installed, the Rust job prints a message and passes.
- commit-msg rejects a subject that is not a Conventional Commit. Git's own `Merge`, `Revert "` and `fixup!` subjects pass.

Typecheck, clippy and the tests take too long for every commit, so no hook runs them. CI does.

Skip the hooks for one commit with `git commit --no-verify`, or for a whole shell with `LEFTHOOK=0`.

## Installing

`pnpm install` installs the hooks through lefthook's postinstall, which `allowBuilds` in `pnpm-workspace.yaml` lets run and which does nothing when `CI` is set.

Worktrees share one hooks directory, so installing in any of them covers all, and each commit uses the `lefthook.yml` and `node_modules` of the worktree it is made in. A worktree without `node_modules`, or on a branch from before lefthook, commits with no checks.

## Reformats and git blame

GitHub skips the commits in `.git-blame-ignore-revs` when showing blame. For local `git blame` to skip them too, run `git config blame.ignoreRevsFile .git-blame-ignore-revs` once. Add the squash commit of any future bulk reformat there.

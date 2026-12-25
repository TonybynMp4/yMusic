# Working on yMusic

How the built parts work, and why, is in `docs/`, one file per area. What is planned is in `PLAN.md`. Read both before starting a new area, and when an area gets built, move its design from `PLAN.md` into `docs/`. `PROGRESS.md` tracks what is built and what is left: tick items off in the commit that finishes them. `CONTEXT.md` defines the terms to use for YouTube's side of playback.

## Writing

- Never use em dashes or emojis, anywhere: code comments, UI copy, commits, docs, plans and replies.
- Use the `unslop` skill whenever writing prose for a person to read.

## Commits and pull requests

- Commit subjects and PR titles follow Conventional Commits (`feat: ...`, `fix: ...`). PRs are squashed, so the title becomes the release note: write it for someone reading what changed.
- Prefer several small commits with no description over one with a long message. Explanations go in `docs/`.
- Use the `pull-request` skill before opening, updating, reviewing or finishing a PR. A PR that changes the UI stays a draft until it has before and after screenshots, or says why they can't be taken.
- The pre-commit hook lints and formats staged files, but only in a worktree where `pnpm install` has run. It does not run typecheck, clippy or the tests. See `docs/git-hooks.md`.

## Code

Each of these has caused a bug here. Clippy bans the calls behind some of them (`apps/desktop/src-tauri/clippy.toml`), and the rest need a reader.

- Never drop an error in code that goes on to delete or overwrite something. "Could not read it" is not "it is not there".
- Decide what an error is from its type or a field, never from its message.
- Parse a URL before checking its host or path. Never check it as a string.
- Before writing a parser or a helper, look for one in the repo, then for a crate or package.
- Code that deletes user data has tests for the failures listed in `docs/testing.md`.

## UI

- Follow YouTube Music, not Spotify, for layout and behaviour.
- Components are shadcn on Base UI, not Radix.
- Icons come from Tabler (`@tabler/icons-react`). If it has no suitable one, ask the user to choose an alternative.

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

## Test-driving the app

To see a change, or take before and after screenshots, run the app from a recording. It needs no account and makes no YouTube requests, though artwork still loads from Google's image hosts. `pnpm --filter @ymusic/desktop dev:replay` serves it to a browser; `app:replay` runs the real app with its Rust core, which `drive` controls over WebDriver. See `docs/replay.md`, including what to do when a screen needs data the recording lacks. For before and after screenshots, follow the `app-screenshots` skill.

## UI

- Follow YouTube Music, not Spotify, for layout and behaviour.
- Components are shadcn on Base UI, not Radix.
- Icons come from Tabler (`@tabler/icons-react`). If it has no suitable one, ask the user to choose an alternative.

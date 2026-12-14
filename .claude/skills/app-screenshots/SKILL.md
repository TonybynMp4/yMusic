---
name: app-screenshots
description: Take before and after screenshots of the app for a PR, or look at a UI change in the running app. Use when a change touches anything visible, when asked for screenshots, or when filling the PR template's Before and After table.
---

# App screenshots

The app runs from a recorded cassette with no account and no network (`docs/replay.md`). Both shots come from the same cassette, so the data matches and any difference between them comes from the change.

## 1. Pick a cassette

```sh
ls ~/.local/share/ymusic-dev/cassettes
```

- `default` is a signed-in recording made by the user with `record`. Agents can't make one, because it needs a real Google sign-in. If a signed-in screen needs it and it's missing or lacks the data, ask the user to run `pnpm --filter @ymusic/desktop record` and open that screen.
- `signed-out` comes from `pnpm --filter @ymusic/desktop record:browser`, which an agent can run alone. Open the screens the change touches in the preview browser, then stop the server.

Pick the cassette with `YMUSIC_REPLAY=<name>`. Leave it unset for `default`.

## 2. Pick where to run it

Use the browser unless the change needs the Rust core.

- `dev:replay` in the T3 preview browser covers every React screen. Open `http://localhost:1420` in the incognito profile: the default profile's `localhost` cookies are too big for Vite and it answers HTTP 431.
- `app:replay` plus `drive` covers the title bar, window controls, the tray, local files, and anything the core computes. Build once with `app:replay` and close the window, keep `dev:replay` serving, then `drive start`, `click`, `type`, `shot`, `stop` (usage at the top of `apps/desktop/scripts/drive.mjs`).

The app has no URL routes. Get to a screen by clicking, and don't use the browser's back button, which leaves the app.

## 3. Take the before shots on main

Vite holds port 1420 with `strictPort`, and `drive` uses fixed ports too, so only one checkout can serve or drive at a time. Stop the branch's dev server, and `drive stop`, first.

```sh
git worktree add ../ymusic-before origin/main
cd ../ymusic-before && pnpm install
YMUSIC_REPLAY=<name> pnpm --filter @ymusic/desktop dev:replay
```

Then stop it, start `dev:replay` in the branch's worktree, and take the after shots the same way. Remove the extra worktree when done (`git worktree remove ../ymusic-before`).

## 4. Match the state

Before each shot:

- Same cassette, same viewport size (`preview_resize`, or the same window for `drive`), same screen, same scroll position, same hover or open menu.
- `window.__replayMisses` is empty. A miss means the cassette lacks a request and the screen is showing an error. Record again instead of shooting it.
- Only the tooltip you mean is in the DOM. Tooltips linger in the preview browser, so check `document.querySelectorAll('[role=tooltip]')`.
- If the cassette was recorded signed in, it holds the user's name, avatar, library and history, and the repository is public. Blur names, avatars and private playlists with a temporary `filter: blur(6px)` on those elements, and don't commit the CSS.

The app has a dark theme only, so there is no light row to take.

## 5. Crop, name and check

- Crop to the component plus a few pixels of margin, unless the layout of the whole window is the point. `drive shot <file> <css>` already crops to the element. Crop preview screenshots with PIL. Don't shrink the page with CSS zoom to fit more in; take two shots.
- Capture each state the change is about: hover, selected, disabled, open menu, the pointer inside an interactive tooltip.
- Name files `before-<surface>.png` and `after-<surface>.png`. GitHub uses the file name as alt text.
- Save them outside the repo (your scratchpad), never in a commit.
- Open every crop and look at it before handing it over.

## 6. Put them in the PR

The `pull-request` skill says where they go: the main pair in the description, the rest in the `ui-walkthrough` artifact and a collapsed block. Upload with `gh pr edit <n> --body-file <file> --attach ./before-<surface>.png --attach ./after-<surface>.png`, where the body references each image by its relative path (`![before-sidebar](./before-sidebar.png)`) and `gh` swaps in the uploaded URL. If your `gh` has no `--attach` (`gh pr edit --help`), keep the PR a draft and give the user the file paths, saying which row each goes in. Mention any difference that comes from the cassette rather than the change, such as a thumbnail YouTube has replaced since the recording.

Retaking a shot means replacing its image, not adding a second one.

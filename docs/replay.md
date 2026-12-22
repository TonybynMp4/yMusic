# Replay

The app can run from a recording, with no account and no YouTube requests: in a plain browser with no Rust core, or as the real app with its core. This is how an agent test-drives a change and takes before and after screenshots without ever holding a session cookie.

## Recording

```sh
pnpm --filter @ymusic/desktop record            # the real app, signed in as whoever is signed in
pnpm --filter @ymusic/desktop record:browser    # a plain browser, signed out
```

`record` runs `tauri dev` with the dev server in record mode, into the cassette called `default`. Open the screens a change might touch (home, the library, a playlist, an album, an artist, search, settings), then quit. The terminal prints one line per call. Recording again replaces the cassette once the first call arrives, so record a fresh one whenever YouTube changes its answers or a screen needs data the cassette lacks.

`record:browser` needs no app and no account, so an agent can run it alone. The dev server sends YouTube's requests from Node instead of `http_fetch`, and only those are recorded. The cassette is called `signed-out`.

Set `YMUSIC_RECORD` to another name to keep several cassettes, and `YMUSIC_REPLAY` to replay one. A name is a folder under `$XDG_DATA_HOME/ymusic-dev/cassettes` (`~/.local/share/ymusic-dev/cassettes`), outside the repo, so every worktree on the machine sees the same cassettes. A name is letters, digits, `_` and `-`.

## Replaying

```sh
pnpm --filter @ymusic/desktop dev:replay                     # the default cassette
YMUSIC_REPLAY=signed-out pnpm --filter @ymusic/desktop dev:replay
```

Then open the address it prints in a browser. The port comes from the worktree's path (`src/replay/port.ts`), so replays in two worktrees don't collide. In the T3 preview browser, use the incognito profile: the default profile's cookies for `localhost` are larger than Vite accepts (HTTP 431). The app has no URL routes, so moving around means clicking. Going back in the browser leaves the app.

For a before and after pair, replay the same cassette on `main` and on the branch. The data is the same in both, so any difference between the shots comes from the change.

A YouTube request that was never recorded fails the way an offline request does. The dev server's terminal prints it once (`[replay] not recorded: POST www.youtube.com/youtubei/v1/search {"query":"justice",...}`), and the page keeps every miss in `window.__replayMisses`. A screen that shows an error after a miss needs a new recording, not a fix.

## Replaying in the app

```sh
pnpm --filter @ymusic/desktop app:replay
```

This runs the real app, core included, with YouTube's answers from the cassette. Settings, the local library, mpv, the window and the tray are the real ones, so a change to the core or to native chrome can be seen here. A local file plays.

The build gets its own identifier (`dev.tony.ymusic.replay`, from `src-tauri/tauri.replay.conf.json`), so it keeps its settings, queue, library and log apart from the installed app's, and runs beside it. On Linux its media controls are `org.mpris.MediaPlayer2.ymusic.replay`. Some commands still never reach the core, because they would touch something every copy of the app shares: the account commands read and write the session's key in the OS keyring, and signing out in a replay would sign the real app out; the login entry is the desktop's; the update commands would reach GitHub and install a package over the real app. Those come from the cassette, or get the browser's empty answer. A replay page loaded by a build under any other identifier refuses every call.

The first launch on a cold Vite cache can stall: Vite finds dependencies while loading, reloads the page, and drops the answers in flight. Reload once and it settles.

### Driving it

`scripts/drive.mjs` drives the app over WebDriver, through `tauri-driver` (`cargo install tauri-driver`) and WebKitGTK's `WebKitWebDriver`. It also needs `xvfb-run` and `dbus-run-session`. Build once with `app:replay` and close the window, then keep `dev:replay` serving the page:

```sh
pnpm --filter @ymusic/desktop drive start                    # launches the replay build
pnpm --filter @ymusic/desktop drive type 'input[type=search]' 'daft punk\n'
pnpm --filter @ymusic/desktop drive click 'Discovery'          # exact text, or a CSS selector
pnpm --filter @ymusic/desktop drive eval 'return window.__replayMisses'
pnpm --filter @ymusic/desktop drive shot after-album.png main  # the window, or one element
pnpm --filter @ymusic/desktop drive stop
```

A command that fails exits with 1. `start` refuses to run when the last build wasn't from `app:replay`, or when `dev:replay` isn't serving it.

A driven replay runs under `Xvfb` and `dbus-run-session`, so it opens no window on your screen and has no media controls on your desktop. Each `start` gives it an empty profile in `src-tauri/target/drive-profile`, so a before and an after shot begin from the same settings and queue. `tauri-driver` gets free ports, and the session and its log are in `src-tauri/target` too, so several worktrees can drive at once.

`drive` also works on a `pnpm record` build while `record` serves the page on port 1420. That build runs on your screen with your own profile, because it needs the session it is recording.

An element screenshot is already cropped to it. The window screenshot includes the title bar.

## How it works

Every call the app makes into Rust goes through `invoke` from `@tauri-apps/api/core`, and every request to YouTube is one of those calls (`http_fetch`, see [The data engine](engine.md)). So one point covers both. Inside the app Tauri defines `window.__TAURI_INTERNALS__.invoke` as read-only, so the hook goes in the module instead: while recording or replaying, the dev server resolves every import of `@tauri-apps/api/core` to `src/replay/core.ts`, which re-exports it with a hook in `invoke`.

- `src/replay/vite.ts` is a Vite plugin, active only under `vite dev` in the `replay`, `record` or `record-browser` mode, which the scripts above pass with `--mode`. `app:replay` and `record` point Tauri's `beforeDevCommand` at those scripts through `src-tauri/tauri.replay.conf.json` and `tauri.record.conf.json`. It puts `record.ts` or `replay.ts` in `index.html` ahead of `main.tsx`, and serves `/__replay/*`: storing entries, sending signed-out requests, serving the cassette and logging misses.
- `src/replay/internals.ts` gives a plain browser Tauri's mock IPC before anything reads it. `@ymusic/ipc` decides `isTauri` once, when first evaluated, so this has to be the first import of both entries. With the mock in place the app takes its in-app paths: the account menu, the settings page and artwork through the `img` scheme, which the mock turns back into the plain Google URL.
- `src/replay/record.ts` hooks `invoke` and posts each call and its answer to the dev server.
- `src/replay/replay.ts` hooks `invoke` and answers from the cassette: every call in a browser, and in the app only `http_fetch` and the commands that would reach shared state.

### The cassette

One JSON file per call, numbered in the order the calls finished, so YouTube's answers and the core's sit on one timeline. A JSON body is stored parsed (`http.json`), so a re-recording reads as a diff.

Nothing that can sign in is written. Request headers are dropped, including the ones `player_load` hands to mpv, a session command's arguments are scrubbed like its answer (`account_refresh` takes the stale cookie), `Set-Cookie` is dropped from responses, and a command that returns the session (`account_cookie`, `account_import` and the rest) keeps the cookie names with every value replaced by `replay`. The names are enough for the engine to treat the session as signed in, and the recorded answers say `logged_in`, so nothing signs out. The answers themselves are not scrubbed: a cassette recorded signed in holds that account's name, avatar, library and history. Keep it out of the repo, or record it from an account made for the purpose.

### Matching

A YouTube request matches on its method, host, path, query and body, less what changes between runs without changing the answer: the client `context` (versions, visitor data), playback nonces and tokens, click tracking, and the `key`, `t`, `cpn`, `prettyPrint` and `alt` parameters. A body that is not JSON matches on its length. Continuation tokens come from recorded answers, so paging matches as it was recorded.

A Rust command matches on its name and arguments. A `Channel` serializes with an id that differs each run, which is dropped.

When the same key was recorded more than once (a playlist loaded, edited, loaded again), replay moves to the next answer only once something recorded between the two has been replayed. A page opened after a replayed edit shows the edit; refetching it before the edit does not.

### What a browser answers on its own

A Rust command not in the cassette gets an empty answer of the right shape, as a fresh install would give (`browser.ts`): no local files, no audio devices, the default volume, an empty saved queue. Commands that only tell the core something get null. Settings live in the tab, starting from the recorded ones, so a toggle on the settings page holds until a reload.

## Limits

- No sound. mpv is in the core, and stream URLs expire within hours. The player's events (status, position) arrive on a `Channel`, which replay does not record yet, so a track that starts in a replay shows as loading.
- Writes don't change state unless the recording has the read that followed them, as above.
- Thumbnails load live from Google's image hosts, which need no session. A thumbnail YouTube has since replaced shows the new one.
- Title bar controls, Mica and other native chrome exist only in the app, so screenshots of them need `app:replay`.

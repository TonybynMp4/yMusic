# Testing

- Unit tests for the `packages/core` queue and the zod parsers against recorded InnerTube fixtures, with no Tauri. In the app, `useBrowse` against a fake engine and the real Query client (which pages the cache keeps, what a refresh shows, and how a long playlist loads, retries and resumes), and `useSongYear`. `useRatings` renders through plain `renderHook`, as it uses no Query client: when `ratingOf` gets a new identity, a late answer for an account switched away from, and a refused rating going back. Hooks that need React render in jsdom through `renderWithQuery` (`src/testing.tsx`), which wraps Testing Library's `renderHook` in the app's Query client: the account's playlists, recent searches and YouTube Music search are tested this way, each file opting in with `// @vitest-environment jsdom`, mocking `./engine.ts` and clearing the client before each test. `usePlayer` is tested the same way, together with the hooks it is made of: `MpvPlaybackEngine` is a fake whose events (`ended`, `advanced`, `error`) the test sends by hand, and timers are fake. It covers loading, gapless playback, the retry of a refused stream, skipping, shuffle play, resuming and autoplay. `useViewHistory` renders through plain `renderHook`: going back, the saved scroll offsets, and removing a deleted playlist. The account's playlists also have plain unit tests for the merge in `libraryPlaylists.ts`: where new playlists go, which deleted ones are hidden, and when a pending one stops being pending. `tsc` across the workspace.
- `cargo test` in `apps/desktop/src-tauri`. `tests/bindings.rs` fails when `packages/ipc/src/bindings.ts` no longer matches the Rust commands; `pnpm bindings` regenerates it.
- Rust tests whose result is a whole structured value compare it against a snapshot with [insta](https://insta.rs): the tags read from every library fixture, scan reports, the JSON the IPC commands send to the frontend, the settings file, saved and restored cookies, and update lookups. Tests that check one function against a list of inputs (which hosts `http_fetch` allows, which image URLs get a webp copy, how an mpv version string reads) snapshot the list as one `input -> output` line per case. The expected output is committed in a `snapshots` folder next to each test (`tests/snapshots`, `src/snapshots`, `src/account/snapshots` and so on), so a change to a tag, a field name or a default shows up as a diff of that file. Values that change between runs (track ids, absolute paths, the art cache, scan times) are redacted in the test. Snapshots are for large structured output; a single value is still an `assert_eq!`.
  - After a change that alters a snapshot, `cargo insta test` runs the tests and writes the new output next to the old as `.snap.new`, and `cargo insta review` shows each diff to accept or reject. A new snapshot test is written the same way. Read each diff before accepting it: accepting a wrong snapshot makes the bug the expected output. `cargo install cargo-insta` installs both commands.
  - Plain `cargo test` fails on a mismatch and, locally, also leaves the `.snap.new` to review. CI sets `INSTA_UPDATE=no`, so it only compares and fails on a missing or different snapshot without writing anything.
- Network tests are opt-in: `YMUSIC_NETWORK_TESTS=1 pnpm --filter @ymusic/youtube test`. They cover search, browse, radio, stream resolution, the requests mpv really makes, and the PO-token path (the frame's `frame.js` in jsdom, asserting 206 with a token and 403 without). When the player endpoint answers with its bot check, the stream tests skip instead of failing. YouTube asks that of many datacenter addresses, GitHub's runners among them, so the nightly run covers search, browse and radio, and stream resolution needs a run from a home connection.

## Code that deletes user data

A library scan removes songs whose files are gone, saving a session replaces the last one, and trimming a cache removes files. A failure these mistake for "nothing there" loses something the user can't get back, so code like this has a test for each of these that can happen to it:

- A folder or file that exists but can't be read (`chmod 000`). Root reads it anyway, and CI runs as root, so the test must pass there too, and only a local run proves it.
- A drive or folder that is missing for now, such as a USB disk that is unplugged.
- A file name that is not valid UTF-8, or has characters that mean something in a URL or a SQL pattern (`#`, `%`, `_`).
- A write that fails halfway: the old file is still there and still opens.
- An empty or damaged file where a saved one should be.

Each test checks that what was there before is still there, not only that an error came back.

## Banned calls

`apps/desktop/src-tauri/clippy.toml` lists the standard library and reqwest calls Clippy refuses, each with what to use instead. Where one is right, `#[expect(clippy::disallowed_methods, reason = "...")]` on the function says why, and Clippy reports it once the call is gone. Tests are exempt. When a bug comes from a call that is easy to get wrong, add it to the list in the fix.

## Dead code checks

- `pnpm knip` runs [knip](https://knip.dev) across the workspace and fails on unused files, exports and dependencies, and on imports a package doesn't declare. Its settings are in `knip.jsonc`. The Vite and Vitest plugins supply most entry points (`index.html`, test files), each package's `exports` adds the rest, and the config lists the workers and `scripts/*.mjs`. When a finding is a false positive, add it to an ignore list in `knip.jsonc` with a comment saying why. Exports in `components/ui` are ignored on purpose: shadcn components keep their full upstream API.
- `cargo machete` in `apps/desktop/src-tauri` fails on crates in `Cargo.toml` that no source file uses. It reads the source and doesn't build, so it takes seconds. A crate it can't see used (only through a macro, `build.rs` or a `cfg`) goes in `[package.metadata.cargo-machete] ignored` with a comment. Install it with `cargo binstall cargo-machete` or `cargo install cargo-machete`.

CI runs both next to the lint steps.

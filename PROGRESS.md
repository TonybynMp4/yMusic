# Progress

Where yMusic stands. How the built parts work is in [docs/](docs/README.md), and what is planned is in [PLAN.md](PLAN.md). Tick items off here in the same commit that finishes them.

Everything ticked has been run on Linux. Nothing has been run on Windows yet.

## MVP

The MVP is done when you can sign in, search, play and manage a queue, on both platforms, from a tagged GitHub release.

### Shell

- [x] pnpm and Turborepo workspace, Tauri 2, React, Vite, Tailwind v4
- [x] shadcn on Base UI, YouTube Music's dark palette, Tabler icons
- [x] Custom titlebar
- [ ] Mica on Windows (code is in `platform/window.rs`, never run)
- [x] Single instance: a second launch focuses the running window
- [ ] The window keeps its size, position and maximized state across restarts (written, not run yet)
- [x] Explicit libmpv version floor with a clear startup error
- [x] TypeScript types for the Tauri commands generated from Rust (tauri-specta)
- [x] YouTube Music's snackbar on Base UI's Toast, one at a time, for the whole app

### Playback

- [x] libmpv in Rust: load, play, pause, seek, volume, state and position over a `Channel`
- [x] Perceptual volume (mpv's cubic taper, applied once)
- [x] Mute button next to the volume slider, restoring the previous level
- [x] Gapless audio in mpv
- [x] Stale stream leases re-resolved before playing
- [x] Resolve the next YouTube track while the current one plays, so there is no gap while its stream resolves
- [x] Media keys and the desktop media widget over MPRIS
- [x] A song that fails shows a snackbar with plain copy and Retry, or Skip when it can never play; the raw error goes to the log
- [ ] SMTC on Windows (shares the `souvlaki` code path, never run)

### YouTube

- [x] Data engine in a Web Worker over Comlink, with fetch sent through Rust
- [x] Search, with YouTube Music and local files in one box
- [x] Search shows videos, albums, playlists and artists, with YouTube Music's chips
- [x] A search chip loads more results as you scroll
- [x] Stream resolution on `VISIONOS`
- [x] PO-token fallback on `TV_SIMPLY`, with BotGuard in an isolated frame
- [x] Sign-in through Google's page, session sealed with a keyring-held key
- [x] Import the session from Firefox-family browsers, and on Linux from Chromium browsers
- [x] Import tested against a signed-in Chromium profile (Helium)
- [ ] Import tested on Windows
- [x] Account menu with the profile picture
- [x] An expired session signs the app out and asks to sign in again
- [x] An imported session read again from its browser when it goes stale
- [x] A sign-in window session kept alive by rotating `__Secure-1PSIDTS`
- [x] The sign-in window remembers the device across sign-ins
- [x] Album, artist and playlist pages
- [x] Library playlists in the sidebar, Liked Music first
- [x] Long playlists load progressively, with virtualized lists
- [x] Artwork through the `img` scheme with retries and a disk cache
- [x] Artwork fetched as WebP where smaller, disk cache capped at 100 MB
- [x] Plays reported to the account: history when a song starts, watch time as it plays
- [x] Play reporting checked against a signed-in account's history
- [x] Resume: the account's last queue waits in the player bar at launch, and what plays here becomes the account's queue
- [ ] Resume checked both ways against another device

### Queue

- [x] Queue reducer: shuffle, repeat one and all, jump, remove, clear
- [x] Full-page player with the queue as a tab
- [x] Playing a playlist queues all of it, including pages still loading
- [x] Shuffle mixes rows that arrive later into the tracks still to come
- [x] Shuffle setting: the app's own, or YouTube Music's server shuffle with repeats dropped
- [x] Fewer repeats: shuffle puts songs played recently on this device later
- [x] A search result starts that song's radio
- [x] Autoplay: YouTube Music's suggestions after the queue, with a switch
- [x] Reorder the queue by dragging
- [x] The queue follows the playing song, with a button back to it when it is out of view
- [x] "Play next" and "Add to queue" in a track's menu

### Local library

- [x] Scan folders into SQLite and play from disk
- [x] Folders and all files in the sidebar
- [x] Folder cover images in the sidebar and on folder pages, with song count and length

### Releases

- [x] One version, in `apps/desktop/package.json`; Tauri reads it and `scripts/bump.mjs` copies it into Cargo
- [x] Release workflow, run by hand: builds the `.deb` in `debian:13`, then commits the bump, tags and publishes a GitHub release with notes grouped by commit type
- [ ] Prereleases tag the built commit without a bump commit, and dry runs stop at a draft (written, not run yet)
- [x] Release assets carry `SHA256SUMS` and a build provenance attestation
- [x] CI on every push to `main` and every pull request: oxlint, typecheck, tests, rustfmt and clippy
- [ ] Windows build in the release workflow (needs `libmpv-2.dll` bundled)
- [ ] Run the whole MVP on Windows
- [x] Nightly run of the live YouTube tests that opens an issue when they fail

## After the MVP

### Packaging and updates

- [x] `.deb` with AppStream metadata, a build-time install flavour, and the package named `ymusic` (Tauri names it `y-music` after the product name)
- [ ] In-app updater for the `.deb`: check the releases, download, verify, `pkexec dpkg -i`, relaunch (written, not run end to end yet)
- [x] Clear manual-update message when `pkexec` is missing
- [ ] Signed release assets (minisign) (written, not run yet)
- [x] CI: install the `.deb` in `debian:13`, check `dpkg -L`, validate the AppStream metadata and start the app under Xvfb
- [ ] Windows installer (MSI/NSIS with the WebView2 bootstrapper) and updater

### Interactions

- [x] One menu per song, album, playlist and artist, behind a right click and behind the dots button
- [x] Songs: start mix, play next, add to queue, save to playlist, go to album, go to artist
- [x] "New playlist" in the save-to-playlist menu, with a title, description and privacy
- [x] Albums and playlists: shuffle play, start mix, play next, add to queue, save to library, save to playlist, go to artist
- [x] Artists: shuffle play, start mix, play next, add to queue, subscribe and unsubscribe
- [x] Create a mix from artists and songs, tuned for discovery, variety, popularity and mood, with YouTube's cover under "Playing from"
- [x] Tuning chips above the queue of a mix or radio, as on the web player
- [x] Edit a mix from its playlist page or the queue, as the Android app does
- [x] Share a song, album, playlist or artist: the system share sheet on Windows and macOS, a share dialog on Linux
- [x] Player bar: a click opens the full player, a right click the song's menu
- [x] Player bar and full player: title, album and artists open their pages, with the release year in the byline
- [ ] Pin and unpin albums, playlists and artists to quick access on the home page
- [x] Like and dislike songs
- [x] Setting to skip disliked songs
- [x] Like and dislike from a song's menu
- [x] Disliked songs dimmed in lists and the queue
- [ ] Dismiss the queue in one click
- [ ] Song credits dialog, from a song's menu and from an album's when YouTube has credits for it
- [x] Menus on the queue's rows, with remove from queue
- [x] Local folders: open in files. Local songs: show in files, with the file selected

### Settings

- [x] Settings saved to a file in Rust, read before the first render
- [x] Settings page, opened from the account menu
- [x] Autoplay remembered across restarts
- [x] Audio quality: high, normal, low
- [x] Stable volume: YouTube's loudness value per track, ReplayGain for local files
- [x] Audio output device
- [x] Stats for nerds: stream, gain, loudness, peaks and limiter over the artwork
- [x] Premium playback: signed-in `WEB_REMIX` resolves itag 774 or 141, with a degraded badge when a fallback plays less
- [x] Player script parsed in a short-lived worker and cached, not in the engine worker
- [x] Pause watch history
- [x] Listening history on this device: on or off, and clear
- [x] Search history: on the account, on this device, or off
- [x] Music folders: add, remove, rescan
- [x] Keep playing in the tray when the window closes
- [x] Open at login, starting in the tray when the tray is on
- [x] Update check at startup, with prereleases opt-in, installing in place for a `.deb` and a link to the release otherwise
- [x] About: version, logs folder, source code, issue link
- [x] Account: sign in, import from a browser, sign out

### Features

- [x] Pooled HTTP for InnerTube (one shared reqwest client instead of a TLS handshake per request)
- [ ] Metadata cache in SQLite for playlist, album and artist pages
- [ ] Player tabs: Details (the default), Up next, Lyrics, Related, Comments
- [x] Library page with chips, sort and grid or list
- [x] Playlist details and editing: rename, description, privacy, cover, reorder, remove, delete
- [ ] React performance pass (see `docs/react-performance.md`)
- [x] The queue saved across restarts
- [x] The volume saved across restarts
- [x] Search history, local or the account's
- [x] Playback errors shown as a snackbar with Retry or Skip, not red text over the player bar
- [x] Listening history on this device, YouTube and local songs alike, with a Recap page for any week, month, year or all time
- [x] Recap as a grid of cards, with a chart on its own timeframe
- [ ] Scrobbling to Last.fm or ListenBrainz
- [ ] Import past plays from Spotify's streaming history
- [ ] Import past plays from Google Takeout's YouTube history
- [ ] Song and video switch
- [ ] Window position restored after the tray and restarts (Wayland needs xdg-session-management, see PLAN.md)
- [ ] Home and Explore pages
- [x] Saved albums and artists in the library
- [x] "In your library" on artist pages, local files included
- [ ] Local playlists
- [ ] Downloads: the premium stream saved to disk
- [ ] Linking local files to YouTube tracks (tags, matching, manual)
- [ ] Versioned migrations for user data with rusqlite_migration, in the PR that adds the first table a rescan can't rebuild
- [ ] Canvas from Spotify, as a plugin
- [ ] AI music filter, as a plugin
- [ ] Plugins: worker sandbox, capabilities, `player.panel` and the other slots
- [ ] Plugin backends on Deno over tRPC
- [ ] Flatpak
- [ ] Sync service
- [ ] Remote control between devices, like Spotify Connect (see PLAN.md)
- [ ] Mobile

### Memory

- [x] Cap glibc malloc arenas in the core
- [x] Bound the browse page cache
- [x] Skip the player script on `VISIONOS`
- [x] Stop the fallback path keeping code resident
- [x] Prune stream leases and the song-year cache
- [x] Drop unused resources from WebKit's memory cache
- [x] Let the page ask for the playback position instead of pushing it

## Known issues

- YouTube Music sometimes answers a radio request with nothing. Autoplay then waits until the queue's last song changes before asking again, so the queue can end with no suggestions.
- In debug builds on Linux, tao logs `Couldn't get key from code` for the volume keys. It is harmless and gone in release builds.

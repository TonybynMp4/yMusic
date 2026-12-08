# yMusic: a native YouTube Music player

This file is what is planned and why. What is built is documented in [docs/](docs/README.md), and [PROGRESS.md](PROGRESS.md) tracks both.

## Goal and constraints

A YouTube Music player that feels native on Windows and Linux and stays in the TypeScript world.

- React and TypeScript. No Electron, no Flutter, no C#.
- Windows and Linux are both first-class targets, shipped together. Mobile later.
- Playback uses libmpv on Linux and Media Foundation on Windows.
- Preferred libs: Tauri, tRPC, shadcn/ui, zod.
- Layout and behaviour follow YouTube Music, not Spotify.

Two facts shape the design:

1. YouTube Music has no official API. The workable path is `youtubei.js` (LuanRT), a TypeScript client for YouTube's internal InnerTube API with a dedicated `YTMUSIC` client. It covers search, browse, library, playlists and stream resolution.
2. Premium's offline downloads are DRM-locked blobs that cannot be extracted. What we can do is resolve the premium-quality stream (256k AAC, or opus itag 774 when signed into Premium) and save it ourselves. So "offline" and "download to local files" are one feature, built once.

## Packaging and updates

This comes after the MVP. Until then a release carries the plain `.deb` Tauri builds, with no updater.

Windows: MSI/NSIS with the WebView2 bootstrapper, updated by `tauri-plugin-updater`. Linux: a `.deb` attached to a GitHub release, updated in the app. No AppImage, no hosted apt repo.

The t3code mirror (`/home/tony/code/t3code/mirror-fixes`) already does this in production, so copy it. Its Linux workflow builds `.deb` and `.rpm` and publishes them to the fork's releases, and its patch `0001-linux-deb-rpm-auto-update` updates those installs in place: download the new package, apply it with `pkexec dpkg -i`, relaunch. One password prompt, like UAC on Windows, and dpkg stays in charge of `/usr`.

`tauri-plugin-updater` has no `.deb` target, so on Linux it only checks `latest.json` and we write the download and install ourselves. Lessons from the mirror to take as given:

- Record the install flavour at build time (`YMUSIC_INSTALL_FLAVOR`, already read in `platform/mod.rs`). A hand-run binary or a future Flatpak then gets "a new version is available" with a link, not a broken upgrade button.
- No `pkexec` means no auto-update. Detect it and point at a manual reinstall instead of failing halfway.
- Log the updater's error cause. The mirror needed a whole patch (`0005`) for this.
- A `.deb` needs real package metadata: maintainer, section, dependencies, and an AppStream metainfo file so GNOME Software and Discover can describe the app (mirror patches `0002` and `0003`).

Sign release assets with the updater's minisign key so the download is verified before dpkg sees it.

## Playback on Windows

Windows plays through Media Foundation instead of a bundled `libmpv-2.dll`. There is no large FFmpeg DLL to ship, and it decodes with the codecs the system already has. It is part of the MVP, since the MVP needs a Windows build.

Media Foundation's high-level player, `IMFMediaEngine`, is the wrong layer. It plays one URL at a time with its own network stack, so it can't join two songs, overlap them, or tell us a request came back 403. Media Foundation only decodes. Rust fetches the bytes and plays the samples.

- **One player, two backends.** `playback/mod.rs` splits into a `Player` with an `mpv` module for Linux and an `mf` module for Windows, picked by `cfg`. Both take the same commands and send the same events, so the frontend keeps one engine; `MpvPlaybackEngine` becomes `NativePlaybackEngine`.
- **Fetching.** A custom `IMFByteStream` reads the stream URL through reqwest with range requests and a read-ahead buffer, with the lease's headers when it has any. Content-Length gives the length, so the stream is seekable. A 403 surfaces as its own error, and the fallback-client retry works as it does on mpv. Local files open straight from disk.
- **Decoding.** `IMFSourceReader` over that byte stream, asking for 32-bit float PCM. Anything not at the device's rate is resampled in Rust (`rubato`), so a 44.1 kHz local file after a 48 kHz YouTube track does not reopen the device.
- **Output.** WASAPI shared mode through `cpal`. The output device setting lists WASAPI endpoints, and an unplugged device falls back to the default, like mpv.
- **The mixer.** One output stream that pulls from the current decoder, and from the next one when there is one. Volume, stable volume's gain and fades are multiplies here. The cubic volume curve is applied here too, once, since mpv isn't there to do it.
- **Position.** Samples played, minus the device's reported latency.
- **Gapless for free.** When the next track's lease resolves, the queue hands it to the player, which opens its decoder ahead of time. The mixer moves to it on the current track's last sample and emits `Advanced { trackId }`, the same event mpv's gapless sends. Any change to what plays next replaces the waiting decoder.
- **Crossfade for free.** The same mixer overlaps the two decoders for N seconds with opposite gain ramps, under the same setting and rules as the mpv plan. No second player and no timer.
- **Media controls.** Unchanged: `souvlaki` drives SMTC from the same player events.

**Opus.** YouTube's best formats are Opus in WebM, including Premium's itag 774. Windows 10 and 11 decode Opus, but WebM support has come from the Web Media Extensions package, which some installs lack or have outdated. At startup the player checks for an Opus decoder (`MFTEnumEx`) and a WebM byte-stream handler, and reports what it can play. If either is missing, `bestAudioFormat` skips Opus and takes the best AAC format, and a notice in the player bar explains the lower quality and links to Web Media Extensions in the Microsoft Store. Once the check passes, the notice goes away.

**Tests.** The mixer takes a decoder trait, so gapless joins, crossfades, gain and the volume curve run as plain Rust tests against fake decoders on any OS. The byte stream is tested against a local HTTP server that serves ranges and 403s. The Windows CI job runs both, plus a real decode of a short Opus and AAC fixture.

## Next

- **Player tabs.** The full player's side panel gets YouTube Music's tabs (Up next, Lyrics, Related, Comments) and one of the app's own, Details, which comes first and is open by default. Up next is the queue as it is today. Each tab loads when first opened, and stays loaded for the song.
  - _Details_ is a deliberate exception to following YouTube Music: YouTube Music has no such tab, and this one takes after the page Spotify scrolls to under its player. It is built from what YouTube has: the song's title, artists, album and year; the album's art, type, year and track count, which opens the album; each artist's picture, subscriber count and the start of their description, which opens the artist; and the song's credits when YouTube has them (the same data as the planned credits dialog). For a local song it shows the tags, the file's path, codec and bitrate.
  - _Lyrics_ are YouTube's own, from the `MPLY` browse id the `/next` response names, with timings when YouTube has them so the current line follows playback. A song with none says so. Timings need research: the web client (`WEB_REMIX`) seems to return plain text only, and ytmusicapi switches to the Android music client for timed lyrics, so that one call may need a different client from the rest of the engine. Other providers stay a plugin idea.
  - _Related_ is YouTube Music's tab: the shelves from the related browse id in `/next`, as cards that play or open like anywhere else.
  - _Comments_ are the comments on the song's video, which YouTube Music shows for songs with one. Read only at first: top comments, with replies collapsed. Hidden for local songs and songs without a video.
- **Playback errors, the other options.** A failed song now shows a snackbar with Retry or Skip ([docs/playback.md](docs/playback.md#when-a-song-fails)). It was built without the side-by-side prototypes this item asked for, so the other options are still open, to compare against it on the same failures (a stream that won't resolve, a 403 mpv can't recover from, a missing local file, no network):
  - _Inline in the player bar._ The song's byline turns into an icon and a short message ("Couldn't play this song") while the song is stuck, with Retry and Skip beside it. Nothing moves, and the error stays exactly as long as it's true.
  - _On the artwork._ An alert icon over the art in the player bar and the full player, with a popover for the message, Retry, Skip and the details. The quietest option, and the one easiest to miss.
  - _Marked in the queue._ The failed row gets an icon and its menu a Retry, and the queue skips to the next song. Pairs with any of the others rather than replacing them.

  Still to build whichever wins: a details view with the raw message, for bug reports. Today it is in the log only.

- **React performance pass.** Once the open memory and playlist PRs are merged, profile a release build: what re-renders during playback, while scrolling browse pages, search results, the sidebar and the queue, and while a menu or dialog opens. Fix what the profile shows, measuring before and after. `docs/react-performance.md` lists how to measure, the common causes, and what is known but not yet looked at.

## Later

- **Window position on Wayland.** Restore it through `xdg-session-management-v1` once GTK4 exposes the protocol and Tauri runs on GTK4 ([tauri#7335](https://github.com/tauri-apps/tauri/issues/7335)). See [The window](docs/window.md#wayland).
- **Faster loading.** Cache playlist, album and artist pages in SQLite, show the cached copy at once and refresh in the background. Pages already go through the Query client, which treats data from an earlier run as stale ([Browse](docs/browse.md#the-cache)), so this is a persister that restores into it.
- **Downloads.** The premium stream saved to disk from Rust, with resumable range requests. XDG directories on Linux, known folders on Windows.
- **Linking local files to YouTube tracks.** One `links` table mapping a `local:` id to a `yt:` id, so a downloaded track plays from disk while artist pages, radio and plugin panels still point at YouTube. The grade of each link is stored with it:
  - _Exact, from tags._ yt-dlp's `--embed-metadata` writes the source URL into `PURL`, and ripped libraries often carry `MusicBrainzRecordingId`. The scanner reads neither yet.
  - _Matched._ Title, artist and album normalised, with duration as the tiebreaker. Below a confidence floor, leave it unlinked.
  - _Manual._ A user correction outranks any later rescan.

  Identification is its own background pass, separate from the fast filesystem scan, because it is network-bound and rate-limited. A library with no links still works fully.

  `links` is the first data the app can't rebuild from disk, so it lands with versioned migrations, the next item.

- **Versioned migrations for user data.** `library/schema.rs` drops its tables and rescans whenever `SCHEMA_VERSION` changes. That is right for the library index, which is a cache of what is on disk, and wrong for anything the user made or the app can't fetch again: manual links, download records, sync metadata. [rusqlite_migration](https://github.com/cljoly/rusqlite_migration) runs an ordered list of forward-only SQL migrations and records how far it got in `PRAGMA user_version`, the counter `schema.rs` already reads and sets. A schema change is a new entry at the end of the list, and old entries are never edited. Each release depends on one rusqlite minor version, so it has to match the app's (0.40 today).
  - _When._ In the first PR that adds a table a rescan can't rebuild, most likely `links`. Until then drop-and-rescan stays.
  - _One database or two._ Either the library cache keeps its own file on drop-and-rescan and user data goes in a second, migrated file, or one file holds both and every table migrates. Go with two. The cache keeps its free upgrade path with no migration code, and deleting the cache file after a corrupt index or a schema bump can't take user corrections with it. The sync service also gets one file that is exactly the data worth syncing. The cost is foreign keys: SQLite doesn't enforce them across attached databases. That matters little here. `links` keys on `local:` ids, which are hashes of the path and stay the same across rescans, so a link whose file is gone does no harm and a pass after each scan can clear it. The page cache from Faster loading can be dropped at any time, so it goes with the library cache, not the user data.

- **Improving local files from YouTube.** A linked file can take its YouTube song's metadata and art, so a rip with thin tags or no cover comes out complete. It builds on linking and on the user-data database, so it lands after both.
  - _What it writes._ Title, artists, album, album artist, year, track and disc number, and the album's cover as the front picture. YouTube serves album art square at any size, so the cover is fetched at 1200 px. A song with no album only has its video thumbnail, which is 16:9, so it gets the square centre crop the app already shows (`squareCrop`). The video id goes in too, in `PURL` as yt-dlp writes it, so the link becomes exact.
  - _When._ Never on its own. "Improve from YouTube" on a song, an album or a folder opens a preview with each field before and after, and writes on confirm. By default it only fills fields that are empty, with a switch to overwrite the rest. Only exact and manual links are offered at first: a wrong match would write the wrong song's tags into the file.
  - _How._ lofty, which the scanner already reads tags with, writes them back for ID3v2, Vorbis comments, MP4 and APE. The new tags go to a copy beside the file, which then replaces it, so a crash mid-write can't leave half a file. The scanner sees the new modification time and reads the file again. The song's id is a hash of its path, so its link, its place in playlists and its history all survive.
  - _Undo._ The tags and picture a write replaced go in the user-data database, so "Restore original tags" can put them back. A read-only file or folder fails for that file alone, listed the way the scanner lists files it can't read.
  - The Downloader plugin tags new files the same way, so both share one writer.

- **More interactions.**
  - Pin albums, playlists and artists to a quick-access row on the home page.
  - A button to dismiss the whole queue.
  - A song credits dialog, from a song's menu and from an album's when YouTube has credits for it.
- **Crossfade** on Linux. On Windows it is the mixer's job. One mpv instance can't overlap two files, so crossfade needs a second libmpv handle, with the two taking turns as the current player. The system mixer (PipeWire, PulseAudio, WASAPI) mixes their streams.
  - **The setting.** One "Crossfade" choice: Off, or 1 to 12 seconds. Off keeps gapless. Crossfade replaces the gapless append, because the next song plays on the other handle.
  - **The fade.** N seconds before the end, Rust loads the next track on the idle handle with its own stable volume `af`, starts it at volume 0, and ramps the two handles' `volume` in opposite directions from a timer. mpv applies the cubic curve to `volume`, so a linear ramp of the slider fraction already sounds even. The user's volume scales both handles.
  - **When it fades.** Only automatic advances fade. A skip, a picked track or Previous cuts straight to the new song, and a seek or pause during a fade ends it on the incoming song. No fade when a track is shorter than twice N, or has no known duration.
  - **What the rest of the app sees.** Position, duration, media controls and the `Advanced` event follow the incoming handle from the moment the fade starts. The output device and the 403 retry apply to whichever handle is current.
- **Song and video switch.** YouTube Music's toggle above the artwork, for songs that have a music video. mpv only plays audio today (no video output), so the video plays through libmpv's render API into a surface beside the webview, rather than an HTML `<video>`, which would take audio away from mpv and with it stable volume, gapless playback and the output device. That surface differs on Wayland, X11 and Windows and needs research under Tauri. YouTube treats the song and the video as two ids (the `/next` response names the counterpart), so switching keeps the position and swaps the id in the queue, and the setting is remembered. Audio-only stays the default, since video costs more bandwidth.
- **Window position.** The window comes back centred after closing to the tray, and after every restart. Closing to the tray hides the window, and on Wayland showing it again is a new window to the compositor, which places it (GNOME centres it when `center-new-windows` is on). A Wayland client can neither read nor set its own position, so this needs xdg-session-management (wayland-protocols 1.48, April 2026): the app keeps a session id and asks the compositor to put each window back where it was. Two things stand in the way:
  - _The compositor._ GNOME 50.1 only has the earlier draft, `xx_session_manager_v1`, and only when `gnome-shell` runs with `MUTTER_DEBUG_SESSION_MANAGEMENT_PROTOCOL=1`. The work is worth starting there, but it helps nobody else until GNOME turns it on.
  - _GTK3._ The restore has to be sent on the window's `xdg_toplevel` before its first commit, and GTK3 creates the toplevel and commits inside its map step without exposing it (`libgdk-3` exports the `wl_surface`, not the toplevel). The way in is for the app binary to define `wl_proxy_marshal_flags`, which takes GTK's calls to libwayland, forwarding each to the real one through `dlsym(RTLD_NEXT)`. It spots `xdg_surface.get_toplevel`, keeps the new toplevel, and sends `restore_toplevel` (or `add_toplevel` the first time) before GTK commits. It speaks both the `xx_` and `xdg_` versions and does nothing when the compositor offers neither. Prototype it first: it rests on GTK's internal order of calls.
  - Tauri 3 moves Linux to GTK4 and WebKitGTK 6 (tauri#14684, not released). If tao then supports the protocol itself, the interposer goes.
  - On Windows, X11 and macOS a client can place its own window, so `tauri-plugin-window-state` covers those, and size and maximized state everywhere.
- **Podcasts.** A podcast page and episodes in the queue. Search already gets podcast and episode rows from YouTube Music (youtubei.js reads them as `podcast_show` and `non_music_track`) and drops them, because nothing in the app can open them yet.
- **Theme.** Light, dark, or follow the system, on the settings page. The app is dark only today.
- **Language.** Translated UI copy, and the same language passed to youtubei.js (`lang`, sent as InnerTube's `hl`) so the text YouTube supplies, such as shelf titles, matches. Both are English today.
- **Remote control between devices**, like Spotify Connect. YouTube appears to be building its own; if the app can join that rather than invent a protocol, it should. Not researched yet.
- **Flatpak**, once the `.deb` is solid. It needs portal file access and a bundled libmpv, and brings its own updates.
- **Sync service** (`services/sync`, Hono and SQLite), once there is a second device: settings, local-library metadata, downloads and history.
- **Mobile** through Tauri 2's iOS and Android targets, reusing `packages/core` and `packages/youtube`. libmpv is heavy on iOS, so expect a platform player behind `PlaybackEngine`. That is why the interface exists.

## Plugins

Pear Desktop compiles its plugins into the app and runs them with full Electron access: no sandbox, no permissions. yMusic loads plugins at runtime, so it needs both.

- **TypeScript only.** `@ymusic/plugin-sdk` is the whole authoring surface. Each plugin runs in its own Web Worker and talks to the app over Comlink.
- **Declared capabilities.** A plugin lists what it needs (`network:<host>`, `library:read`, `playback:control`, `fs:write:<dir>`). The user sees the list on install, and an undeclared call does not exist on the proxy the plugin gets.
- **Typed slots.** `player.panel` (a tab beside Up next, already built as `PlayerPanelTab`), `artist.section`, `home.shelf`. One plugin can fill several.
- **Transforms.** A `tracks.transform` hook gets a list (search results, radio, suggestions, home and browse shelves) and returns it reordered or filtered.
- **Playback hooks.** `track.beforePlay` runs when a track is about to start and can let it play or skip it. It needs `playback:control`.
- **Backends.** Some plugins need a process: running `yt-dlp`, holding a socket, serving "now playing" to OBS. Those get a sidecar, and the plugin's UI talks to it over tRPC. The sidecar runs on Deno, because its permission flags map onto the declared capabilities: `network:<host>` becomes `--allow-net=<host>`, `fs:write:<dir>` becomes `--allow-write=<dir>`. The runtime downloads with the first backend plugin rather than shipping in the app. Transport is stdio; a plugin that serves other programs declares `server:listen:<port>` and binds to `127.0.0.1` with a per-session token.

Plugin ideas:

- **More lyrics providers**, for songs YouTube has no lyrics for, synced where the provider has timings. `player.panel`.
- **Trivia** about the song and artist. `player.panel`, `artist.section`.
- **Tour dates** from Bandsintown. `player.panel`, `artist.section`, `home.shelf`.
- **Downloader.** A backend plugin that writes the video id into the file's tags, so the local-to-YouTube link is exact from the start.
- **Canvas.** Spotify's short looping videos in place of the artwork in the full player, with the art as the fallback. It needs a new `player.artwork` slot. The song is matched to its Spotify track by ISRC when YouTube gives one, otherwise by title, artist and duration through Spotify's public search API. The canvas itself comes from the Spotify web player's private `canvaz` endpoint (protobuf, with a web player token behind the user's Spotify sign-in), which Spotify changes without notice and whose use is likely against its developer terms: both reasons it stays a plugin, off the core app. The loops are small MP4s on Spotify's CDN, cached on disk per song like artwork, so a song is matched and fetched once.
- **Duplicate collapsing.** A song released as a single and again on the album shows up twice. Keep one, preferring the album version, without merging live, acoustic, remix or remaster versions. Those differ by a title suffix or by more than a second or two of duration, the same signals as local-file linking, so the matcher is shared. It needs the list it is handed and nothing else.
- **AI music filter.** Hides AI-generated artists from search, radio, suggestions and shelves through `tracks.transform`, and skips a flagged track that still reaches the queue through `track.beforePlay`. YouTube does not label AI music, so detection is the work. The first version uses a curated blocklist keyed by channel id, plus MusicBrainz lookups: an artist with a MusicBrainz entry and a release history is treated as human. The [Ammit](https://addons.mozilla.org/firefox/addon/ammit/) browser extension does the same for YouTube Music and Spotify Web, with a refreshed list and veto rules for established artists; its list may be reusable if the licence allows. Metadata heuristics (a new channel with a large catalogue, several releases a week, no MusicBrainz entry) only flag an artist for review, never block it. Audio classifiers would need a backend and go stale as generators improve, so they are out of scope. The user can mark an artist as not AI, which overrides every source. Capabilities: `network:musicbrainz.org`, `network:<list host>`, `playback:control`.

## Risks

- **BotGuard changes.** The PO-token path breaks whenever Google changes BotGuard. It is isolated in the engine, and `VISIONOS` keeps us off it most of the time.
- **Stream-session binding.** A header, cookie or token mismatch between resolving and playing gives 403s that look like bugs elsewhere. Resolution and the mpv handoff stay in one code path.
- **WebView2 is not WinUI.** Accepted. If native controls ever become essential, `packages/core` and `packages/youtube` move to another shell unchanged.
- **WebKitGTK is the weaker webview**, and it carries BotGuard on Linux. It lags Chromium, needs `WEBKIT_DISABLE_DMABUF_RENDERER=1` on some drivers to avoid a blank window, and Google fingerprints it differently. Expect the PO-token path to degrade on Linux first.
- **Linux fragmentation.** libmpv version skew, a missing Secret Service, and WebKitGTK 4.0 against 4.1. Pin floor versions, detect at startup, and name the missing piece in the error.
- **Two playback engines.** mpv and Media Foundation can drift apart in behaviour. Both sit behind the same commands and events, and the Windows mixer's logic is tested on every OS.
- **Opus on Windows** depends on Web Media Extensions. The fallback to AAC keeps playback working, at lower quality for Premium.
- **The worker boundary matters; Comlink does not.** If the engine ever moves back to the main thread, nothing above it should notice.
- **Terms of service.** Personal and educational use. Downloading commercial music can break YouTube's terms; that call is the user's.

## Verification

- End to end on Windows and on Linux: `pnpm tauri dev`, sign in, search a known track, play, seek, queue. Log the resolved itag to confirm the premium format when signed into Premium.
- Native feel. Windows: media keys and the volume flyout drive playback, Mica shows, snap layouts work, the app survives a WebView2 update. Linux: the GNOME/KDE media widget shows the track and its controls work, the titlebar follows light and dark, sign-in works with the keyring locked.
- Install the built `.deb` in a clean `debian:13` container in CI and check `dpkg -L`, as the t3code mirror does.
- Cut a bumped draft release and check the updater finds it, verifies the signature, installs through `pkexec dpkg -i`, relaunches, and leaves dpkg consistent. Then check a desktop without `pkexec` gets a clear manual-reinstall message.

The automated tests are described in [docs/testing.md](docs/testing.md).

## Reference projects

- `LuanRT/YouTube.js` (`youtubei.js`): the InnerTube data layer.
- `LuanRT/BgUtils` (`bgutils-js`): PO tokens and BotGuard.
- limusic (Tauri, Rust, libmpv): prior art for playback and client impersonation.
- Kodama (Tauri 2, React): prior art for the app shell.
- `souvlaki`: media controls on both platforms.

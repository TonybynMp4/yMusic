# yMusic: a native YouTube Music player

This file is what is planned and why. What is built is documented in [docs/](docs/README.md), and [PROGRESS.md](PROGRESS.md) tracks both.

## Goal and constraints

A YouTube Music player that feels native on Windows and Linux and stays in the TypeScript world.

- React and TypeScript. No Electron, no Flutter, no C#.
- Windows and Linux are both first-class targets, shipped together. Mobile later.
- Playback uses libmpv.
- Preferred libs: Tauri, tRPC, shadcn/ui, zod.
- Layout and behaviour follow YouTube Music, not Spotify.

Two facts shape the design:

1. YouTube Music has no official API. The workable path is `youtubei.js` (LuanRT), a TypeScript client for YouTube's internal InnerTube API with a dedicated `YTMUSIC` client. It covers search, browse, library, playlists and stream resolution.
2. Premium's offline downloads are DRM-locked blobs that cannot be extracted. What we can do is resolve the premium-quality stream (256k AAC, or opus itag 774 when signed into Premium) and save it ourselves. So "offline" and "download to local files" are one feature, built once.

## Packaging and updates

Linux is built: a `.deb` on each GitHub release that the app updates in place (see [Releases](docs/releases.md) and [Settings](docs/settings.md)). No AppImage, no hosted apt repo.

Windows: MSI/NSIS with the WebView2 bootstrapper, updated by `tauri-plugin-updater`. The Release workflow already signs with the key that plugin expects, and `InstallFlavor::WindowsInstaller` is set aside for it.

## Next

- **Player tabs.** The full player's side panel gets YouTube Music's tabs (Up next, Lyrics, Related, Comments) and one of the app's own, Details, which comes first and is open by default. Up next is the queue as it is today. Each tab loads when first opened, and stays loaded for the song.
  - _Details_ is a deliberate exception to following YouTube Music: YouTube Music has no such tab, and this one takes after the page Spotify scrolls to under its player. It is built from what YouTube has: the song's title, artists, album and year; the album's art, type, year and track count, which opens the album; each artist's picture, subscriber count and the start of their description, which opens the artist; and the song's credits when YouTube has them (the same data as the planned credits dialog). For a local song it shows the tags, the file's path, codec and bitrate.
  - _Lyrics_ are YouTube's own, from the `MPLY` browse id the `/next` response names, with timings when YouTube has them so the current line follows playback. A song with none says so. Timings need research: the web client (`WEB_REMIX`) seems to return plain text only, and ytmusicapi switches to the Android music client for timed lyrics, so that one call may need a different client from the rest of the engine. Other providers stay a plugin idea.
  - _Related_ is YouTube Music's tab: the shelves from the related browse id in `/next`, as cards that play or open like anywhere else.
  - _Comments_ are the comments on the song's video, which YouTube Music shows for songs with one. Read only at first: top comments, with replies collapsed. Hidden for local songs and songs without a video.
- **Playback error details.** A failed song shows a snackbar with Retry or Skip ([docs/playback.md](docs/playback.md#when-a-song-fails)), and the raw message is in the log only. Add a details view with it, for bug reports.

- **React performance pass.** Once the open memory and playlist PRs are merged, profile a release build: what re-renders during playback, while scrolling browse pages, search results, the sidebar and the queue, and while a menu or dialog opens. Fix what the profile shows, measuring before and after. `docs/react-performance.md` lists how to measure, the common causes, and what is known but not yet looked at.

## Later

- **Window position on Wayland.** Restore it through `xdg-session-management-v1` once GTK4 exposes the protocol and Tauri runs on GTK4 ([tauri#7335](https://github.com/tauri-apps/tauri/issues/7335)). See [The window](docs/window.md#wayland).
- **Faster loading.** Cache playlist, album and artist pages in SQLite, show the cached copy at once and refresh in the background. Pages already go through the Query client, which treats data from an earlier run as stale ([Browse](docs/browse.md#the-cache)), so this is a persister that restores into it.
- **Better song matching.** `link_version` and `title_key` decide when two entries are one recording, and the `links` table, the Spotify and Takeout import and the Duplicate collapsing plugin will all need the same answer. I measured the current rule, seven cheap changes to it and four kinds of on-device model. The rule changes win. No model is worth shipping, in the core app or as a plugin, so this item is a rules change in `history/title.rs` and nothing else.
  - _The measurements._ `scripts/title-matching` holds the scripts and 1,098 hand-labelled pairs: an official music video and a song by the same main artist, both from a signed-out YouTube Music search. The `dev` set covers 55 artists, and the rules were written while reading it. The `test` set covers 32 other artists and was labelled after the first round, so it is the honest check. The labels are same recording, another recording (live, remix, acoustic, cover, another language, another song), and a third value for another cut of the same song (radio edit, video edit, clean, remaster) where either answer is fine. Those are left out of the scores. The search returned 5,064 more pairs, all different songs, and no rule links any of them.
  - _The current rule._ On `dev` it finds 291 links, misses 37 and makes 1 wrong one. On `test` it finds 166, misses 29 and makes none. The wrong link is "Life On Mars?" from a live album, _Tokyo 1990_, whose title doesn't say live. Nothing in the titles can catch that one, model or rule.
  - _The changes._ Each one keys a title more loosely, and two titles match when any of their keys agree:
    - Brackets compare as sorted words, so "(2022 - Remaster)" is "(2022 Remaster)" and "(1992/Live at Reading)" is "(Live at Reading 1992)". `7''` reads as `7"`.
    - A title in two scripts, "群青 - Gunjō" or "感電 - Kanden", gets a key for each side. A dropped side keeps its brackets, so "逆光 - Backlight (Live ...)" never loses the "(Live ...)".
    - A native-script word in front of a Latin title, "거미줄 VENOM", gets a key without it.
    - A title quoted after the artist's name and followed only by label words, "YOASOBI「ラブレター」Official Music Video" or "BTS 'MIC Drop' Official MV", keys as what is inside the quotes.
    - A first segment that credits the artist among others, "benny blanco, Marshmello & Vance Joy - You", is dropped, and so is a trailing "/ Kenshi Yonezu".
    - Accents fold, "and" reads as "&", "ver." as "version", and "-Japanese ver.-" as a bracket.
    - Punctuation outside brackets is ignored: "Phantom Pt II" is "Phantom Pt. II".
    - A song more than 30 seconds longer than the video is another cut and never links. A video often runs longer than its song because of an intro, so the check goes one way only. A 10-second limit cost 8 real links on `dev`. At 30 it costs none, and it keeps 24 of the 32 other cuts apart that the titles alone would link.
  - _With all of them._ `dev` finds 309 and misses 19. `test` finds 180 and misses 15. Neither set gains a wrong link. Eight of `test`'s 14 new links came from the second round, which I wrote from `test`'s own misses, so the first round's +6 is the fairer estimate of what the rules do for new artists.
  - _The models._ Each was asked only about the pairs the improved rules leave apart: 313 on `dev` with 19 real links, 221 on `test` with 15. Times are per decision on an i7-1165G7.
    - Logistic regression and gradient boosting on 19 hand-made features (string similarity after `title_key`, words in only one title, length difference, scripts, album) are a few kilobytes and take well under a millisecond. Trained on one set and judging the other, the best of them found 6 links and made 22 wrong ones. A few hundred labelled pairs aren't enough to learn this, and the rules already use the features they would learn from.
    - Sentence embeddings (multilingual-e5-small, MIT, and paraphrase-multilingual-MiniLM-L12-v2, Apache 2.0) are 118 MB each as int8 ONNX, plus about 20 MB of ONNX Runtime through the `ort` crate, and take 3 to 6 ms a title. They score "Song (Live)" and "Song" about as close as two uploads of one song, so a threshold that finds links also makes wrong ones: e5 at 0.95 found 9 on `test` and made 12 wrong. They measure what a title is about, not which recording it names.
    - Small instruct models through llama.cpp, reading p(yes) from the first answer token after a system prompt that lists what counts as the same recording, all Apache 2.0 at Q4_K_M. Qwen2.5-0.5B (491 MB, 0.2 s, 630 MB of memory) says yes to almost everything. Qwen2.5-1.5B (1.1 GB, 0.5 s, 1.8 GB) and Qwen3-1.7B (1.1 GB, 0.5 s, 1.9 GB) find nothing without wrong links. Qwen3-4B-Instruct-2507 (2.5 GB, 1.3 s, 4.3 GB) found 11 on `test` and 8 on `dev`, and made 11 wrong links on each, at full confidence. It linked remixes to originals, an English version to the Japanese one, and a stage-cam live clip to the studio song.
  - _Why no model._ A wrong link moves plays to the wrong song without saying so, and the best model makes one wrong link for each right one, even on pairs the rules had already narrowed down. It would also be a 2.5 GB download using 4 GB of memory, for 11 more links across the 250 videos of `test`. The rules close half the misses with no download and no wrong links. A model only becomes worth another look with a larger labelled set from real histories, or if a small model can be fine-tuned on one, and then only as a plugin.
  - _If a judge comes back._ It only sees candidates the code picks: same main artist, titles close but unequal, and the length check passed. It runs once per new song, in the background after the play is saved, never inside the save. Its answer goes in `version_of` with a `songs.version_by` column (rule, model or user), so Recap can offer "Not the same song" on a guessed link, and a user's answer beats any later guess. Nothing leaves the device, as Settings promises.
  - _Still missed._ Titles that need knowledge rather than normalising: "Breathe" for "Breathe (In the Air)", "Hold My Hand" for "Hold my hand (내 손을 잡아)" (a translation in brackets), a director's or film name in brackets ("(Edouard Salier Version)", "(From The Idol Vol. 1)"), and labels this list doesn't have yet ("(full)", "Choreography Video", "(Remix - Official Video)"). Each label could be one more rule, scored on `pairs.tsv` before it goes in.
  - _The work._ Port `scripts/title-matching/rules.py` into `history/title.rs`, with the pairs from this entry as tests, and pass the two lengths to `link_version`. Spotify's export has no song length, so the length check is skipped for its plays. Songs already linked keep their link: `link_version` runs once per song, so only songs heard from then on use the new rules.
- **Importing past plays.** Fill the [listening history](docs/recap.md) from Spotify's and Google's data exports, so Recap goes back further than the app. Spotify comes first, because its export says how long each play lasted.
  - _What the exports hold._ Spotify's "Extended streaming history" covers the life of the account: when each stream ended (UTC), the milliseconds played, why it ended, the title, artist, album and track URI. Its "Account data" package only has the last year, with no album or URI, and isn't supported. Google Takeout's YouTube watch history has the video, its title, its channel and one time, but no length and no time heard.
  - _The import._ "Import listening history", under Privacy in Settings, takes the ZIP or JSON file. It shows how many plays it found, from when to when, and how many are already there, then writes on confirm. Rust reads the file and keeps only the fields named here: Spotify's also has IP addresses and the username. Podcasts, ads and plain YouTube videos are left out.
  - _The tables._ A migration adds `imports` (service, date) and a nullable `listens.import`, empty for plays heard in yMusic. Undoing an import deletes its plays, and the songs, albums and artists nothing else uses.
  - _Duplicates._ The same file twice adds nothing, because a play is unique by start time and song. A play yMusic recorded wins over an imported one of the same song, or a linked version of it, at about the same time. Takeout has every play yMusic reported to YouTube, so this is the common case there.
  - _Time zones._ Neither export has one for each play, so old plays take this computer's zone, with the daylight saving of that date.
  - _Spotify plays._ The start is the end minus the time played, a little late for a song that was paused. The song's length isn't given, so it is the longest play that ran to the end. `history::counts` then applies as usual, and a play that ran to the end always counts.
  - _Spotify songs._ They are stored as `spotify:` ids, which the queue doesn't take. `link_version` joins one to its YouTube or local version by title and artist, and that version must stand for both, even if only the Spotify one has an album. A song heard only on Spotify has no cover. Recap looks up the ones in its top lists on YouTube Music, with the same title check, and stores what it finds as a linked version. One that isn't found shows without art and can't be played.
  - _YouTube plays._ The length comes from YouTube, looked up once per song along with its album, artists and cover. That is thousands of requests for a long history, so it runs in the background, spaced out, and picks up where it stopped after a restart. The time heard is then an estimate: the song's length, or the gap to the next play if that is shorter, which also shows most skips. Until a song is looked up, its plays are stored but not counted. Recap says when its minutes include estimates.
  - _Check on real exports first._ Google doesn't document how YouTube Music plays are marked, whether the title's "Watched" is translated, how removed videos look, or whether the time is the start of the play. Spotify's help page describes the fields but not their names. The parsers are written against real files, and the tests use made-up entries in the same shape.
  - _In order,_ one PR each: the import with Spotify's file, the lookup of Spotify songs on YouTube Music, then Takeout.
- **Downloads.** The premium stream saved to disk from Rust, with resumable range requests. XDG directories on Linux, known folders on Windows.
- **Linking local files to YouTube tracks.** One `links` table mapping a `local:` id to a `yt:` id, so a downloaded track plays from disk while artist pages, radio and plugin panels still point at YouTube. The grade of each link is stored with it:
  - _Exact, from tags._ yt-dlp's `--embed-metadata` writes the source URL into `PURL`, and ripped libraries often carry `MusicBrainzRecordingId`. The scanner reads neither yet.
  - _Matched._ Title, artist and album normalised, with duration as the tiebreaker. Below a confidence floor, leave it unlinked.
  - _Manual._ A user correction outranks any later rescan.

  Identification is its own background pass, separate from the fast filesystem scan, because it is network-bound and rate-limited. A library with no links still works fully.

  `links` is user data, so it goes in `userdata.sqlite3` with the listening history. Its migrations are described under [Recap](docs/recap.md#the-database).

  A YouTube song that plays from its linked file still reports to the account as that YouTube song, because watch history keys plays by the queue's id. A song queued as a local file could report as its linked song too, but only for exact and manual links.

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
- **Crossfade.** One mpv instance can't overlap two files, so crossfade needs a second libmpv handle, with the two taking turns as the current player. The system mixer (PipeWire, PulseAudio, WASAPI) mixes their streams.
  - **The setting.** One "Crossfade" choice: Off, or 1 to 12 seconds. Off keeps gapless playback. Crossfade replaces the gapless append, because the next song plays on the other handle.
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

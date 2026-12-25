# Settings

Settings is a full page, opened from the account menu (signed in or not), like an album or playlist page, so Back returns to where you were. It has sections for Account, Playback, Library, Privacy, App, Cache and About.

## Storage

`src-tauri/src/settings.rs` keeps the settings as `settings.json` in the app data directory, next to `library.sqlite3` and `account.bin`. Writes go to `settings.json.partial` and are renamed over the old file, so a crash mid-write keeps the previous settings.

### Loading a file from another build

`read` parses the file as a JSON object and `Saved::from_fields` lays its keys over the defaults. Usually the whole file parses at once. When it doesn't, the keys are tried one at a time to find the bad ones.

- A key the file lacks, as in a file from an older build, gets its default.
- A key this build doesn't know, as in a file from a newer build, is ignored.
- A value that doesn't parse for its field gets that field's default, and the key and the serde error go to the log as a warning. The other settings load as saved. This covers a downgrade: a newer build may save an `audioQuality` this one doesn't have, and only Audio quality goes back to High.
- A file that isn't a JSON object at all (corrupt, truncated, an array) is logged as an error and every setting takes its default.

Unknown keys and unreadable values are kept beside the settings and written back on every save, so going back to the newer build finds them where it left them. A value is dropped only when the setting is changed in this build, since the new choice replaces it. Keys from a setting that was later removed stay in the file for the same reason. They do no harm, because no build reads them.

### Migrations

There is no version number in the file. When a setting is renamed or its values change meaning, `read` gets a small hand-written block that rewrites the old key or value into the new one before `from_fields` runs. Blocks go oldest first, and old ones stay, since a file can come from any earlier build. The `pauseSearchHistory` block, described under Search history below, is the one to copy. A new setting or a new enum value needs no migration: older files lack the key and get the default, and an older build defaults the value it can't read.

Two commands:

- `settings_get` returns everything.
- `settings_set` takes a partial patch. An unknown key or a wrong type is rejected and nothing changes. It saves, then applies whatever Rust owns (mpv options and the tray), and returns the full result.

`main.tsx` reads the settings before the first render, with a top-level `await`, so nothing renders with defaults and then flips. `useSettings` updates optimistically and re-reads from Rust if a save fails. Outside Tauri the app uses `defaultSettings`, which the generated bindings export from `Settings::default()`, and saves nothing.

Rust applies the mpv settings itself at startup, right after `Player::new()`, so the frontend never has to replay them.

## What each setting does

**Autoplay** is the queue's switch, now remembered.

**Audio quality** picks among YouTube's audio-only formats: High takes the highest bitrate, Low the lowest, Normal the one nearest 128 kbps. Leases already resolved are dropped when it changes, so it applies from the next song. Premium's 256 kbps format isn't wired up yet, so it isn't offered.

**Stable volume** is Off, On, or Only loud songs. It uses the `loudness_db` YouTube reports for each format, carried on the lease as `loudnessDb`: how far the track sits above YouTube's reference level, or below it when negative. Before `loadfile`, mpv's `af` is set to move the track to the reference.

- A loud track, X dB over, gets `lavfi=[volume=-XdB]` in both modes.
- A quiet track, with On, is turned up by at most 6 dB, through `alimiter` holding peaks at -1 dBFS. A quiet track can still peak at full scale, and a plain boost would clip it. The cap is there because the limiter flattens the loudest moments of a dynamic track by up to the boost. Only loud songs leaves quiet tracks alone.
- Local files use mpv's `replaygain=track` in both modes, which reads their ReplayGain tags and uses their peak tags to avoid clipping.

Switching it mid-song applies to that song. `tests/volume.rs` renders a tone through the filters: a loud track comes out 6 dB down, and a boosted full-scale one no louder than -1 dBFS.

**Stats for nerds** shows a panel over the artwork in the expanded player, as YouTube does over a video, refreshed four times a second so Loudness now follows the music. It reads the stream (codec, sample rate, channels, bitrate), YouTube's loudness value, stable volume's gain, and two meters. With the setting on, the `af` chain gets ffmpeg's `ebur128` meter either side of the gain: `@in:lavfi=[ebur128=metadata=1:peak=true]`, the gain, then the same meter labelled `@out`. With no gain there is one meter. mpv publishes each meter's readings as JSON through `af-metadata/<label>`. `ebur128` converts samples to doubles but keeps their rate, so the meters never resample what plays.

- Average loudness is the integrated loudness of the song so far, and Loudness now the last 400 ms, both in LUFS.
- Peak is the loudest true peak so far before the gain, and Peak after stable volume the same after it, in dBTP. With no gain the two are the same. Each turns amber from -1 dBTP, the limiter's ceiling, and red from 0 dBTP, where it clips.
- For a local file, Stable volume shows its ReplayGain tag (`current-tracks/audio/replaygain-track-gain`). mpv applies ReplayGain in its own volume stage after the `af` chain, so neither meter sees it, and Peak after stable volume reads "-".
- Limiter is how far the limiter pulled peaks down: the input peak plus the gain, minus the output peak. The gain is linear, so any difference is the limiter's work. When stable volume has no limiter in the chain (it is off, leaves the song alone, or turns it down), the row becomes Clipping instead: a clip light that comes on when Peak after stable volume reaches 0 dBTP and stays on until clicked. The meter only knows the loudest peak so far, so after a click the light waits for a louder one. It stays off for a local file with ReplayGain, whose output peak nothing measures.

The numbers are audiocn's `DbReadout`, which keeps a reading the same width as it changes, and the light is its `ClipIndicator`. Both came from the `@audiocn` registry in `components.json` with the shadcn CLI.

The meters start again with each song and whenever the setting or stable volume changes, because each rebuilds the `af` chain. They cost a little CPU, so they only run while the setting is on. `tests/volume.rs` plays a full-scale tone boosted 4 dB through both meters and checks the limiter reads about 5 dB.

**Output device** lists mpv's `audio-device-list`, which mpv returns as JSON through the string getter (libmpv2 has no node getter). mpv lists every device of every backend it was built with, so the same speakers appear under PipeWire, PulseAudio and several ALSA names. Only the backend mpv would pick by itself is shown: the first entry after `auto`. A saved device that is unplugged stays in the list as "Disconnected device", and mpv falls back to the default output on its own.

**Pause watch history** stops `useWatchHistory` starting new plays, so nothing new is reported. A play already underway still sends its final report.

**Search history** picks where searches are remembered. The recent ones fill the search page while nothing is typed, and drop down from the box when it is focused and empty over any other page, each with a button to remove it.

- _YouTube_, the default. The list is the account's own: YouTube Music returns it from the search suggestions request with an empty query (see [Search history](engine.md#search-history)). It is fetched each time the list opens, with the last one showing meanwhile, and dropped when the setting or the account stops applying. YouTube records every signed-in search, so searches made while typing still go out on the cookieless client, or each pause in typing would land in the history. Pressing Enter or picking a past search runs it again signed in, which records it and shows the account's personalised results. Playing or opening a result records the search with a signed-in search in the background, and the results stay as they are.
- _On this device_. Searches go through a second browsing client with no cookie, so they never reach the account, and the list is kept in the webview's `localStorage`, newest first, at most 20. A search is added when you press Enter, pick a past search, or play or open a result, rather than at each pause in typing.
- _Off_. Searches go out without the cookie and nothing is kept. A list already on this device is left alone and hidden.

YouTube's own pause is an account setting the app can't reach, which is why the other two use the cookieless client for every search. The trade-off is that results aren't personalised, and the setting says so. Signed out there is no account to record on: _YouTube_ is disabled in the menu and a saved _YouTube_ behaves as _On this device_.

Earlier builds had a _Pause search history_ switch, saved as `pauseSearchHistory`. `settings.rs` maps it when it reads the file: true becomes _Off_ and false _YouTube_, so nobody's search changes on update. A `searchHistory` already in the file wins if this build can read it. One it can't, from a newer build, gives way to a paused switch, so paused history never turns back on.

**Library** lists the music folders with add, remove and rescan, using the same `useLocalLibrary` actions as the sidebar.

**Keep playing in the tray** adds a tray icon (Show, Play/Pause, Quit) and makes closing the window hide it. The icon only exists while the setting is on. On Linux, Tauri's tray goes through libayatana-appindicator, loaded at run time; the tray crate panics when it's missing, and release builds abort on panic, so the app first checks with `dlopen` that one of the library names the crate tries will load. Without it the setting logs an error and closing quits as before. `platform_summary` reports the same check as `hasTray`, and the settings page disables the switch and says what to install. The `.deb` recommends `libayatana-appindicator3-1` rather than depending on it.

**Open at login** adds an entry the desktop runs at login: `ymusic.desktop` in `$XDG_CONFIG_HOME/autostart` on Linux, a `yMusic` value under the user's `Run` registry key on Windows. The entry is the setting, with nothing in `settings.json`, so the system's startup list can turn it off and the switch follows. `autostart_get` reads it, each time the page opens, and `autostart_set` writes or deletes it. When the read fails, the row says why. `platform_summary` reports `hasAutostart`, false on other platforms, where the switch is disabled. A dev build has an entry of its own, `ymusic-dev.desktop` or `yMusic (dev)`, so trying the switch from `pnpm tauri dev` never points the installed app's entry at `target/debug`.

- Linux desktops turn an entry off in different ways: deleting the file, or keeping it with `Hidden=true` or `X-GNOME-Autostart-enabled=false`. All three read as off, and turning the switch on writes a fresh file. On Windows, Task Manager turns it off with a flag under `Explorer\StartupApproved\Run`, which reads as off, and turning the switch on clears it.
- The entry runs the binary with `--autostart`. When "Keep playing in the tray" is on, that launch stays in the tray. The window starts hidden and setup reveals it at the end (see [The window](window.md)); a login launch into the tray ends setup without showing it, so it never flashes up first. A second launch while setup runs still shows it.
- A built tray icon only proves the library loaded, not that anything draws it: stock GNOME without the AppIndicator extension has no tray host, and at login the host may start after the app. So a launch into the tray waits up to ten seconds for a host to own `org.kde.StatusNotifierWatcher` on the session bus, and shows the window if none does. A desktop with only an older XEmbed tray gets the window too.
- Quitting from the tray before the window was ever shown closes the window first, so the window-state plugin's save on exit keeps the size and position from the last time it was on screen (see [The window](window.md)).
- The entry names the running binary, or the `$APPIMAGE` file for an AppImage. `APPIMAGE` only counts when the binary runs from inside `$APPDIR`, since a build started from another AppImage's environment inherits both. When an enabled entry names a binary that no longer exists, as after a reinstall to another folder, the next start rewrites it, on a thread of its own and with one read of the entry. A path that still works is left alone, since it may be a symlink or launcher chosen on purpose, and so is a bare name like `ymusic`, which the desktop finds through `PATH`.
- The Linux entry has `TryExec`, so after an uninstall the desktop skips it instead of failing at every login. On Windows nothing removes the `Run` value on uninstall yet. Windows installers are not released yet; when they are, the uninstaller should delete it.

**Cache** has its own section, described [below](#cache).

**Updates.** `update_check` reads GitHub's releases API with its own reqwest client, because the `Http` allowlist stays closed to everything but YouTube. It skips drafts and tags that aren't versions, skips prereleases unless opted in, and compares against the running version with semver. With "Check for updates" on, it runs once at startup, and a newer release shows a notice. The check also says how the update installs (`Update.install`):

- `in-app`: the build is a `.deb` (`YMUSIC_INSTALL_FLAVOR=deb`), `pkexec` is on the `PATH`, and the release has `ymusic_<version>_<arch>.deb` with its `.sig`, downloading from this repository's releases. The notice and the Updates row offer "Update and restart".
- `no-pkexec`: a `.deb` install on a desktop without polkit. The notice says to install the package from the release page, and links there.
- `manual`: anything else, such as `pnpm tauri dev` or a release without a signed package. The notice links to the release.

`update_check` keeps the package it found in `updates::Pending`, so `update_install` takes no URL from the page. It downloads the `.deb` and its signature, checks the signature against the public key in `updates.rs` with `minisign-verify`, puts those bytes in a memfd sealed against writes, and runs `pkexec /usr/bin/dpkg -i /dev/stdin` with the memfd as stdin. Nothing goes to disk, so nothing running as the user can swap the package between the check and the install. dpkg refuses a pipe on stdin, but a memfd is a regular file. pkexec exits 126 when the password prompt is dismissed and 127 when the user may not install, and both come back as a message on the button's row. After dpkg succeeds, a detached `sh` waits for this process to exit and starts `/usr/bin/ymusic`, and the app quits. Starting the new binary straight away would hand over to the old one through the single-instance plugin, just before it quits. Failures are logged with dpkg's output.

**About** shows the version, opens the log folder (`open_logs_folder`, from Rust so the webview needs no path permission), and links to the repository and its issues.

**Skip disliked songs** skips a disliked song when the queue moves on to it, but not one you pick. See [Interactions](interactions.md#liking-and-disliking).

## What is not a setting

Gapless playback. It is always on, and there is nothing to switch: see [Playback](playback.md).

## Cache

The Cache section has a row per cache, with how much it holds and a button to empty it, which is off when there is nothing to empty. The title carries the total on disk and Clear all. The clearing is in `caches.ts`, and the disk side in the `cache_info` and `cache_clear` commands.

| Row               | What it covers                                                                                              | Where                                    | Limit                                                                                            |
| ----------------- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Artwork           | Album art and thumbnails from YouTube, plus the webview's own caches on Linux                               | Disk, `<cache>/images`                   | 100 MB ([Artwork](artwork.md#disk-cache))                                                        |
| Pages and lists   | Browse pages, discographies, the account's library lists, searches, radio data and song years               | Memory, in the Query client              | 10 pages, 10 discographies, 500 song years; the rest until yMusic closes or the query is dropped |
| Playback          | Stream addresses, YouTube's analysed player script, and the engine's stream clients and signature timestamp | Memory, with the script in local storage | Addresses go after six hours unused, one script is kept                                          |
| Local file covers | Covers copied out of music files and folders                                                                | Disk, `<cache>/art`                      | None, but only covers in use are kept                                                            |

Disk caches show their size, Artwork's including the webview's. Pages and lists shows a count, because the browser has no way to measure its memory. The count is what clearing would drop, so pages and lists on screen are left out. Playback shows the player script's size, or a count when it only holds stream addresses.

- Clearing Pages and lists drops every query nothing shows or follows, so a playlist the queue is still following stays. One still loading is left to finish. A query that isn't a page, such as a stream address, says so with `meta: { page: false }` where it is declared. Library lists on screen are fetched again at once and stay up until the new ones arrive.
- Clearing Playback leaves the song playing alone. A song still resolving starts over, and the next one resolves from scratch, which helps when songs stop starting. The engine also asks for the player script again every 12 hours by itself.
- Local file covers has Rebuild instead of Clear. It rescans, writing every cover again in place (see [Library](library.md#cover-art)). If that fails, the row says why.
- Clear all empties the first three. It leaves local file covers alone, because they come from your own files and only a scan writes them. If one cache fails to clear, the others still do, and the error shows under the title.

Sign-in, settings, the saved queue, ratings, recently played and search history are not caches and are never touched. Neither is the library's index of songs.

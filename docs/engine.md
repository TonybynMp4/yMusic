# The data engine

`youtubei.js` runs in a **Web Worker**, so InnerTube parsing and BotGuard work stay off the UI thread. The worker is exposed over **Comlink**, which keeps the engine's TypeScript type across the boundary. Engine methods take and return only structured-cloneable values (ids, strings, `Track`s, leases). A youtubei.js continuation is a closure, so it stays in the worker under a handle.

- **CORS.** InnerTube rejects browser-origin requests. The worker has no Tauri IPC, so its `fetch` is serialised to the main thread, which hands it to the `http_fetch` command (`src-tauri/src/http.rs`) to make in Rust. One reqwest client serves every request for the whole run, so connections and TLS sessions are reused, and it speaks HTTP/2 with gzip and brotli. It only reaches YouTube's hosts, redirects included. Request and response each cross the IPC as one buffer: a little-endian `u32` length, the JSON head, then the raw body. Signed out, an in-memory cookie jar returns the visitor cookies YouTube sets.
- **Stream resolution.** One player client after another, `WEB_REMIX` first when signed in; see `playback.md`.
- **The player script.** Parsing YouTube's player script leaves about 200 MB resident in the worker that does it, so the engine worker asks the main thread instead, which runs the parse in a short-lived worker and keeps the result in `localStorage`. See `playback.md`.
- **PO tokens.** Google's BotGuard VM mints them, and it needs a real DOM and `eval`. The worker has no DOM, and the app page has a strict CSP and IPC next to Google's code. So BotGuard runs in a hidden iframe on its own `botguard:` scheme, served by Rust with a CSP that allows eval and nothing else, reached only over a MessagePort. Tauri's init scripts, which carry the IPC key, reach the main frame only, and the frame checks this on every load.
- BotGuard's challenge is bound to the `Origin` it was requested from. None and `tauri://localhost` pass; YouTube's own origins and the dev server's are refused, so those requests go out with none.

## Reporting plays

Signed in, the engine tells YouTube what plays, the way YouTube Music's web player does, so songs land in the account's history, count towards recommendations and can feed "Resume" on other devices. Signed out, `played` returns null and nothing is sent. Local files are never reported.

### The requests

Reporting a play is three kinds of request, and none of them touches the audio. They go out from the engine worker through `http_fetch`, like every other engine request.

1. **The tracking URLs** (`getPlaybackTracking` in `packages/youtube/src/history.ts`). When the song first plays, the engine makes a signed-in InnerTube `/player` call for the video id on the `YTMUSIC` client (`WEB_REMIX`), and keeps only `playbackTracking.videostatsPlaybackUrl` and `videostatsWatchtimeUrl` from the answer. These URLs come signed for that video and that account. The stream itself came from a different, anonymous `/player` call (see [Playback](playback.md)), which is why this second call exists. Without the player script's signature timestamp YouTube answers "unplayable" and leaves the URLs out, so the call borrows the timestamp from the player client, which has the script loaded anyway (`fetchSignatureTimestamp` reads it from the script with a pattern otherwise).
2. **The playback ping** (`playbackPing`). One GET to the playback URL as soon as the URLs arrive. This is the history entry.
3. **Watch-time pings** (`watchtimePing`). GETs to the watch-time URL every ten seconds for the first three, every forty after, on every pause, and a final one when the song ends, is skipped or the window closes.

Every ping is the URL YouTube gave plus these parameters (`statsUrl`):

| Parameter   | Value                                                                                                     |
| ----------- | --------------------------------------------------------------------------------------------------------- |
| `ver`       | `2`                                                                                                       |
| `c`, `cver` | The client name and version, `WEB_REMIX` and its version, as on the `/player` call                        |
| `cpn`       | A random 16-character nonce made once per play (`newCpn`), shared by every ping about it                  |
| `list`      | The playlist the song plays from, bare (no `VL`), when it has one                                         |
| `rt`        | Seconds since the play started                                                                            |
| `st`, `et`  | Watch time only: the start and end of each stretch heard since the last ping, comma-separated, in seconds |
| `cmt`       | Watch time only: the position, in seconds                                                                 |
| `state`     | Watch time only: `playing` or `paused`                                                                    |
| `final`     | `1` on the last watch-time ping                                                                           |

The engine sends the pings itself rather than through youtubei.js, which signs only InnerTube calls and would send them anonymous. Each goes out with the session cookie, to `music.youtube.com` rather than the `s.youtube.com` host the URLs name, as the web player does (`#stats` in `engine.ts`).

A song playing from a playlist names it with `list`, on the pings and on the `/player` call they come from. Without it the account takes the song as playing on its own and makes its queue that one song, replacing the playlist the queue was shared as.

### Who decides what is reported

`useWatchHistory` in the app drives all of this from mpv's state. A play starts at the song's first moment playing, not when it is queued or loading. The stretches heard come from mpv's position updates: steady updates extend a stretch, and a jump or a pause starts a new one (`Listened` in `packages/core`), so a seek does not count the part skipped.

The hook takes the queue's track id and nothing else. It never sees the stream lease, so it cannot tell where the audio comes from. The video id in every request above is `videoIdFromTrackId(trackId)`: a `yt:` id reports as that video, and a `local:` id reports nothing.

### Playing YouTube songs from local files

The plan is for YouTube's queue, radio and recommendations to keep driving playback while a linked file on disk supplies the audio ("Linking local files to YouTube tracks" in [PLAN.md](../PLAN.md)). The reporting above already works for that, provided whoever builds it keeps to these rules:

- **Swap the stream, not the track.** Do the override where the track becomes a stream lease (`resolveTrack`, or `library_resolve` for the file), and leave the queue holding the `yt:` track. Then `useWatchHistory` sees a `yt:` id and reports it, with watch time from mpv's position as usual. Replacing the queue item with the `local:` track would silently stop the reports.
- **Keep the playlist.** `playlistOf` looks the track id up in the queue's source, so the same `yt:` id keeps `list` on the pings.
- **Nothing else changes.** The pings carry only the video id, the nonce and timings. YouTube gets no byte count and no reference to the googlevideo request, so a play whose audio came from disk sends exactly what a streamed one sends.
- **Check it once against an account.** Streamed plays have been checked against a real history. A play that never fetched from googlevideo can't be checked until the override exists. If YouTube turns out to drop such plays, the fallback is to fetch the stream's first range anyway and throw it away.

A song queued as a local file (a `local:` id, from the Local files page or a folder) is the other direction. Reporting it as its linked YouTube song would mean `useWatchHistory` mapping a `local:` id to a video id through the links table before step 1. Only exact and manual links should report: a matched link below certain is a guess, and a wrong guess writes the wrong song into someone's history.

Whatever reaches YouTube, every song also goes into the listening history on this device. That is a separate hook writing to a separate database ([Recap](recap.md)).

## Search history

YouTube Music shows the account's recent searches when its search box opens. They come from `/music/get_search_suggestions` with an empty `input`: the answer is a suggestions section of `historySuggestionRenderer`s, each with its query and a `feedbackEndpoint` token. Removing one posts that token to `/feedback` as `feedbackTokens`, as the web player's remove button does. Both go out on the signed-in `WEB_REMIX` client. There is no request that adds a search: YouTube records any search made signed in, which is why the app searches signed out while you type (see [Settings](settings.md)). Signed out the engine returns an empty list without asking. The setting that decides whether this list or one on the device is shown is in [Settings](settings.md).

## Resume

YouTube Music keeps each account's queue on its servers, and that server queue is what "Resume" on another device picks up. It is separate from history: plays reported as above land in history without moving the queue.

- **Reading it.** At launch, or on signing in, and only when nothing is queued yet, `useResume` asks for it with a `/next` of type `WATCH_NEXT_TYPE_GET_QUEUE`, as YouTube Music's web player does. The answer is an ordinary up-next panel with the song that was playing marked `selected`. The queue goes into the player bar paused on that song: mpv loads it with `pause` already set, so nothing plays until you press play.
- **Writing it.** Once a YouTube song is playing, `useShareQueue` makes it the account's queue with a `/next` carrying `enablePersistentPlaylistPanel`. If the song came from a playlist (or from a resumed queue that had one), the call names that playlist, so the queue elsewhere is the playlist from this song on. Otherwise it is the song's radio. A queue waiting paused is not shared until it plays, so opening yMusic never replaces what another device left.
- **Premium.** The web player only restores the server queue for subscribers (`IS_SUBSCRIBER`). yMusic asks regardless; a free account may get nothing back.

## The queue across restarts

The queue, the song in it and the position are saved on this device, and come back at launch paused, the way a resumed queue does. Two files sit beside `settings.json`, written by `src-tauri/src/queue.rs`:

- `queue.json` holds the queue (its items, the playing order, the current song, shuffle and repeat), the YouTube playlist it was started from and which songs came from it (a song added to the queue since is shared on its own), what it plays from for "Playing from" and the device it came from (see [playback](playback.md)), and what this device last wrote to the account's server queue: the account, the song, and the playlist it named, or none for a radio. Rust stores it as the frontend sends it, and `SavedQueue` in `packages/ipc` parses it on the way back, so a file that fails the schema reads as nothing saved. `useSavedQueue` writes it half a second after the queue last changed, so a playlist arriving page by page is written once. A queue that has run out saves as nothing.
- `queue-position.json` holds the playing song's id and how far into it playback was. It is a separate file because it changes far more often than the queue, which can be a whole playlist. The frontend writes it on pause and every ten seconds while playing. On exit Rust writes it again from mpv's own `time-pos`, because by then the webview may be gone.

**At launch.** `useResume` waits until the saved session has been tried, then reads the saved queue and, signed in, the server queue. If the server queue's selected song and playlist are still what this device wrote (`isSharedQueue`), nothing has played elsewhere since, and the saved queue comes back exactly, position included. If they differ, another device has moved on, and the server queue wins, as Resume always has. Signed in but offline, signed out, or with an empty server queue (a free account may get nothing back), the saved queue comes back unchecked. A saved record from another account counts as differing.

**Starting part way in.** The saved position only applies when it names the queue's current song. `player_load` takes a `startMs`, which becomes mpv's per-file `start` option, so the song opens paused at that point rather than playing from the top and seeking. A 403 retry before the song plays starts at the same point.

Nothing is saved until the launch has decided what to bring back, or the empty queue at startup would write over the saved one. Suggestions are not saved: autoplay asks for them again. A playlist still loading its later pages at quit comes back with the pages it had.

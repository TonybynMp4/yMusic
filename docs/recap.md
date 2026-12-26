# Recap and the listening history

The app keeps two records of what you play. YouTube keeps one on the account, and the app feeds it the way YouTube Music's web player does ([Reporting plays](engine.md)). The app also keeps its own on this device, and the Recap page reads that one.

## Why a second record

The account's history only sees YouTube songs. It stops while watch history is paused, and only YouTube can read it back, once a year, as its own Recap. A local file never reaches it. The history on this device counts both kinds of song, and Recap can sum it up for any stretch of time.

## What reaches YouTube

The account's history is fed by `useWatchHistory`, keyed by the queue's track id: a `yt:` song is reported, a `local:` file is not. Where the audio came from does not enter into it, so a YouTube song played from a linked local copy still reports as that YouTube song. [Reporting plays](engine.md#reporting-plays) has the requests and the rules an override has to keep to. `plays.test.ts` checks both halves: a `yt:` id reports, a `local:` id doesn't.

## Recording a listen

`useListenLog` runs beside `useWatchHistory` in `usePlayer`. A play starts at the song's first moment playing. It ends when another song takes over, the queue ends, or the window closes. The hook sends `history_record` with the song, when the play started, and the time heard so far: every ten seconds, on a pause, and at the end. Rust keeps one row per play (one start time and song) and raises its time, so quitting from the tray or a crash loses ten seconds at most. The time heard comes from `Listened` in `@ymusic/core`, the same tracker YouTube's watch-time reports use, so seeks and pauses don't add to it. A play with nothing heard is dropped.

Rust decides whether a play counts as a listen when it stores it (`history::counts`). The rule is a scrobbler's: half the song or four minutes, whichever comes first. A song shorter than a minute needs thirty seconds, and one shorter than thirty seconds needs nine tenths of it. With no known length, thirty seconds. YouTube search results have no length, so the hook fills it in from the player. Every play is kept, with the answer in `counted`. A skip adds its time to the minutes listened, but not to plays or the top lists. Keeping skips costs little (under 12 MB over five years at 500 songs a day), and one never stored could not be brought back for a "most skipped" list or a different rule.

The **Listening history on this device** setting turns recording off. A play already under way is still saved to its end, as with Pause watch history, and the setting says so.

**Clear listening history** deletes every row and leaves nothing readable on disk: `secure_delete` overwrites the rows, and the write-ahead log is emptied. The button needs a second click within four seconds. The page keeps saving the song playing at that moment, so Rust remembers when the history was cleared and drops any play that started before. Recap starts again from the next song. The rows go in one transaction, so a clear that fails on the way keeps them all, and Settings shows the error.

## The database

The history lives in `userdata.sqlite3` in the app data directory, apart from `library.sqlite3`. The library index is a cache that drops and rescans on a schema change. The history can't be rebuilt, so it migrates instead. `history/schema.rs` holds an ordered list of SQL migrations, and `PRAGMA user_version` counts how many have run. A change is a new entry at the end, and released entries are never edited.

A file that is damaged, read-only or from a newer build is refused and left as it is. The app then runs on an in-memory stand-in, lost on quit. `history_saved` tells the page, so Recap says the saved history is missing, and Settings disables the clear button, since it could only empty the stand-in, and the Takeout import, since its plays would be lost on quit.

`userdata.sqlite3` is the user-data database PLAN.md called for: the data a rescan can't rebuild. Links, download records and the like join it as later entries in the same migration list, which moves out of `history/` when the second user of it arrives.

The migrations are a dozen lines, written by hand rather than with `rusqlite_migration`. That crate pins one rusqlite minor version per release, and the app already moved rusqlite twice.

Six tables (through migration 5):

- `listens` has one row per play: the song, when it started, the time heard, the UTC offset at the time, whether it counted, and an optional `import_id` for imported batches.
- `songs` has the track id, title, album, length, `kind` (`song`, `video`, or `local`), `version_of` for another version of a known song, and `version_by`, which says who decided that: `rule`, `youtube`, `user` or `model` for a link, `none` for a song kept separate, and `reviewed` for one confirmed as it is. `none` stops other songs linking to it too. A `reviewed` song can still have versions of its own. Plays point at its row number, so the track id is stored once.
- `imports` records each imported batch (service, timestamp, file name) so an import can be undone cleanly.
- `albums` has the title, YouTube's browse id if any, the artist and the cover.
- `artists` has the name and, if any, the channel id and the picture's URL.
- `song_artists` links each song to its artists, in order.

Times are stored in whole seconds. The rest of the app counts in milliseconds, and `history/mod.rs` converts on the way in and out. Whether a play counts is decided before rounding.

Two artists are the same one when their channel ids match, or their names (case ignored) when there is no channel. Albums match on browse id, or on title and first artist for local files. Unique indexes on those keys enforce it.

An artist or album heard both on YouTube and from local files is one row, whichever came first. The local copy has no YouTube id, so it is matched by name (by title and artist for an album), and the row gets the id once YouTube supplies it. If two channels share a name, the local files stay apart from both.

A cover is one URL, the largest, and it belongs to the album. `songs.cover` is only filled for a song with no album, such as a music video. The images themselves live in the image cache and the local art cache, not here.

Each play updates the rows it touches, so a title fixed on YouTube shows fixed. Some YouTube lists leave a song's album out, and in that case the album already known stays.

The length is kept because a song played from Recap goes back in the queue with it.

## The Recap page

Recap opens from the account menu, as on YouTube Music, signed in or not: it reads only this device's history. Its chips pick the last 7 days, the last 30 (the default), each calendar year since the first listen, or all time. `recap.ts` turns the chip into a range in local time. Rust buckets days and hours by the UTC offset saved with each play. That keeps a song heard at 8 in the morning at 8, across daylight saving and travel.

`history_recap` returns, for the range:

- Minutes listened, plays, and how many songs and artists were played.
- The top ten songs, artists and albums, ranked by plays, then by time. An artist's picture comes from their YouTube Music page (see [Artist pictures](#artist-pictures)).

The page is a grid of cards: the top song, which plays from its cover or its Play button, beside the top artist, then the totals, the chart, the top songs beside the top artists, and the top albums. It lays out by its own width through container queries rather than the window's, since the sidebar takes part of it. Clicking a top song plays the top songs from it. Artists and albums with a YouTube id open their page.

The top song's card glows in its cover's colour from one corner. `coverColor.ts` draws the cover onto an 8 by 8 canvas, averages the pixels weighted by how vivid each is, then lifts the result to a set brightness so a mostly dark cover still shows its hue. Black and white art glows grey. The glow fades in once the colour is read. The canvas can read the pixels because the `img` scheme answers any origin. A blurred copy of the cover was used before, but WebKit drew it with vertical streaks. A light grain over the gradient hides its 8-bit colour steps. It sits inside the layer that fades in: beside it, WebKit ignored the grain's blend mode during the fade, and the card darkened in one step at the end.

While a period not read yet loads, the cards turn into skeletons of their shape and the picked chip shows a spinner, once the read has taken 150 ms. Most reads take a few milliseconds, so this rarely shows. A period with nothing heard says so and still shows the chart, whose own timeframe may have plays.

### Artist pictures

A play doesn't come with a picture of the artist, and an imported one has no cover either. So when Recap shows an artist with a channel id and no saved picture, it reads their artist page and `history_set_artist_picture` keeps the URL in `artists.picture`. That is one request per artist, for the ones in the top list only. It goes out through the client with no cookie, so YouTube sees which artists were asked for but not the account. The setting's description says so.

A saved picture is not refreshed. An artist only heard from local files, or whose page has no picture, gets the cover of their most played song, and an icon when there is none. A page that couldn't be read is asked for again the next time Recap opens.

### Songs with no cover

An imported song has no album, cover or length, because Takeout has none. Recap would play it that way, and the play would save nothing new. So when the current song is a YouTube one without a cover, `useTrackDetails` asks YouTube for it, without the account, and puts the answer in the queue. The history then saves the album with the play, and every earlier play of that song counts for the album too. A song not played again stays without one, so Top albums leaves out much of a fresh import.

### The chart

The chart has its own timeframe, apart from the page's chips: the last week or 30 days a bar a day, the last twelve months a bar a month, or all time a bar a month, or a year once that is more than two years (`chartBars` in `recap.ts`). Past twelve months only Januaries, labelled with their year, and Julys get a label, since a narrow chart drops labels that would overlap and must keep the year. In a chart of twelve months, February stays blank to leave the year room. It reads that range with `history_chart` under its own query key, with the `bucket` the bars need: `day` or `month`. That is a read of its own, so neither the page nor the chart pays for what only the other shows. Rust adds the time up into those, in the time zone each play was heard in, and returns only the buckets with something heard, each by its first day. `chartBars` fills in the empty ones and the labels. All time is always read by month, and `chartBars` adds the months up into years when the first is more than two years back. While the chart has nothing to draw yet it shows a skeleton, and a range with nothing heard says so. It switches between that and the hours of the day, and between bars and an area. Its controls are kept by the page, above anything that changes with the period, so picking another period leaves them as they were. They are not saved across restarts.

It is shadcn's chart component, on Recharts. Recharts is about a quarter of the app's script, and only this page uses it, so `App.tsx` loads the page when it is first opened. Its y axis steps by 1, 2 or 5 times a power of ten, in minutes or past ten hours in hours (`axisFor`), and hovering shows the exact time and date or hour. Bars and areas animate in, except with reduced motion. Each set of options is a radio group: one Tab stop, with the arrow keys, Home and End moving the choice.

The query adds the range's plays up per song once, into a temporary table, and builds every total and top list from that. Titles, artists and covers are only looked up for the songs that make a list. Reading the plays again for each list took about 14 times as long on a year of 500 songs a day.

### One song, several ids

YouTube Music has one id for a song, another for its official video, and often separate Topic ids for single, EP, album, and reissue releases; a local copy has its own id too. Plays are stored under the id that played. The first time a song is heard, `link_version` looks for one already known with the same main artist and an agreeing title key, and stores the link in `songs.version_of` with `version_by = 'rule'`. It is done once per song and never worked out again. Recap adds the plays of every version to the canonical song they link to, which supplies the title, cover, and album. `prefer_album_version` promotes a song with an album (or an official `kind = 'song'` over a video with no album) to canonical while preserving link reasons. It leaves alone the links confirmed in Match songs (`user` and `model`) and "keep separate" rows, and a local file never takes over from an official song.

`history/title.rs` generates a set of normalized keys per title and matches two titles when any key agrees. It strips case, upload labels like "(Official Video)", "[4K]", or trailing " - Lyric Video", guest credits ("feat."), multi-artist leading segments ("benny blanco, Marshmello & Vance Joy - You"), trailing "/ Artist", tight "ARTIST-title" prefixes, and quoted titles ("YOASOBI「ラブレター」Official Music Video"). Kept brackets compare as sorted words ("(2022 - Remaster)" equals "(2022 Remaster)"), two-script titles ("群青 - Gunjō") emit one key per script while keeping dropped-side brackets, two titles that both have two scripts must agree in both, leading native-script prefixes before Latin titles ("거미줄 VENOM") keep non-Latin brackets and native version markers ("(라이브)", "日本語版") intact, Latin accents fold without disturbing non-Latin phonemic marks (Japanese dakuten and Devanagari vowel signs stay distinct), "&" folds to "and", "ver." to "version", and punctuation outside brackets is ignored. A song more than 30 seconds longer than its video is treated as another cut and kept apart; videos may run longer for an intro or outro.

YouTube links a song and video itself as the `counterpart` of a row in the up-next panel, but only for signed-in accounts. Signed out, no reply carries the link, so the rule cannot depend on it. When a queued track came from such a row, `radioFrom` keeps the other id as `Track.counterpart`, and the play sends it along. `link_counterpart` then joins the two groups with `version_by = 'youtube'` if the counterpart has been heard, unless either side carries a link confirmed in Match songs (`'user'` or `'model'`) or a `'none'` ("keep separate") choice.

### Importing Google Takeout history

Settings > Privacy includes **Import listening history** for Google Takeout YouTube Music exports (`.json` or `.zip`), along with step-by-step export instructions. `history/takeout.rs` reads both formats with a 256 MB uncompressed byte cap and a streaming JSON array visitor so large archives do not materialize plain YouTube entries in memory; ZIP fallback skips non-watch files such as `search-history.json`. If a ZIP has several candidates, the one with the most YouTube Music plays wins, out of the first eight. They share the one 256 MB, since entries in a ZIP can point at the same data.

A file can also hold at most two million plays, and a ZIP at most 50,000 entries, checked before its index is read. Titles and names are cut at 512 characters. An entry dated before 2005 or more than a day ahead counts as removed, because one play in the year 1 would give Recap two thousand years to list. A channel id that is not `UC` and 22 more characters is ignored, and the artist goes by name.

`history/title_index.rs` keeps the titles worked out so far for each artist, so an import compares a new song only with those that share a key. Reading every title of the artist again for each song kept the history locked for minutes when one artist had thousands.

Choosing a file (`history_pick_takeout`) keeps its parsed plays in Rust and gives the webview a token for them, so the webview never supplies a path and the file is parsed once. Rust holds one preview at a time. `history_import_takeout` spends the token only when the import succeeds, so a failed one can be tried again. Cancel (`history_discard_takeout_preview`), leaving Settings, choosing another file and clearing the history all drop it. An import looks its token up only once it holds the database, so one that waited for a clear writes nothing.

Because Takeout entries carry no duration or listen time, each imported play estimates its length from the stored duration if known or 180 seconds otherwise, clamped by the gap to the next play. Takeout can list one play twice, so repeats of a song at the same second are dropped before the gaps are worked out. Otherwise the zero-second gap between the two would make the play look skipped. Native plays recorded by yMusic within two minutes for the same canonical song always win. Channels ending in " - Topic" (and localized equivalents) are marked `kind = 'song'` so they do not clutter the unmatched video queue. Recap notes when a range includes imported plays.

Takeout appears to list a song at most once per UTC day: a real export covering years of YouTube Music plays had no song twice in a day. An imported play count is therefore the number of days a song was played, and one played on repeat ranks lower than in YouTube's own Recap. The missing plays can't be recovered, so Recap's note says that repeats are missing.

An import never renames an artist that is already known. The file is older than what the app heard itself, and undoing could not bring the name back.

Undo needs a second click within four seconds. It removes the import's listens, and the songs they were for that have no other plays. If one of those was the main song of a group, a surviving version takes its place. The exception is a main song that a surviving version was linked to in Match songs: it stays, even with no plays, because that link was the listener's choice.

### Match songs review and optional local model

Recap's **Match songs** button (backed by a fast `history_unmatched_count` query) opens a review dialog (`MatchReview.tsx` and `apps/desktop/src/match/`) listing unlinked videos and local files alongside grouped existing links. Nothing merges silently: every link requires explicit confirmation, and "Keep separate" sets `version_by = 'none'` so automatic linkers respect the choice. "Keep & update info", shown when YouTube returns the same track, takes its details from YouTube and sets `reviewed`. Both leave the list, but only the songs kept separate count for "Restore". Confirming the model's own suggestion stores `model`, and any other confirmed link stores `user`.

Each unmatched item searches YouTube Music signed out (`Songs` first, with automatic fallback to `Videos` when Songs has no clear match and a manual `Songs | Videos` toggle). Signed-in users can also prioritize relevant Liked and Library songs in the display list (guarded by query-token relevance so unrelated genre filler stays down) and audition candidates with 25-second inline audio previews at their configured quality and volume without touching the player queue. Fetching source duration via `/next` stays signed out by default; signed-in counterpart lookup is opt-in, explained beside its switch, and remembered as the `matchWithAccount` setting.

Batch lookups run up to four searches in parallel and space out their starts by 300 ms past the first ten items. HTTP 429 or 403 from any request, including the track details and the Videos fallback, stops the batch with a "try again later" notice. The notice gives no time, because youtubei.js passes on the status code but not YouTube's `Retry-After` header. Three failures in a row stop it too. The next batch tries failed rows again, after the ones not searched yet. A row linked or kept separate while the batch runs is skipped.

Stop, and closing the dialog, cancel the searches in flight. A row goes back to the results it had, or to unsearched if it had none, and a late answer never reaches the model. A preview stops when the main player starts, for example from a media key. Liked Music only counts as loaded once every page is in: a load cut short is thrown away, and one that failed part way shows what it has with a Retry.

Suggestions run through `apps/desktop/src-tauri/src/matcher/` in three stages:

1. YouTube's `/next` counterpart id (`youtube`), when available.
2. Deterministic artist, title, and duration rules (`rule`), with exact title matches strictly beating single-character uploader typos (`typo`, 0.85 confidence). A typo is one letter in one word of at least five letters, never a digit, a Roman numeral (up to XX) or a version word, and the lengths must be within five seconds. Titles with a kept bracket have to match exactly. So "Side A" is not "Side B". Artist names compare folded and without spaces ("AC/DC" is "ACDC"), and the model also gets to judge names where one contains the other as whole words. A song's own artist can upload a video of any length over it, such as a short film, when the title matches exactly. Anyone else's upload may run 90 seconds over at most. Ties prefer non-Single/non-EP albums over explicit Single/EP or albumless entries, then Liked/Library status.
3. An optional on-device neural fallback: `mizchi/laya-multilingual-onnx` (fp16 ONNX, ~681 MB), downloaded on opt-in from a pinned Hugging Face commit SHA with streaming size and SHA-256 verification. Only Hugging Face and its CDN (`huggingface.co`, `hf.co` and their subdomains) are followed, over HTTPS, and a download under 1 MB in a minute is given up on. The files are checked against their digests again before the first load of each run, and a model that fails has to be downloaded again. Without a cache folder of the app's own there is no model at all, since anyone on the computer can write to a shared temporary folder. Cancel works at every step, up to the last file's check. Removing the model cancels a download first and waits for it to stop, and deletes only the files the app downloaded. A folder set with `YMUSIC_MATCHER_MODEL_DIR` is never written to or deleted. The ~1.4 GB ONNX session unloads when the dialog closes, or once five minutes pass without a pick. ONNX Runtime's environment stays, because a process can only create one. One task does the waiting, and waits again for whatever is left if a pick came in meanwhile.

A pick reads at most 50 candidates, 16 artists each, and 512 characters of any text.

The shipped matcher uses Laya's pairwise binary `noul` head (`qtype = 2`, 0.65 confidence floor) over the top six candidates in search relevance order, after artist-compatibility and duration pre-guards (a Latin name only stands for an artist in another script when the titles agree, or when the lengths are within ten seconds), rather than the listwise `choice` mode explored earlier in `PLAN.md`. In live Match songs searches with reuploader channels and six candidates, zero-shot listwise `choice` suffered from letter-binding failures and preferred low-confidence wrong picks (~38%) over `none`; pairwise `noul` scores each candidate independently and stays quiet below 0.65, leaving ambiguous items for manual choice.

The history commands run off the main thread, so a long read or a clear never freezes the window. The end of a play invalidates the `recap` and `match-review-count` queries, so an open Recap page and its Match songs button pick up the song that just ended.

## Not built yet

- Scrobbling to Last.fm or ListenBrainz. The `listens` rows already hold what both need.
- Importing Spotify's Extended Streaming History (see [PLAN.md](../PLAN.md)).
- Reporting a linked local file to YouTube, once links exist.
- Syncing the history between devices, which goes with the sync service in [PLAN.md](../PLAN.md).

# Recap and the listening history

The app keeps two records of what you play. YouTube keeps one on the account, and the app feeds it the way YouTube Music's web player does ([Reporting plays](engine.md)). The app also keeps its own on this device, and the Recap page reads that one.

## Why a second record

The account's history only sees YouTube songs. It stops while watch history is paused, and only YouTube can read it back, once a year, as its own Recap. A local file never reaches it. The history on this device counts both kinds of song, and Recap can sum it up for any stretch of time.

## What reaches YouTube

The account's history is fed by `useWatchHistory`, keyed by the queue's track id: a `yt:` song is reported, a `local:` file is not. Where the audio came from does not enter into it, so a YouTube song played from a linked local copy still reports as that YouTube song. [Reporting plays](engine.md#reporting-plays) has the requests and the rules an override has to keep to. `plays.test.ts` checks both halves: a `yt:` id reports, a `local:` id doesn't.

## Recording a listen

`useListenLog` runs beside `useWatchHistory` in `usePlayer`. A play starts at the song's first moment playing. It ends when another song takes over, the same song is picked again, the queue ends, or the window closes. Seeking back to the start, as Previous does, stays the same play. The hook sends `history_record` with the song, when the play started, and the time heard so far: every ten seconds, on a pause, and at the end. Rust keeps one row per play (one start time and song) and raises its time, so quitting from the tray or a crash loses ten seconds at most. The time heard comes from `Listened` in `@ymusic/core`, the same tracker YouTube's watch-time reports use, so seeks and pauses don't add to it. A play with nothing heard is dropped.

Rust decides whether a play counts as a listen when it stores it (`history::counts`). The rule is a scrobbler's: half the song or four minutes, whichever comes first. A song shorter than a minute needs thirty seconds, and one shorter than thirty seconds needs nine tenths of it. With no known length, thirty seconds. YouTube search results have no length, so the hook fills it in from the player. Every play is kept, with the answer in `counted`. A skip adds its time to the minutes listened, but not to plays or the top lists. Keeping skips costs little (under 12 MB over five years at 500 songs a day), and one never stored could not be brought back for a "most skipped" list or a different rule.

The **Listening history on this device** setting turns recording off. A play already under way is still saved to its end, as with Pause watch history, and the setting says so.

**Clear listening history** deletes every row and leaves nothing readable on disk: `secure_delete` overwrites the rows, and the write-ahead log is emptied. The button needs a second click within four seconds. The page keeps saving the song playing at that moment, so Rust remembers when the history was cleared and drops any play that started before. Recap starts again from the next song. The rows go in one transaction, so a clear that fails on the way keeps them all, and Settings shows the error.

## The database

The history lives in `userdata.sqlite3` in the app data directory, apart from `library.sqlite3`. The library index is a cache that drops and rescans on a schema change. The history can't be rebuilt, so it migrates instead. `history/schema.rs` holds an ordered list of SQL migrations, and `PRAGMA user_version` counts how many have run. A change is a new entry at the end, and released entries are never edited.

A file that is damaged, read-only or from a newer build is refused and left as it is. The app then runs on an in-memory stand-in, lost on quit. `history_saved` tells the page, so Recap says the saved history is missing, and Settings disables the clear button, since it could only empty the stand-in.

`userdata.sqlite3` is the user-data database PLAN.md called for: the data a rescan can't rebuild. Links, download records and the like join it as later entries in the same migration list, which moves out of `history/` when the second user of it arrives.

The migrations are a dozen lines, written by hand rather than with `rusqlite_migration`. That crate pins one rusqlite minor version per release, and the app already moved rusqlite twice.

Five tables:

- `listens` has one row per play: the song, when it started, the time heard, the UTC offset at the time, and whether it counted.
- `songs` has the track id, title, album, length and, for another version of a known song, the link to it. Plays point at its row number, so the track id is stored once.
- `albums` has the title, YouTube's browse id if any, the artist and the cover.
- `artists` has the name and, if any, the channel id.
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
- The top ten songs, artists and albums, ranked by plays, then by time. An artist's picture is the art of their most played song, since the history has no artist images.

The page is a grid of cards: the top song, which plays from its cover or its Play button, beside the top artist, then the totals, the chart, the top songs beside the top artists, and the top albums. It lays out by its own width through container queries rather than the window's, since the sidebar takes part of it. Clicking a top song plays the top songs from it. Artists and albums with a YouTube id open their page.

The top song's card glows in its cover's colour from one corner. `coverColor.ts` draws the cover onto an 8 by 8 canvas, averages the pixels weighted by how vivid each is, then lifts the result to a set brightness so a mostly dark cover still shows its hue. Black and white art glows grey. The glow fades in once the colour is read. The canvas can read the pixels because the `img` scheme answers any origin. A blurred copy of the cover was used before, but WebKit drew it with vertical streaks. A light grain over the gradient hides its 8-bit colour steps. It sits inside the layer that fades in: beside it, WebKit ignored the grain's blend mode during the fade, and the card darkened in one step at the end.

While a period not read yet loads, the cards turn into skeletons of their shape and the picked chip shows a spinner, once the read has taken 150 ms. Most reads take a few milliseconds, so this rarely shows. A period with nothing heard says so and still shows the chart, whose own timeframe may have plays.

### The chart

The chart has its own timeframe, apart from the page's chips: the last week or 30 days a bar a day, the last twelve months a bar a month, or all time a bar a month, or a year once that is more than two years (`chartBars` in `recap.ts`). Past twelve months only Januaries, labelled with their year, and Julys get a label, since a narrow chart drops labels that would overlap and must keep the year. In a chart of twelve months, February stays blank to leave the year room. It reads that range with `history_chart` under its own query key, with the `bucket` the bars need: `day` or `month`. That is a read of its own, so neither the page nor the chart pays for what only the other shows. Rust adds the time up into those, in the time zone each play was heard in, and returns only the buckets with something heard, each by its first day. `chartBars` fills in the empty ones and the labels. All time is always read by month, and `chartBars` adds the months up into years when the first is more than two years back. While the chart has nothing to draw yet it shows a skeleton, and a range with nothing heard says so. It switches between that and the hours of the day, and between bars and an area. Its controls are kept by the page, above anything that changes with the period, so picking another period leaves them as they were. They are not saved across restarts.

It is shadcn's chart component, on Recharts. Recharts is about a quarter of the app's script, and only this page uses it, so `App.tsx` loads the page when it is first opened. Its y axis steps by 1, 2 or 5 times a power of ten, in minutes or past ten hours in hours (`axisFor`), and hovering shows the exact time and date or hour. Bars and areas animate in, except with reduced motion. Each set of options is a radio group: one Tab stop, with the arrow keys, Home and End moving the choice.

The query adds the range's plays up per song once, into a temporary table, and builds every total and top list from that. Titles, artists and covers are only looked up for the songs that make a list. Reading the plays again for each list took about 14 times as long on a year of 500 songs a day.

### One song, several ids

YouTube Music has one id for a song and another for its official video, and a local copy has its own. Plays are stored under the id that played. The first time a song is heard, `link_version` looks for one already known with the same title and main artist, and stores the link in `songs.version_of`. It is done once per song and never worked out again. Recap adds the plays of every version to the song they link to, which supplies the title, cover and album. That is the version with an album, whichever was heard first.

`history/title.rs` compares titles without case, the artist in front ("Daft Punk - "), guest credits ("feat.") and labels such as "(Official Video)" or "(Audio)". Anything else in brackets names another recording and keeps it apart: "(Live)", "(Remix)", "(2022 Remaster)". Of 211 official videos by 30 artists, checked in December 2026, 171 matched a song this way, and most of the rest were live versions, remixes and covers. The rule misses a title written differently on the two, such as "群青 - Gunjō" and "群青". It also adds up two recordings whose titles differ only by the guest, or not at all, such as an "Intro" on two albums.

YouTube links the two itself, as the `counterpart` of a row in the up-next panel, but only for signed-in accounts. Signed out, no reply carries the link, so the rule can't depend on it. When a queued track came from such a row, `radioFrom` keeps the other id as `Track.counterpart`, and the play sends it along. `link_counterpart` then joins the two groups if the counterpart has been heard, even when their titles differ. A counterpart not heard yet links nothing, and the title rule still applies when it plays. The song a radio grew from has no counterpart: its track comes from wherever it was started, such as search.

The history commands run off the main thread, so a long read or a clear never freezes the window. The end of a play invalidates the `recap` query, so an open Recap page picks up the song that just ended.

## Not built yet

- Scrobbling to Last.fm or ListenBrainz. The `listens` rows already hold what both need.
- Reporting a linked local file to YouTube, once links exist.
- Syncing the history between devices, which goes with the sync service in [PLAN.md](../PLAN.md).

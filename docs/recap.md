# Recap and the listening history

The app keeps two records of what you play. YouTube keeps one on the account, and the app feeds it the way YouTube Music's web player does ([Reporting plays](engine.md)). The app also keeps its own on this device, and the Recap page reads that one.

## Why a second record

The account's history only sees YouTube songs. It stops while watch history is paused, and only YouTube can read it back, once a year, as its own Recap. A local file never reaches it. The history on this device counts both kinds of song, and Recap can sum it up for any stretch of time.

## What reaches YouTube

`useWatchHistory` keys each play by the queue's track id. It never sees the stream lease, so it doesn't care where the audio came from. A `yt:` song that ends up playing from a file on disk still goes to the account as that YouTube song, with its watch time. That covers the planned override, where YouTube's queue and radio drive playback and a linked local copy supplies the audio (see "Linking local files to YouTube tracks" in [PLAN.md](../PLAN.md)). `plays.test.ts` checks both halves: a `yt:` id reports, a `local:` id doesn't.

A song queued as a `local:` file is never reported. Once links exist, a linked file could report as its YouTube song. That waits for the links table, because a wrong match would put the wrong song in someone's history.

## Recording a listen

`useListenLog` runs beside `useWatchHistory` in `usePlayer`. A play starts at the song's first moment playing. It ends when another song takes over, the queue ends, or the window closes. Then the hook sends `history_record` with the song, when the play started, and the time heard. The time heard comes from `Listened` in `@ymusic/core`, the same tracker YouTube's watch-time reports use, so seeks and pauses don't add to it. A play with nothing heard is dropped.

Rust decides whether a play counts as a listen when it stores it (`history::counts`). The rule is a scrobbler's: half the song or four minutes, whichever comes first. A song shorter than a minute needs thirty seconds, and one shorter than thirty seconds needs nine tenths of it. With no known length, thirty seconds. Every play adds its time to the minutes listened, so a skip still counts as time, just not as a play.

The **Listening history on this device** setting turns recording off. A play already underway still gets written when it ends, as with Pause watch history. **Clear listening history** deletes every row. The button needs a second click within four seconds.

## The database

The history lives in `userdata.sqlite3` in the app data directory, apart from `library.sqlite3`. The library index is a cache that drops and rescans on a schema change. The history can't be rebuilt, so it migrates instead. `history/schema.rs` holds an ordered list of SQL migrations, and `PRAGMA user_version` counts how many have run. A change is a new entry at the end, and released entries are never edited. A file from a newer build is refused, and the app runs on an in-memory history rather than write to it.

`userdata.sqlite3` is the user-data database PLAN.md called for: the data a rescan can't rebuild. Links, download records and the like join it as later entries in the same migration list, which moves out of `history/` when the second user of it arrives.

The migrations are a dozen lines, written by hand rather than with `rusqlite_migration`. That crate pins one rusqlite minor version per release, and the app already moved rusqlite twice.

Two tables:

- `songs`, keyed by track id, holds the song as it was last heard: title, artists as JSON (name and channel id), album, album id, length and thumbnails. A song heard again overwrites its row, so a title fixed on YouTube shows fixed.
- `listens` has one row per play: the song, when it started, the time heard, and whether it counted.

## The Recap page

Recap sits under Library in the sidebar. Its chips pick the last 7 days, the last 30 (the default), each calendar year since the first listen, or all time. `recap.ts` turns the chip into a range in local time and passes the UTC offset, so Rust buckets days and hours where you are.

`history_recap` returns, for the range:

- Minutes listened, plays, and how many songs and artists were played.
- The top ten songs, artists and albums, ranked by plays, then by time. Artists with a channel id group by it, and the rest group by name with case ignored. Albums group by album id, or by title and first artist for local files. An artist's picture is the art of their most played song, since the history has no artist images.
- Time heard per day, and per hour of the day.

Clicking a top song plays the top songs from it. Artists and albums with a YouTube id open their page. The chart shows a bar a day for the day ranges, a month for a year, and a year for all time.

Recording a listen invalidates the `recap` query, so an open Recap page picks up the song that just ended.

## Not built yet

- Scrobbling to Last.fm or ListenBrainz. The `listens` rows already hold what both need.
- Reporting a linked local file to YouTube, once links exist.
- Syncing the history between devices, which goes with the sync service in [PLAN.md](../PLAN.md).

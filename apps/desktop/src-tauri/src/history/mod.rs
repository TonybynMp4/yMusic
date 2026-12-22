//! The listening history kept on this device: every play, YouTube or
//! local, with how long it lasted and whether it counts as a listen. Recap is built from it.
//!
//! YouTube keeps its own history on the account (see `useWatchHistory`), but
//! that one never sees local files, stops while watch history is paused, and
//! only YouTube can read it back. This one is the app's own scrobbler, in
//! `userdata.sqlite3` beside the library index. The library is a cache that
//! drops and rescans; this is user data, so it migrates (see `schema.rs`).

mod import;
mod links;
mod review;
mod schema;
mod takeout;
pub(crate) mod title;
mod title_index;

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::{Arc, Mutex};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use links::{link_counterpart, link_version, prefer_album_version};
use takeout::ParsedTakeout;

#[derive(Debug, thiserror::Error)]
pub enum HistoryError {
    #[error("listening history database error: {0}")]
    Db(#[from] rusqlite::Error),
    #[error("{0}")]
    Io(#[from] std::io::Error),
    #[error("the listening history is at version {found}, newer than this build knows ({known})")]
    Newer { found: usize, known: usize },
    #[error("the listening history file is read-only")]
    ReadOnly,
    #[error("the listening history file could not be opened, so it was not cleared")]
    NotSaved,
    #[error("the listening history was cleared, but another program is keeping its log file")]
    LogInUse,
    #[error("{0}")]
    Import(String),
    #[error("takeout file exceeds the {0} MB size limit")]
    ImportTooLarge(u64),
    #[error("takeout file has more than {0} plays, which is too many to import")]
    TooManyPlays(usize),
}

pub type Result<T> = std::result::Result<T, HistoryError>;

/// What kind of recording a `songs` row represents.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum SongKind {
    Song,
    Video,
    Local,
}

impl SongKind {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Song => "song",
            Self::Video => "video",
            Self::Local => "local",
        }
    }

    pub(crate) fn from_db(raw: &str) -> Self {
        match raw {
            "song" => Self::Song,
            "local" => Self::Local,
            _ => Self::Video,
        }
    }
}

/// How a version link was decided in the database.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum LinkSource {
    Rule,
    Youtube,
    User,
    Model,
    /// Kept as the song it is, with its details brought up to date.
    Reviewed,
    /// Kept separate: nothing may link to it.
    None,
}

impl LinkSource {
    pub(crate) fn from_db(raw: &str) -> Self {
        match raw {
            "youtube" => Self::Youtube,
            "user" => Self::User,
            "model" => Self::Model,
            "reviewed" => Self::Reviewed,
            "none" => Self::None,
            _ => Self::Rule,
        }
    }
}

/// How a manual link from Match Songs was confirmed.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum LinkBy {
    User,
    Model,
}

impl LinkBy {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::User => "user",
            Self::Model => "model",
        }
    }
}

/// Mirrors `Artist` in `@ymusic/core`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct HeardArtist {
    pub name: String,
    pub channel_id: Option<String>,
}

/// The parts of a `Track` that Recap shows, as they were when it was heard.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct HeardSong {
    /// The queue's track id: `yt:` or `local:`.
    pub id: String,
    pub title: String,
    pub artists: Vec<HeardArtist>,
    pub album: Option<String>,
    pub album_id: Option<String>,
    pub duration_ms: Option<u32>,
    /// The URL of the largest cover. Kept on the album when there is one.
    pub cover: Option<String>,
}

/// One play of one song, from its first moment playing to when it ended.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct Listen {
    pub song: HeardSong,
    /// Milliseconds since the Unix epoch.
    pub started_at: i64,
    /// The listener's time zone when it started, as minutes east of UTC. Kept
    /// with the play, so daylight saving and travel don't move it to another
    /// hour or day later.
    pub utc_offset_minutes: i32,
    /// The time actually spent listening: seeks and pauses do not count.
    pub listened_ms: u32,
    /// The track id of the song's music video, or the video's song, when
    /// YouTube Music named it. Only a signed-in account's up-next rows do.
    #[serde(default)]
    pub counterpart: Option<String>,
}

/// What Recap covers: listens that started in `[from, to)`, in milliseconds
/// since the Unix epoch.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RecapRange {
    pub from: i64,
    pub to: i64,
    /// How many songs, artists and albums each top list holds.
    pub limit: u32,
}

/// What the listening chart covers: listens that started in `[from, to)`, in
/// milliseconds since the Unix epoch, added up by `bucket`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RecapChartRange {
    pub from: i64,
    pub to: i64,
    pub bucket: Bucket,
}

/// The stretch of time one bar of the listening chart covers.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum Bucket {
    Day,
    Month,
}

#[derive(Debug, Clone, Serialize, PartialEq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RecapSong {
    pub song: HeardSong,
    pub listens: u32,
    pub listened_ms: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RecapArtist {
    pub name: String,
    pub channel_id: Option<String>,
    /// The artist's own picture, once `set_artist_picture` has saved it.
    pub picture: Option<String>,
    /// The cover of the artist's most played song, for want of a picture of them.
    pub cover: Option<String>,
    pub listens: u32,
    pub listened_ms: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RecapAlbum {
    pub title: String,
    pub album_id: Option<String>,
    pub artist: Option<String>,
    pub cover: Option<String>,
    pub listens: u32,
    pub listened_ms: i64,
}

/// Time listened in one day or month, by `RecapChartRange::bucket`, in the
/// time zone each play was heard in.
#[derive(Debug, Clone, Serialize, PartialEq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RecapBucket {
    /// The bucket's first day, in days since the Unix epoch.
    pub start: i64,
    pub listened_ms: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct Recap {
    /// Every play adds to the time, even one too short to count.
    pub listened_ms: i64,
    /// Plays long enough to count, by `counts`.
    pub listens: u32,
    /// Songs and artists with a play that counts, as in the top lists.
    pub songs: u32,
    pub artists: u32,
    pub top_songs: Vec<RecapSong>,
    pub top_artists: Vec<RecapArtist>,
    pub top_albums: Vec<RecapAlbum>,
    /// When the history starts, across every range.
    pub first_listen_at: Option<i64>,
    /// True when any play in this range came from an imported export whose
    /// listening duration is estimated.
    pub has_estimates: bool,
}

/// The listening chart for a `RecapChartRange`.
#[derive(Debug, Clone, Serialize, PartialEq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RecapChart {
    /// Only the buckets with something heard, oldest first.
    pub buckets: Vec<RecapBucket>,
    /// Time listened in each hour of the day, midnight first.
    pub hours: Vec<i64>,
}

/// Summary shown before writing an imported listening history file.
/// `new_plays` is an estimate because links created during import can
/// deduplicate additional plays against native listens.
#[derive(Debug, Clone, Serialize, PartialEq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportPreview {
    /// Opaque handle referencing the cached parsed Takeout file in Rust.
    pub token: String,
    pub file_name: String,
    pub service: String,
    pub total_entries: u32,
    pub music_plays: u32,
    pub skipped_non_music: u32,
    pub skipped_ads: u32,
    pub skipped_removed: u32,
    pub already_present: u32,
    pub new_plays: u32,
    pub unique_songs: u32,
    pub earliest_at: Option<i64>,
    pub latest_at: Option<i64>,
}

/// One completed import batch kept in `imports`, which can be undone cleanly.
#[derive(Debug, Clone, Serialize, PartialEq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportRecord {
    pub id: i64,
    pub service: String,
    pub imported_at: i64,
    pub file_name: String,
    pub plays: u32,
}

/// An unlinked song in the listening history that may match a canonical song
/// on YouTube Music (a music video or a local file).
#[derive(Debug, Clone, Serialize, PartialEq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ReviewSong {
    pub song: HeardSong,
    pub kind: SongKind,
    pub listens: u32,
    pub listened_ms: i64,
}

/// One version linked to a canonical target song.
#[derive(Debug, Clone, Serialize, PartialEq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LinkedVersion {
    pub song: HeardSong,
    pub kind: SongKind,
    pub by: LinkSource,
    pub listens: u32,
    pub listened_ms: i64,
}

/// A canonical song together with every version linked into it.
#[derive(Debug, Clone, Serialize, PartialEq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LinkedGroup {
    pub target: HeardSong,
    pub target_kind: SongKind,
    pub target_listens: u32,
    pub total_listens: u32,
    pub versions: Vec<LinkedVersion>,
}

/// What the match review dialog shows: unlinked videos and local files,
/// existing link groups, and how many songs the listener chose to keep separate.
#[derive(Debug, Clone, Serialize, PartialEq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct MatchReviewList {
    pub unmatched: Vec<ReviewSong>,
    pub linked: Vec<LinkedGroup>,
    pub dismissed: u32,
}

/// The first day of the bucket `day` falls in, both in days since the Unix
/// epoch.
fn bucket_start(day: i64, bucket: Bucket) -> i64 {
    use chrono::{Datelike, NaiveDate};
    match bucket {
        Bucket::Day => day,
        Bucket::Month => i32::try_from(day)
            .ok()
            .and_then(NaiveDate::from_epoch_days)
            .and_then(|date| date.with_day(1))
            .map_or(day, |first| first.to_epoch_days().into()),
    }
}

/// Whether a play counts as a listen, as a scrobbler would judge it: half the
/// song or four minutes, whichever comes first, and never under thirty
/// seconds unless the song is shorter, when nearly all of it must be heard.
/// With no known length, thirty seconds.
pub fn counts(duration_ms: Option<u32>, listened_ms: u32) -> bool {
    let threshold = match duration_ms {
        Some(duration) if duration > 0 => {
            let floor = if duration < 30_000 {
                duration / 10 * 9
            } else {
                30_000
            };
            (duration / 2).max(floor).min(240_000)
        }
        _ => 30_000,
    };
    listened_ms > 0 && listened_ms >= threshold
}

/// The app counts in milliseconds and the tables in whole seconds, which is all
/// Recap needs. Only this module converts.
pub(crate) fn to_seconds(ms: u32) -> u32 {
    ms.saturating_add(500) / 1000
}

/// What every clone of a `History` shares, behind its one lock.
struct State {
    conn: Connection,
    /// When the history was last cleared, in milliseconds since the Unix epoch.
    /// Only a play that was under way can start before it and be sent after.
    cleared_at: i64,
}

/// A parsed Takeout file under its token.
type Preview = (String, Arc<ParsedTakeout>);

/// Cheap to clone: every clone shares the one connection and preview cache.
#[derive(Clone)]
pub struct History {
    state: Arc<Mutex<State>>,
    /// False for a stand-in, used when the file could not be opened.
    saved: bool,
    /// The Takeout file last chosen, under the token its preview was given.
    preview: Arc<Mutex<Option<Preview>>>,
}

impl History {
    pub fn open(db_path: &Path) -> Result<Self> {
        if let Some(parent) = db_path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(db_path)?;
        // SQLite opens a file it may not write to without a word, and then
        // every play would fail to save.
        if conn.is_readonly("main")? {
            return Err(HistoryError::ReadOnly);
        }
        Self::from_connection(conn)
    }

    /// An empty history in memory, for when the file could not be opened. It
    /// knows the real one is still on disk, so it can't be cleared.
    pub fn stand_in() -> Result<Self> {
        Ok(Self {
            saved: false,
            ..Self::open_in_memory()?
        })
    }

    /// Whether plays are kept in the file, rather than lost on quit.
    pub fn is_saved(&self) -> bool {
        self.saved
    }

    pub fn open_in_memory() -> Result<Self> {
        Self::from_connection(Connection::open_in_memory()?)
    }

    fn from_connection(mut conn: Connection) -> Result<Self> {
        schema::migrate(&mut conn)?;
        Ok(Self {
            state: Arc::new(Mutex::new(State {
                conn,
                cleared_at: i64::MIN,
            })),
            saved: true,
            preview: Arc::new(Mutex::new(None)),
        })
    }

    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        // A panic mid-query leaves nothing half-written that the next query
        // could trip on: every write is a single statement or a transaction.
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Keeps a play, marked with whether it `counts` as a listen. One under half
    /// a second is dropped, since it would be stored as nothing heard. A play is
    /// sent again as more of it is heard, so one already kept takes the longer
    /// time, in whatever order they land. One that started before the history
    /// was cleared is dropped, or its next save would bring it back.
    pub fn record(&self, listen: &Listen) -> Result<()> {
        let song = &listen.song;
        if to_seconds(listen.listened_ms) == 0 {
            return Ok(());
        }
        let mut state = self.state();
        if listen.started_at < state.cleared_at {
            return Ok(());
        }
        let tx = state.conn.transaction()?;

        let upserted = upsert_song(&tx, song)?;
        if !upserted.was_known {
            link_version(&tx, upserted.id, song, upserted.kind, upserted.main_artist)?;
        }
        if let Some(counterpart) = &listen.counterpart {
            link_counterpart(&tx, upserted.id, counterpart)?;
        }
        prefer_album_version(&tx, upserted.id)?;
        tx.execute(
            "INSERT INTO listens (song, started_at, listened_s, utc_offset_minutes, counted)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT (started_at, song) DO UPDATE SET
               listened_s = MAX(listened_s, excluded.listened_s),
               counted = MAX(counted, excluded.counted)",
            params![
                upserted.id,
                listen.started_at / 1000,
                to_seconds(listen.listened_ms),
                listen.utc_offset_minutes,
                counts(song.duration_ms, listen.listened_ms),
            ],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Forgets every play that started before `now`, in milliseconds since the
    /// Unix epoch, on disk as well: `secure_delete` overwrites the rows, and the
    /// checkpoint empties the write-ahead log that still has them. If it fails
    /// before the rows are gone, every one of them is kept. A Takeout file
    /// waiting to be imported is forgotten with them.
    pub fn clear(&self, now: i64) -> Result<()> {
        if !self.saved {
            return Err(HistoryError::NotSaved);
        }
        *self.preview() = None;
        let mut state = self.state();
        // Undone when dropped, so a failure can't leave it open and block the
        // plays that come after.
        let tx = state.conn.transaction()?;
        tx.execute_batch(
            "DELETE FROM listens; DELETE FROM imports; DELETE FROM song_artists;
             DELETE FROM songs; DELETE FROM albums; DELETE FROM artists;",
        )?;
        tx.commit()?;
        state.cleared_at = now;
        // Only shrinks the file. It needs free space for a copy, and the rows
        // are overwritten without it.
        if let Err(err) = state.conn.execute_batch("VACUUM") {
            tracing::warn!(error = %err, "could not shrink the cleared listening history");
        }
        let busy: bool = state
            .conn
            .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| row.get(0))?;
        if busy {
            return Err(HistoryError::LogInUse);
        }
        Ok(())
    }

    /// Keeps an artist's picture, so YouTube is only asked for it once. An
    /// artist no longer in the history is left out.
    pub fn set_artist_picture(&self, channel_id: &str, picture: &str) -> Result<()> {
        self.state().conn.execute(
            "UPDATE artists SET picture = ?2 WHERE COALESCE(channel_id, lower(name)) = ?1",
            [channel_id, picture],
        )?;
        Ok(())
    }

    /// Everything Recap shows for `range`. The plays are added up per song once,
    /// and every total and top list is built from that: there are far fewer
    /// songs than plays, and only the songs that make a list are looked up.
    /// Plays of a linked version go to the song it is a version of.
    pub fn recap(&self, range: &RecapRange) -> Result<Recap> {
        let state = self.state();
        let conn = &state.conn;
        let (from, to) = (range.from / 1000, range.to / 1000);
        let limit = range.limit;

        conn.execute_batch(
            "DROP TABLE IF EXISTS temp.heard;
             CREATE TEMP TABLE heard (song INTEGER PRIMARY KEY, n INTEGER, s INTEGER);",
        )?;
        conn.execute(
            "INSERT INTO heard SELECT COALESCE(s.version_of, s.id), SUM(h.n), SUM(h.s)
             FROM (SELECT song, SUM(counted) AS n, SUM(listened_s) AS s FROM listens
                   WHERE started_at >= ?1 AND started_at < ?2 GROUP BY song) h
               JOIN songs s ON s.id = h.song
             GROUP BY 1",
            [from, to],
        )?;

        let (listened_ms, listens, songs): (i64, u32, u32) = conn.query_row(
            "SELECT COALESCE(SUM(s), 0) * 1000, COALESCE(SUM(n), 0), COUNT(*) FILTER (WHERE n > 0)
             FROM heard",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;
        let artists: u32 = conn.query_row(
            "SELECT COUNT(DISTINCT sa.artist) FROM heard h JOIN song_artists sa ON sa.song = h.song
             WHERE h.n > 0",
            [],
            |row| row.get(0),
        )?;

        let mut artists_of_song = conn.prepare(
            "SELECT ar.name, ar.channel_id FROM song_artists sa JOIN artists ar ON ar.id = sa.artist
             WHERE sa.song = ?1 ORDER BY sa.position",
        )?;
        let top_songs = conn
            .prepare(
                "SELECT s.id, s.track_id, s.title, al.title, al.browse_id, s.duration_s * 1000,
                   COALESCE(al.cover, s.cover), h.n, h.s * 1000
                 FROM (SELECT * FROM heard WHERE n > 0 ORDER BY n DESC, s DESC, song LIMIT ?1) h
                   JOIN songs s ON s.id = h.song LEFT JOIN albums al ON al.id = s.album
                 ORDER BY h.n DESC, h.s DESC, h.song",
            )?
            .query_map([limit], |row| {
                let artists = artists_of_song
                    .query_map([row.get::<_, i64>(0)?], |artist| {
                        Ok(HeardArtist {
                            name: artist.get(0)?,
                            channel_id: artist.get(1)?,
                        })
                    })?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                Ok(RecapSong {
                    song: HeardSong {
                        id: row.get(1)?,
                        title: row.get(2)?,
                        artists,
                        album: row.get(3)?,
                        album_id: row.get(4)?,
                        duration_ms: row.get(5)?,
                        cover: row.get(6)?,
                    },
                    listens: row.get(7)?,
                    listened_ms: row.get(8)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        let mut cover_of_artist = conn.prepare(
            "SELECT COALESCE(al.cover, s.cover) AS art
             FROM song_artists sa JOIN heard h ON h.song = sa.song
               JOIN songs s ON s.id = sa.song LEFT JOIN albums al ON al.id = s.album
             WHERE sa.artist = ?1 AND art IS NOT NULL
             ORDER BY h.n DESC, h.s DESC, h.song LIMIT 1",
        )?;
        let top_artists = conn
            .prepare(
                "SELECT ar.id, ar.name, ar.channel_id, ar.picture, t.n, t.s * 1000
                 FROM (SELECT sa.artist, SUM(h.n) AS n, SUM(h.s) AS s
                       FROM heard h JOIN song_artists sa ON sa.song = h.song
                       GROUP BY sa.artist HAVING SUM(h.n) > 0
                       ORDER BY n DESC, s DESC, sa.artist LIMIT ?1) t
                   JOIN artists ar ON ar.id = t.artist
                 ORDER BY t.n DESC, t.s DESC, t.artist",
            )?
            .query_map([limit], |row| {
                Ok(RecapArtist {
                    name: row.get(1)?,
                    channel_id: row.get(2)?,
                    picture: row.get(3)?,
                    cover: cover_of_artist
                        .query_row([row.get::<_, i64>(0)?], |song| song.get(0))
                        .optional()?,
                    listens: row.get(4)?,
                    listened_ms: row.get(5)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        let top_albums = conn
            .prepare(
                "SELECT al.title, al.browse_id, ar.name, al.cover, t.n, t.s * 1000
                 FROM (SELECT s.album, SUM(h.n) AS n, SUM(h.s) AS s
                       FROM heard h JOIN songs s ON s.id = h.song
                       WHERE s.album IS NOT NULL
                       GROUP BY s.album HAVING SUM(h.n) > 0
                       ORDER BY n DESC, s DESC, s.album LIMIT ?1) t
                   JOIN albums al ON al.id = t.album LEFT JOIN artists ar ON ar.id = al.artist
                 ORDER BY t.n DESC, t.s DESC, t.album",
            )?
            .query_map([limit], |row| {
                Ok(RecapAlbum {
                    title: row.get(0)?,
                    album_id: row.get(1)?,
                    artist: row.get(2)?,
                    cover: row.get(3)?,
                    listens: row.get(4)?,
                    listened_ms: row.get(5)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        conn.execute_batch("DROP TABLE temp.heard")?;

        let first_listen_at: Option<i64> =
            conn.query_row("SELECT MIN(started_at) * 1000 FROM listens", [], |row| {
                row.get(0)
            })?;
        let has_estimates: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM listens WHERE started_at >= ?1 AND started_at < ?2 AND import_id IS NOT NULL)",
            [from, to],
            |row| row.get(0),
        )?;

        Ok(Recap {
            listened_ms,
            listens,
            songs,
            artists,
            top_songs,
            top_artists,
            top_albums,
            first_listen_at,
            has_estimates,
        })
    }

    /// The chart for `range`: time heard per bucket and per hour of the day,
    /// in the time zone each play was heard in. Its own read, so the page's
    /// totals and the chart, which have separate timeframes, don't each pay
    /// for the other.
    pub fn chart(&self, range: &RecapChartRange) -> Result<RecapChart> {
        let state = self.state();
        let conn = &state.conn;
        let (from, to) = (range.from / 1000, range.to / 1000);
        let mut by_bucket = BTreeMap::new();
        let mut hours = vec![0i64; 24];
        let mut plays = conn.prepare(
            "SELECT started_at + utc_offset_minutes * 60, listened_s FROM listens
             WHERE started_at >= ?1 AND started_at < ?2",
        )?;
        let mut rows = plays.query([from, to])?;
        while let Some(row) = rows.next()? {
            let (local, ms): (i64, i64) = (row.get(0)?, row.get::<_, i64>(1)? * 1000);
            *by_bucket
                .entry(bucket_start(local.div_euclid(86_400), range.bucket))
                .or_insert(0) += ms;
            hours[(local.rem_euclid(86_400) / 3_600) as usize] += ms;
        }
        let buckets = by_bucket
            .into_iter()
            .map(|(start, listened_ms)| RecapBucket { start, listened_ms })
            .collect();

        Ok(RecapChart { buckets, hours })
    }
}

pub(crate) struct UpsertedSong {
    pub id: i64,
    pub kind: SongKind,
    pub main_artist: Option<i64>,
    pub was_known: bool,
}

/// Inserts or updates a song row together with its artists and album. Shared
/// by live play recording (`record`) and manual linking (`link_song`).
pub(crate) fn upsert_song(conn: &Connection, song: &HeardSong) -> rusqlite::Result<UpsertedSong> {
    let mut artists = Vec::with_capacity(song.artists.len());
    for artist in &song.artists {
        artists.push(upsert_artist(conn, artist)?);
    }
    let album = match &song.album {
        Some(title) => Some(upsert_album(conn, song, title, artists.first().copied())?),
        None => None,
    };
    let kind = song_kind(&song.id, album.is_some());
    let was_known = conn
        .prepare("SELECT 1 FROM songs WHERE track_id = ?1")?
        .exists([&song.id])?;
    let id: i64 = conn.query_row(
        "INSERT INTO songs (track_id, title, album, duration_s, cover, kind)
         VALUES (?1, ?2, ?3, ?4, CASE WHEN ?3 IS NULL THEN ?5 END, ?6)
         ON CONFLICT (track_id) DO UPDATE SET title = excluded.title,
           album = COALESCE(excluded.album, album),
           duration_s = COALESCE(excluded.duration_s, duration_s),
           cover = CASE WHEN COALESCE(excluded.album, album) IS NULL
             THEN COALESCE(excluded.cover, cover) END,
           kind = CASE WHEN excluded.kind = 'song' OR kind = 'song' THEN 'song'
             ELSE excluded.kind END
         RETURNING id",
        params![
            song.id,
            song.title,
            album,
            song.duration_ms.map(to_seconds),
            song.cover,
            kind.as_str()
        ],
        |row| row.get(0),
    )?;
    conn.execute("DELETE FROM song_artists WHERE song = ?1", [id])?;
    for (position, artist) in artists.iter().enumerate() {
        conn.execute(
            "INSERT OR IGNORE INTO song_artists (song, artist, position) VALUES (?1, ?2, ?3)",
            params![id, artist, position as i64],
        )?;
    }
    Ok(UpsertedSong {
        id,
        kind,
        main_artist: artists.first().copied(),
        was_known,
    })
}

pub(crate) fn song_kind(track_id: &str, has_album: bool) -> SongKind {
    if track_id.starts_with("local:") {
        SongKind::Local
    } else if has_album {
        SongKind::Song
    } else {
        SongKind::Video
    }
}

/// The artist's row, added or brought up to date.
///
/// Local files only have a name, so an artist heard both ways is matched by
/// it: a name takes the one channel called that, and a channel takes over the
/// row its name already had, unless another channel has that name too. Two
/// channels sharing a name stay apart, and then a bare name belongs to none of
/// them, including any heard later. Lookups by id go through the expression the
/// unique index is on, so they don't read the whole table.
pub(crate) fn upsert_artist(conn: &Connection, artist: &HeardArtist) -> rusqlite::Result<i64> {
    if let Some(channel_id) = &artist.channel_id {
        conn.execute(
            "UPDATE artists SET channel_id = ?1
             WHERE channel_id IS NULL AND lower(name) = lower(?2)
               AND NOT EXISTS (SELECT 1 FROM artists WHERE COALESCE(channel_id, lower(name)) = ?1)
               AND NOT EXISTS (SELECT 1 FROM artists
                 WHERE channel_id IS NOT NULL AND lower(name) = lower(?2))",
            params![channel_id, artist.name],
        )?;
    } else {
        let channel: Option<i64> = conn
            .query_row(
                "SELECT MIN(id) FROM artists
                 WHERE channel_id IS NOT NULL AND lower(name) = lower(?1) HAVING COUNT(*) = 1",
                [&artist.name],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(id) = channel {
            return Ok(id);
        }
    }
    conn.query_row(
        "INSERT INTO artists (channel_id, name) VALUES (?1, ?2)
         ON CONFLICT (COALESCE(channel_id, lower(name))) DO UPDATE SET name = excluded.name
         RETURNING id",
        params![artist.channel_id, artist.name],
        |row| row.get(0),
    )
}

/// The album's row, added or brought up to date. Its artist is the first one
/// of the first song heard from it, and stays that when later songs differ.
/// Local and YouTube copies match by title and artist, as artists do by name,
/// and an album on YouTube under two ids leaves the local copy apart from both.
pub(crate) fn upsert_album(
    conn: &Connection,
    song: &HeardSong,
    title: &str,
    artist: Option<i64>,
) -> rusqlite::Result<i64> {
    if let Some(browse_id) = &song.album_id {
        conn.execute(
            "UPDATE albums SET browse_id = ?1
             WHERE browse_id IS NULL AND lower(title) = lower(?2) AND artist IS ?3
               AND NOT EXISTS (SELECT 1 FROM albums WHERE
                 COALESCE(browse_id, lower(title) || char(31) || COALESCE(artist, '')) = ?1)
               AND NOT EXISTS (SELECT 1 FROM albums
                 WHERE browse_id IS NOT NULL AND lower(title) = lower(?2) AND artist IS ?3)",
            params![browse_id, title, artist],
        )?;
    } else {
        let online: Option<i64> = conn
            .query_row(
                "SELECT MIN(id) FROM albums
                 WHERE browse_id IS NOT NULL AND lower(title) = lower(?1) AND artist IS ?2
                 HAVING COUNT(*) = 1",
                params![title, artist],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(id) = online {
            conn.execute(
                "UPDATE albums SET cover = COALESCE(cover, ?2) WHERE id = ?1",
                params![id, song.cover],
            )?;
            return Ok(id);
        }
    }
    conn.query_row(
        "INSERT INTO albums (browse_id, title, artist, cover) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (COALESCE(browse_id, lower(title) || char(31) || COALESCE(artist, '')))
         DO UPDATE SET title = excluded.title, cover = COALESCE(excluded.cover, cover)
         RETURNING id",
        params![song.album_id, title, artist, song.cover],
        |row| row.get(0),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_like_a_scrobbler() {
        // Half of a three minute song.
        assert!(!counts(Some(180_000), 89_999));
        assert!(counts(Some(180_000), 90_000));
        // Four minutes of a long one.
        assert!(counts(Some(1_200_000), 240_000));
        assert!(!counts(Some(1_200_000), 239_999));
        // Thirty seconds at least, for a song under a minute.
        assert!(!counts(Some(40_000), 20_000));
        assert!(counts(Some(40_000), 30_000));
        // Nearly all of one under thirty seconds.
        assert!(!counts(Some(20_000), 17_000));
        assert!(counts(Some(20_000), 18_000));
        // No known length.
        assert!(counts(None, 30_000));
        assert!(!counts(None, 29_999));
        assert!(!counts(Some(0), 0));
    }
}

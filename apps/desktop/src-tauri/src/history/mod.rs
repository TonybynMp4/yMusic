//! The listening history kept on this device: every song heard, YouTube or
//! local, with how long it was listened to. Recap is built from it.
//!
//! YouTube keeps its own history on the account (see `useWatchHistory`), but
//! that one never sees local files, stops while watch history is paused, and
//! only YouTube can read it back. This one is the app's own scrobbler, in
//! `userdata.sqlite3` beside the library index. The library is a cache that
//! drops and rescans; this is user data, so it migrates (see `schema.rs`).

mod schema;

use std::path::Path;
use std::sync::Mutex;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

#[derive(Debug, thiserror::Error)]
pub enum HistoryError {
    #[error("listening history database error: {0}")]
    Db(#[from] rusqlite::Error),
    #[error("listening history data error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("{0}")]
    Io(#[from] std::io::Error),
}

pub type Result<T> = std::result::Result<T, HistoryError>;

/// Mirrors `Thumbnail` in `@ymusic/core`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct Artwork {
    pub url: String,
    pub width: u32,
    pub height: u32,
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
    pub thumbnails: Vec<Artwork>,
}

/// One play of one song, from its first moment playing to when it ended.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct Listen {
    pub song: HeardSong,
    /// Milliseconds since the Unix epoch.
    pub started_at: i64,
    /// The time actually spent listening: seeks and pauses do not count.
    pub listened_ms: u32,
}

/// What Recap covers: listens that started in `[from, to)`, in milliseconds
/// since the Unix epoch. `utc_offset_minutes` puts days and hours in the
/// listener's time zone.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RecapRange {
    pub from: i64,
    pub to: i64,
    pub utc_offset_minutes: i32,
    /// How many songs, artists and albums each top list holds.
    pub limit: u32,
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
    /// The art of the artist's most played song, for want of a picture of them.
    pub thumbnails: Vec<Artwork>,
    pub listens: u32,
    pub listened_ms: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RecapAlbum {
    pub title: String,
    pub album_id: Option<String>,
    pub artist: Option<String>,
    pub thumbnails: Vec<Artwork>,
    pub listens: u32,
    pub listened_ms: i64,
}

/// Time listened on one day, counted in days since the Unix epoch in the
/// listener's time zone.
#[derive(Debug, Clone, Serialize, PartialEq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RecapDay {
    pub day: i64,
    pub listened_ms: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct Recap {
    pub listened_ms: i64,
    /// Plays long enough to count, by `counts`.
    pub listens: u32,
    pub songs: u32,
    pub artists: u32,
    pub top_songs: Vec<RecapSong>,
    pub top_artists: Vec<RecapArtist>,
    pub top_albums: Vec<RecapAlbum>,
    /// Only the days with something heard, oldest first.
    pub days: Vec<RecapDay>,
    /// Time listened in each hour of the day, midnight first.
    pub hours: Vec<i64>,
    /// When the history starts, across every range.
    pub first_listen_at: Option<i64>,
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

/// The key two artist entries share when they are the same artist: the
/// channel when there is one, the name otherwise.
const ARTIST_KEY: &str =
    "COALESCE(json_extract(a.value, '$.channelId'), lower(json_extract(a.value, '$.name')))";

/// The key two songs share when they are on the same album.
const ALBUM_KEY: &str = "COALESCE(s.album_id, lower(s.album) || char(31) || \
     lower(COALESCE(json_extract(s.artists, '$[0].name'), '')))";

const IN_RANGE: &str = "l.started_at >= :from AND l.started_at < :to";

pub struct History {
    conn: Mutex<Connection>,
}

impl History {
    pub fn open(db_path: &Path) -> Result<Self> {
        if let Some(parent) = db_path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        Self::from_connection(Connection::open(db_path)?)
    }

    pub fn open_in_memory() -> Result<Self> {
        Self::from_connection(Connection::open_in_memory()?)
    }

    fn from_connection(mut conn: Connection) -> Result<Self> {
        schema::migrate(&mut conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    fn conn(&self) -> std::sync::MutexGuard<'_, Connection> {
        // A panic mid-query leaves nothing half-written that the next query
        // could trip on: every write is a single statement or a transaction.
        self.conn.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Adds a play. A play with nothing heard is dropped.
    pub fn record(&self, listen: &Listen) -> Result<()> {
        if listen.listened_ms == 0 {
            return Ok(());
        }
        let song = &listen.song;
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        tx.execute(
            "INSERT INTO songs (id, title, artists, album, album_id, duration_ms, thumbnails)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT (id) DO UPDATE SET title = excluded.title, artists = excluded.artists,
               album = excluded.album, album_id = excluded.album_id,
               duration_ms = excluded.duration_ms, thumbnails = excluded.thumbnails",
            params![
                song.id,
                song.title,
                serde_json::to_string(&song.artists)?,
                song.album,
                song.album_id,
                song.duration_ms,
                serde_json::to_string(&song.thumbnails)?,
            ],
        )?;
        tx.execute(
            "INSERT INTO listens (song, started_at, listened_ms, counted) VALUES (?1, ?2, ?3, ?4)",
            params![
                song.id,
                listen.started_at,
                listen.listened_ms,
                counts(song.duration_ms, listen.listened_ms),
            ],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Forgets every listen.
    pub fn clear(&self) -> Result<()> {
        self.conn()
            .execute_batch("DELETE FROM listens; DELETE FROM songs;")?;
        Ok(())
    }

    pub fn recap(&self, range: &RecapRange) -> Result<Recap> {
        let conn = self.conn();
        let offset_ms = i64::from(range.utc_offset_minutes) * 60_000;
        let bounds = rusqlite::named_params! { ":from": range.from, ":to": range.to };

        let (listened_ms, listens, songs): (i64, u32, u32) = conn.query_row(
            &format!(
                "SELECT COALESCE(SUM(l.listened_ms), 0), COALESCE(SUM(l.counted), 0),
                   COUNT(DISTINCT CASE WHEN l.counted THEN l.song END)
                 FROM listens l WHERE {IN_RANGE}"
            ),
            bounds,
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;

        let artists: u32 = conn.query_row(
            &format!(
                "SELECT COUNT(DISTINCT {ARTIST_KEY})
                 FROM listens l JOIN songs s ON s.id = l.song, json_each(s.artists) a
                 WHERE {IN_RANGE} AND l.counted"
            ),
            bounds,
            |row| row.get(0),
        )?;

        let top_songs = conn
            .prepare(&format!(
                "SELECT s.id, s.title, s.artists, s.album, s.album_id, s.duration_ms, s.thumbnails,
                   SUM(l.counted) AS n, SUM(l.listened_ms) AS ms
                 FROM listens l JOIN songs s ON s.id = l.song
                 WHERE {IN_RANGE}
                 GROUP BY s.id HAVING n > 0 ORDER BY n DESC, ms DESC LIMIT :limit"
            ))?
            .query_map(
                rusqlite::named_params! { ":from": range.from, ":to": range.to, ":limit": range.limit },
                |row| {
                    Ok((
                        HeardSongRow {
                            id: row.get(0)?,
                            title: row.get(1)?,
                            artists: row.get(2)?,
                            album: row.get(3)?,
                            album_id: row.get(4)?,
                            duration_ms: row.get(5)?,
                            thumbnails: row.get(6)?,
                        },
                        row.get::<_, u32>(7)?,
                        row.get::<_, i64>(8)?,
                    ))
                },
            )?
            .map(|row| {
                let (song, listens, listened_ms) = row?;
                Ok(RecapSong {
                    song: song.parse()?,
                    listens,
                    listened_ms,
                })
            })
            .collect::<Result<Vec<_>>>()?;

        let artist_rows = conn
            .prepare(&format!(
                "SELECT {ARTIST_KEY} AS k, json_extract(a.value, '$.name'),
                   json_extract(a.value, '$.channelId'), SUM(l.counted) AS n, SUM(l.listened_ms) AS ms
                 FROM listens l JOIN songs s ON s.id = l.song, json_each(s.artists) a
                 WHERE {IN_RANGE}
                 GROUP BY k HAVING n > 0 ORDER BY n DESC, ms DESC LIMIT :limit"
            ))?
            .query_map(
                rusqlite::named_params! { ":from": range.from, ":to": range.to, ":limit": range.limit },
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, Option<String>>(2)?,
                        row.get::<_, u32>(3)?,
                        row.get::<_, i64>(4)?,
                    ))
                },
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut art_of_artist = conn.prepare(&format!(
            "SELECT s.thumbnails FROM listens l JOIN songs s ON s.id = l.song, json_each(s.artists) a
             WHERE {IN_RANGE} AND {ARTIST_KEY} = :key
             GROUP BY s.id ORDER BY SUM(l.counted) DESC, SUM(l.listened_ms) DESC LIMIT 1"
        ))?;
        let mut top_artists = Vec::with_capacity(artist_rows.len());
        for (key, name, channel_id, listens, listened_ms) in artist_rows {
            let art: Option<String> = art_of_artist
                .query_row(
                    rusqlite::named_params! { ":from": range.from, ":to": range.to, ":key": key },
                    |row| row.get(0),
                )
                .optional()?;
            top_artists.push(RecapArtist {
                name,
                channel_id,
                thumbnails: match art {
                    Some(json) => serde_json::from_str(&json)?,
                    None => Vec::new(),
                },
                listens,
                listened_ms,
            });
        }

        let top_albums = conn
            .prepare(&format!(
                "SELECT {ALBUM_KEY} AS k, MAX(s.album), MAX(s.album_id),
                   MAX(json_extract(s.artists, '$[0].name')), MAX(s.thumbnails),
                   SUM(l.counted) AS n, SUM(l.listened_ms) AS ms
                 FROM listens l JOIN songs s ON s.id = l.song
                 WHERE {IN_RANGE} AND s.album IS NOT NULL
                 GROUP BY k HAVING n > 0 ORDER BY n DESC, ms DESC LIMIT :limit"
            ))?
            .query_map(
                rusqlite::named_params! { ":from": range.from, ":to": range.to, ":limit": range.limit },
                |row| {
                    Ok((
                        row.get::<_, String>(1)?,
                        row.get::<_, Option<String>>(2)?,
                        row.get::<_, Option<String>>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, u32>(5)?,
                        row.get::<_, i64>(6)?,
                    ))
                },
            )?
            .map(|row| {
                let (title, album_id, artist, thumbnails, listens, listened_ms) = row?;
                Ok(RecapAlbum {
                    title,
                    album_id,
                    artist,
                    thumbnails: serde_json::from_str(&thumbnails)?,
                    listens,
                    listened_ms,
                })
            })
            .collect::<Result<Vec<_>>>()?;

        let days = conn
            .prepare(&format!(
                "SELECT (l.started_at + :offset) / 86400000 AS d, SUM(l.listened_ms)
                 FROM listens l WHERE {IN_RANGE} GROUP BY d ORDER BY d"
            ))?
            .query_map(
                rusqlite::named_params! { ":from": range.from, ":to": range.to, ":offset": offset_ms },
                |row| {
                    Ok(RecapDay {
                        day: row.get(0)?,
                        listened_ms: row.get(1)?,
                    })
                },
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        let mut hours = vec![0i64; 24];
        let mut by_hour = conn.prepare(&format!(
            "SELECT ((l.started_at + :offset) / 3600000) % 24 AS h, SUM(l.listened_ms)
             FROM listens l WHERE {IN_RANGE} GROUP BY h"
        ))?;
        let rows = by_hour.query_map(
            rusqlite::named_params! { ":from": range.from, ":to": range.to, ":offset": offset_ms },
            |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)),
        )?;
        for row in rows {
            let (hour, ms) = row?;
            if let Some(slot) = hours.get_mut(hour.rem_euclid(24) as usize) {
                *slot += ms;
            }
        }

        let first_listen_at: Option<i64> =
            conn.query_row("SELECT MIN(started_at) FROM listens", [], |row| row.get(0))?;

        Ok(Recap {
            listened_ms,
            listens,
            songs,
            artists,
            top_songs,
            top_artists,
            top_albums,
            days,
            hours,
            first_listen_at,
        })
    }
}

/// A `songs` row before its JSON columns are read.
struct HeardSongRow {
    id: String,
    title: String,
    artists: String,
    album: Option<String>,
    album_id: Option<String>,
    duration_ms: Option<u32>,
    thumbnails: String,
}

impl HeardSongRow {
    fn parse(self) -> Result<HeardSong> {
        Ok(HeardSong {
            id: self.id,
            title: self.title,
            artists: serde_json::from_str(&self.artists)?,
            album: self.album,
            album_id: self.album_id,
            duration_ms: self.duration_ms,
            thumbnails: serde_json::from_str(&self.thumbnails)?,
        })
    }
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

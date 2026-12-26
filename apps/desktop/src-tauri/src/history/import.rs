//! Google Takeout import preview, cached preview tokens, import execution, and
//! scoped undo.

use std::collections::{BTreeSet, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, MutexGuard};

use rusqlite::{params, Connection, OptionalExtension};

use super::links::{link_imported, prefer_album_version};
use super::takeout::{self, ParsedTakeout};
use super::title::Analysed;
use super::title_index::TitleIndex;
use super::{
    counts, HeardArtist, History, HistoryError, ImportPreview, ImportRecord, Preview, Result,
    SongKind,
};

static NEXT_TOKEN: AtomicU64 = AtomicU64::new(1);

fn make_token() -> String {
    let seq = NEXT_TOKEN.fetch_add(1, Ordering::Relaxed);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("takeout-{seq}-{nanos:x}")
}

impl History {
    /// Reads a Google Takeout JSON or ZIP file, caches the parsed plays behind
    /// an opaque preview token, and summarises what would be imported without
    /// modifying the database.
    pub fn preview_takeout(&self, path: &Path) -> Result<ImportPreview> {
        let parsed = takeout::parse_file(path)?;
        let preview = self.summarize_takeout(&parsed)?;
        *self.preview() = Some((preview.token.clone(), Arc::new(parsed)));
        Ok(preview)
    }

    pub(super) fn preview(&self) -> MutexGuard<'_, Option<Preview>> {
        self.preview.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Forgets a previewed Takeout file the listener chose not to import.
    pub fn discard_takeout_preview(&self, token: &str) {
        let mut preview = self.preview();
        if preview.as_ref().is_some_and(|(held, _)| held == token) {
            *preview = None;
        }
    }

    fn summarize_takeout(&self, parsed: &ParsedTakeout) -> Result<ImportPreview> {
        let state = self.state();
        let conn = &state.conn;
        let mut exact_stmt = conn.prepare(
            "SELECT 1 FROM listens l JOIN songs s ON s.id = l.song
             WHERE s.track_id = ?1 AND l.started_at = ?2 LIMIT 1",
        )?;
        let mut local_dup_stmt = conn.prepare(
            "SELECT 1 FROM listens l
               JOIN songs s ON s.id = l.song
               JOIN songs cur ON cur.track_id = ?1
             WHERE l.import_id IS NULL
               AND COALESCE(s.version_of, s.id) = COALESCE(cur.version_of, cur.id)
               AND l.started_at BETWEEN ?2 - 120 AND ?2 + 120
             LIMIT 1",
        )?;

        let mut already_present = 0u32;
        let mut unique_songs = HashSet::new();
        let mut seen_in_file = HashSet::new();
        for play in &parsed.plays {
            unique_songs.insert(play.track_id.as_str());
            if !seen_in_file.insert((play.track_id.as_str(), play.started_at)) {
                already_present += 1;
                continue;
            }
            let dup = exact_stmt.exists(params![play.track_id, play.started_at])?
                || local_dup_stmt.exists(params![play.track_id, play.started_at])?;
            if dup {
                already_present += 1;
            }
        }
        let music_plays = parsed.plays.len() as u32;
        let earliest_at = parsed.plays.first().map(|p| p.started_at * 1000);
        let latest_at = parsed.plays.last().map(|p| p.started_at * 1000);

        Ok(ImportPreview {
            token: make_token(),
            file_name: parsed.file_name.clone(),
            service: "youtube_music".into(),
            total_entries: parsed.total_entries,
            music_plays,
            skipped_non_music: parsed.skipped_non_music,
            skipped_ads: parsed.skipped_ads,
            skipped_removed: parsed.skipped_removed,
            already_present,
            new_plays: music_plays.saturating_sub(already_present),
            unique_songs: unique_songs.len() as u32,
            earliest_at,
            latest_at,
        })
    }

    /// Imports the plays `preview_takeout` parsed, by their opaque token, so the
    /// webview never chooses a filesystem path and the file is never read
    /// twice. The token is spent once the import succeeds: after a failure the
    /// same preview can be tried again.
    pub fn import_takeout_token(&self, token: &str) -> Result<ImportRecord> {
        // Locked before the token is looked up. `clear` drops the preview before
        // it empties the tables, so an import that waited for it finds nothing.
        let mut state = self.state();
        let conn = &mut state.conn;
        let parsed = self
            .preview()
            .as_ref()
            .filter(|(held, _)| held == token)
            .map(|(_, parsed)| Arc::clone(parsed))
            .ok_or_else(|| {
                HistoryError::Import(
                    "import preview expired; please pick the Takeout file again".into(),
                )
            })?;
        let record = import_parsed(conn, &parsed)?;
        self.discard_takeout_preview(token);
        Ok(record)
    }

    /// Imports YouTube Music plays directly from a Google Takeout JSON or ZIP
    /// path (used by Rust tests; the desktop webview goes through
    /// `preview_takeout` + `import_takeout_token`).
    pub fn import_takeout(&self, path: &Path) -> Result<ImportRecord> {
        let parsed = takeout::parse_file(path)?;
        import_parsed(&mut self.state().conn, &parsed)
    }

    /// Lists completed imports, newest first.
    pub fn imports(&self) -> Result<Vec<ImportRecord>> {
        let state = self.state();
        let conn = &state.conn;
        let mut stmt = conn.prepare(
            "SELECT i.id, i.service, i.imported_at * 1000, i.file_name, COUNT(l.id)
             FROM imports i LEFT JOIN listens l ON l.import_id = i.id
             GROUP BY i.id
             ORDER BY i.imported_at DESC, i.id DESC",
        )?;
        let rows = stmt
            .query_map([], |row| {
                Ok(ImportRecord {
                    id: row.get(0)?,
                    service: row.get(1)?,
                    imported_at: row.get(2)?,
                    file_name: row.get(3)?,
                    plays: row.get(4)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    /// Undoes one import: deletes its plays and import record, and prunes ONLY
    /// songs touched by this import that have no remaining listens. A song the
    /// listener linked another to stays, played or not, since that link was
    /// their choice. Groups whose imported canonical song is pruned promote a
    /// surviving version instead of splitting up.
    pub fn undo_import(&self, import_id: i64) -> Result<u32> {
        let mut state = self.state();
        let conn = &mut state.conn;
        let tx = conn.transaction()?;

        let touched_songs: Vec<i64> = tx
            .prepare("SELECT DISTINCT song FROM listens WHERE import_id = ?1")?
            .query_map([import_id], |row| row.get(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        let deleted = tx.execute("DELETE FROM listens WHERE import_id = ?1", [import_id])? as u32;
        tx.execute("DELETE FROM imports WHERE id = ?1", [import_id])?;

        let mut dead_songs = BTreeSet::new();
        for song_id in touched_songs {
            let has_listens: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM listens WHERE song = ?1)",
                [song_id],
                |row| row.get(0),
            )?;
            if !has_listens {
                dead_songs.insert(song_id);
            }
        }

        // Before removing any dead canonical song, promote its best surviving
        // version so the group stays intact.
        for &dead_id in &dead_songs {
            let versions: Vec<(i64, String)> = tx
                .prepare_cached("SELECT id, version_by FROM songs WHERE version_of = ?1")?
                .query_map([dead_id], |row| Ok((row.get(0)?, row.get(1)?)))?
                .collect::<rusqlite::Result<_>>()?;
            let chosen = versions.iter().any(|(id, by)| {
                !dead_songs.contains(id) && matches!(by.as_str(), "user" | "model")
            });
            if chosen {
                continue;
            }
            let promoted: Option<i64> = tx
                .query_row(
                    "SELECT s.id FROM songs s
                     WHERE s.version_of = ?1
                       AND EXISTS (SELECT 1 FROM listens l WHERE l.song = s.id)
                     ORDER BY (s.album IS NOT NULL) DESC,
                              (s.kind = 'song') DESC,
                              (SELECT COALESCE(SUM(counted), 0) FROM listens WHERE song = s.id) DESC,
                              s.id ASC
                     LIMIT 1",
                    [dead_id],
                    |row| row.get(0),
                )
                .optional()?;
            if let Some(new_root) = promoted {
                tx.execute(
                    "UPDATE songs SET version_of = NULL, version_by = 'rule' WHERE id = ?1",
                    [new_root],
                )?;
                tx.execute(
                    "UPDATE songs SET version_of = ?1 WHERE version_of = ?2 AND id <> ?1",
                    [new_root, dead_id],
                )?;
            } else {
                // Only clear links from other dead songs about to be removed.
                for (id, _) in versions.iter().filter(|(id, _)| dead_songs.contains(id)) {
                    tx.execute("UPDATE songs SET version_of = NULL WHERE id = ?1", [id])?;
                }
            }
        }

        // Delete only dead songs from this import that nothing surviving references.
        for &dead_id in &dead_songs {
            let referenced: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM songs WHERE version_of = ?1)",
                [dead_id],
                |row| row.get(0),
            )?;
            if !referenced {
                tx.execute("DELETE FROM song_artists WHERE song = ?1", [dead_id])?;
                tx.execute("DELETE FROM songs WHERE id = ?1", [dead_id])?;
            }
        }

        tx.execute(
            "DELETE FROM albums
             WHERE NOT EXISTS (SELECT 1 FROM songs WHERE album = albums.id)",
            [],
        )?;
        tx.execute(
            "DELETE FROM artists
             WHERE NOT EXISTS (SELECT 1 FROM song_artists WHERE artist = artists.id)
               AND NOT EXISTS (SELECT 1 FROM albums WHERE artist = artists.id)",
            [],
        )?;
        tx.commit()?;
        Ok(deleted)
    }
}

fn import_parsed(conn: &mut Connection, parsed: &ParsedTakeout) -> Result<ImportRecord> {
    let now_s = chrono::Utc::now().timestamp();
    let tx = conn.transaction()?;

    tx.execute(
        "INSERT INTO imports (service, imported_at, file_name) VALUES ('youtube_music', ?1, ?2)",
        params![now_s, parsed.file_name],
    )?;
    let import_id = tx.last_insert_rowid();
    let mut inserted = 0u32;
    let mut titles = TitleIndex::default();

    // A play listed twice in one second is one play. Taken out first, or the
    // gap between the two would make the kept one look skipped.
    let mut seen = HashSet::new();
    let plays: Vec<_> = parsed
        .plays
        .iter()
        .filter(|play| seen.insert((play.track_id.as_str(), play.started_at)))
        .collect();

    for (i, play) in plays.iter().enumerate() {
        let artist = match &play.artist {
            Some(artist) => Some((import_artist(&tx, artist)?, artist)),
            None => None,
        };

        let existing: Option<(i64, Option<u32>)> = tx
            .prepare_cached("SELECT id, duration_s FROM songs WHERE track_id = ?1")?
            .query_row([&play.track_id], |row| Ok((row.get(0)?, row.get(1)?)))
            .optional()?;

        let (song_id, duration_s) = if let Some((id, dur)) = existing {
            if play.is_topic {
                tx.execute(
                    "UPDATE songs SET kind = 'song' WHERE id = ?1 AND kind = 'video'",
                    [id],
                )?;
            }
            (id, dur)
        } else {
            let kind = if play.is_topic {
                SongKind::Song
            } else {
                SongKind::Video
            };
            let id: i64 = tx.query_row(
                "INSERT INTO songs (track_id, title, kind) VALUES (?1, ?2, ?3) RETURNING id",
                params![play.track_id, play.title, kind.as_str()],
                |row| row.get(0),
            )?;
            if let Some((artist_id, artist)) = artist {
                // Looked up before the song is given its artist, so it never
                // finds itself.
                let title = Analysed::new(&play.title, &artist.name);
                let same_title = titles.find(&tx, artist_id, &artist.name, &title)?;
                tx.execute(
                    "INSERT OR IGNORE INTO song_artists (song, artist, position) VALUES (?1, ?2, 0)",
                    params![id, artist_id],
                )?;
                let row_name: String = tx
                    .prepare_cached("SELECT name FROM artists WHERE id = ?1")?
                    .query_row([artist_id], |row| row.get(0))?;
                titles.add(id, artist_id, &row_name, title);
                link_imported(&tx, id, kind, artist_id, &same_title)?;
                prefer_album_version(&tx, id)?;
            }
            (id, None)
        };

        // A play recorded directly by yMusic for the same canonical song
        // around the same time wins over Takeout's estimate.
        let near_native: bool = tx
            .prepare_cached(
                "SELECT 1 FROM listens l
                   JOIN songs s ON s.id = l.song
                   JOIN songs cur ON cur.id = ?1
                 WHERE l.import_id IS NULL
                   AND COALESCE(s.version_of, s.id) = COALESCE(cur.version_of, cur.id)
                   AND l.started_at BETWEEN ?2 - 120 AND ?2 + 120
                 LIMIT 1",
            )?
            .exists(params![song_id, play.started_at])?;
        if near_native {
            continue;
        }

        let base_len = duration_s.unwrap_or(180);
        let gap_s = plays
            .get(i + 1)
            .map(|next| next.started_at - play.started_at);
        let listened_s = match gap_s {
            // Two plays logged in the same second: treat the earlier one as a skip.
            Some(g) if g <= 0 => 0,
            Some(g) if g < i64::from(base_len) => g as u32,
            _ => base_len,
        };
        let counted = counts(Some(base_len * 1000), listened_s * 1000);

        let changed = tx.execute(
            "INSERT OR IGNORE INTO listens
             (song, started_at, listened_s, utc_offset_minutes, counted, import_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                song_id,
                play.started_at,
                listened_s,
                play.utc_offset_minutes,
                counted,
                import_id,
            ],
        )?;
        inserted += changed as u32;
    }

    if inserted == 0 {
        tx.execute("DELETE FROM imports WHERE id = ?1", [import_id])?;
    }
    tx.commit()?;

    Ok(ImportRecord {
        id: if inserted == 0 { 0 } else { import_id },
        service: "youtube_music".into(),
        imported_at: now_s * 1000,
        file_name: parsed.file_name.clone(),
        plays: inserted,
    })
}

/// The row of an artist in a Takeout file, added if there is none. It finds the
/// same row as `upsert_artist` does, but never renames one that was there: the
/// file is older than what the app heard itself, and undoing the import would
/// not bring the name back.
fn import_artist(conn: &Connection, artist: &HeardArtist) -> rusqlite::Result<i64> {
    let channels: Vec<i64> = conn
        .prepare_cached(
            "SELECT id FROM artists WHERE channel_id IS NOT NULL AND lower(name) = lower(?1) LIMIT 2",
        )?
        .query_map([&artist.name], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    if let (None, [only]) = (&artist.channel_id, channels.as_slice()) {
        return Ok(*only);
    }
    let known = conn
        .prepare_cached(
            "SELECT id FROM artists
             WHERE COALESCE(channel_id, lower(name)) = COALESCE(?1, lower(?2))",
        )?
        .query_row(params![artist.channel_id, artist.name], |row| row.get(0))
        .optional()?;
    if let Some(id) = known {
        return Ok(id);
    }
    // A channel takes over the row its name had, as long as it is the only one.
    if artist.channel_id.is_some() && channels.is_empty() {
        let taken_over = conn
            .prepare_cached(
                "UPDATE artists SET channel_id = ?1
                 WHERE channel_id IS NULL AND lower(name) = lower(?2) RETURNING id",
            )?
            .query_row(params![artist.channel_id, artist.name], |row| row.get(0))
            .optional()?;
        if let Some(id) = taken_over {
            return Ok(id);
        }
    }
    conn.prepare_cached("INSERT INTO artists (channel_id, name) VALUES (?1, ?2) RETURNING id")?
        .query_row(params![artist.channel_id, artist.name], |row| row.get(0))
}

#[cfg(test)]
mod tests {
    use std::time::{Duration, Instant};

    use super::super::takeout::TakeoutPlay;
    use super::super::{HeardSong, Listen};
    use super::*;

    const START: i64 = 1_794_700_000;

    fn channel(name: &str) -> String {
        format!("UC{name:0<22}")
    }

    fn play(n: usize, title: &str, artist: &str, channel_id: &str, is_topic: bool) -> TakeoutPlay {
        let started_at = START + n as i64 * 600;
        TakeoutPlay {
            track_id: format!("yt:{n:011}"),
            title: title.into(),
            artist: Some(HeardArtist {
                name: artist.into(),
                channel_id: Some(channel(channel_id)),
            }),
            is_topic,
            started_at,
            started_at_ms: started_at * 1000,
            utc_offset_minutes: 0,
        }
    }

    fn parsed(plays: Vec<TakeoutPlay>) -> ParsedTakeout {
        ParsedTakeout {
            file_name: "watch-history.json".into(),
            total_entries: plays.len() as u32,
            skipped_non_music: 0,
            skipped_ads: 0,
            skipped_removed: 0,
            plays,
        }
    }

    fn heard(id: &str, title: &str, artist: &str, channel_id: &str) -> Listen {
        Listen {
            song: HeardSong {
                id: id.into(),
                title: title.into(),
                artists: vec![HeardArtist {
                    name: artist.into(),
                    channel_id: Some(channel(channel_id)),
                }],
                album: None,
                album_id: None,
                duration_ms: Some(180_000),
                cover: None,
            },
            started_at: 1_700_000_000_000,
            utc_offset_minutes: 0,
            listened_ms: 180_000,
            counterpart: None,
        }
    }

    /// The track a track is a version of.
    fn main_of(history: &History, track_id: &str) -> Option<String> {
        history
            .state()
            .conn
            .query_row(
                "SELECT main.track_id FROM songs s LEFT JOIN songs main ON main.id = s.version_of
                 WHERE s.track_id = ?1",
                [track_id],
                |row| row.get(0),
            )
            .unwrap()
    }

    #[test]
    fn thousands_of_songs_by_one_artist_import_quickly() {
        let history = History::open_in_memory().unwrap();
        history
            .record(&heard("yt:native", "Known (Official Video)", "Band", "a"))
            .unwrap();
        let mut plays: Vec<_> = (0..5_000)
            .map(|n| play(n, &format!("Song {n}"), "Band", "a", true))
            .collect();
        plays.push(play(
            5_000,
            "Band - Song 7 (Official Video)",
            "Band",
            "a",
            false,
        ));
        plays.push(play(5_001, "Known", "Band", "a", true));

        let started = Instant::now();
        let record = import_parsed(&mut history.state().conn, &parsed(plays)).unwrap();
        // About a second. Comparing every pair took minutes.
        assert!(started.elapsed() < Duration::from_secs(30));
        assert_eq!(record.plays, 5_002);

        assert_eq!(
            main_of(&history, "yt:00000005000").as_deref(),
            Some("yt:00000000007")
        );
        // The song takes over from the video that was there before.
        assert_eq!(
            main_of(&history, "yt:native").as_deref(),
            Some("yt:00000005001")
        );
        assert_eq!(main_of(&history, "yt:00000000008"), None);
    }

    #[test]
    fn imported_songs_link_as_heard_ones_do() {
        let history = History::open_in_memory().unwrap();
        let plays = vec![
            play(1, "Tune", "Band", "a", true),
            // Another band of that name: its song stays apart, its video links.
            play(2, "Tune", "BAND", "b", true),
            play(3, "Tune (Official Video)", "Band", "c", false),
            // Titles in two scripts have to agree on both.
            play(4, "\u{7fa4}\u{9752} - Gunjo", "Duo", "d", true),
            play(
                5,
                "\u{7fa4}\u{9752} - Gunjo - Ultramarine",
                "Duo",
                "d",
                false,
            ),
            play(6, "\u{7fa4}\u{9752} - Other", "Duo", "d", false),
            play(7, "Gunjo", "Duo", "d", false),
        ];
        import_parsed(&mut history.state().conn, &parsed(plays)).unwrap();
        for (song, main) in [
            (1, None),
            (2, None),
            (3, Some(1)),
            (4, None),
            (5, Some(4)),
            (6, None),
            (7, Some(4)),
        ] {
            assert_eq!(
                main_of(&history, &format!("yt:{song:011}")),
                main.map(|n: usize| format!("yt:{n:011}")),
                "song {song}"
            );
        }
    }

    #[test]
    fn a_song_kept_separate_is_not_linked_into() {
        let history = History::open_in_memory().unwrap();
        history
            .record(&heard("yt:native", "Tune", "Band", "a"))
            .unwrap();
        history.unlink_song("yt:native").unwrap();
        let plays = vec![play(1, "Tune", "Band", "a", true)];
        import_parsed(&mut history.state().conn, &parsed(plays)).unwrap();
        assert_eq!(main_of(&history, "yt:00000000001"), None);
        assert_eq!(main_of(&history, "yt:native"), None);
    }

    #[test]
    fn an_import_never_renames_an_artist() {
        let history = History::open_in_memory().unwrap();
        history
            .record(&heard("yt:native", "Tune", "Beyonc\u{e9}", "a"))
            .unwrap();
        let names = || -> Vec<String> {
            let state = history.state();
            let conn = &state.conn;
            let mut stmt = conn
                .prepare("SELECT name FROM artists ORDER BY id")
                .unwrap();
            let names = stmt.query_map([], |row| row.get(0)).unwrap();
            names.collect::<rusqlite::Result<_>>().unwrap()
        };
        let plays = vec![
            play(1, "Other", "Somebody Else", "a", true),
            play(2, "Another", "New", "b", true),
            play(3, "One More", "Renamed", "b", true),
        ];
        let record = import_parsed(&mut history.state().conn, &parsed(plays)).unwrap();
        assert_eq!(names(), ["Beyonc\u{e9}", "New"]);
        history.undo_import(record.id).unwrap();
        assert_eq!(names(), ["Beyonc\u{e9}"]);
    }

    #[test]
    fn a_bare_name_finds_the_one_channel_called_that() {
        let history = History::open_in_memory().unwrap();
        let state = history.state();
        let conn = &state.conn;
        let artist = |name: &str, channel_id: Option<&str>| {
            let channel_id = channel_id.map(channel);
            let name = name.to_string();
            import_artist(conn, &HeardArtist { name, channel_id }).unwrap()
        };
        let bare = artist("Band", None);
        assert_eq!(artist("band", Some("a")), bare, "takes over the row");
        assert_eq!(artist("BAND", None), bare);
        let second = artist("Band", Some("b"));
        assert_ne!(second, bare);
        assert_eq!(artist("Band", Some("a")), bare);
        // Two channels now, so the name alone is neither of them.
        let neither = artist("Band", None);
        assert!(neither != bare && neither != second);
        assert_eq!(artist("Band", None), neither);
        assert_ne!(artist("Band", Some("c")), neither);
    }

    #[test]
    fn an_import_waiting_on_a_clear_writes_nothing() {
        let history = History::open_in_memory().unwrap();
        let file = parsed(vec![play(1, "Tune", "Band", "a", true)]);
        *history.preview() = Some(("token".into(), Arc::new(file)));

        let clearing = history.state();
        let import = std::thread::spawn({
            let history = history.clone();
            move || history.import_takeout_token("token")
        });
        // Time for the import to reach the lock. `clear` then drops the preview.
        std::thread::sleep(Duration::from_millis(200));
        *history.preview() = None;
        drop(clearing);

        assert!(import.join().unwrap().is_err());
        assert!(history.imports().unwrap().is_empty());
    }
}

//! Song version linking: automatic title-key matching, YouTube counterpart
//! merging, album promotion, and manual Match Songs link/unlink actions.

use rusqlite::{params, Connection, OptionalExtension};

use super::{upsert_song, HeardSong, History, LinkBy, Result, SongKind};
use crate::history::title;

impl History {
    /// Links `source_track_id` to `target` (inserting `target` if it has never
    /// been played yet) and marks the link with `by` (`LinkBy::User` or
    /// `LinkBy::Model`).
    pub fn link_song(&self, source_track_id: &str, target: &HeardSong, by: LinkBy) -> Result<()> {
        let mut state = self.state();
        let conn = &mut state.conn;
        let tx = conn.transaction()?;

        let Some(source_id): Option<i64> = tx
            .query_row(
                "SELECT id FROM songs WHERE track_id = ?1",
                [source_track_id],
                |row| row.get(0),
            )
            .optional()?
        else {
            return Ok(());
        };

        let target_row = upsert_song(&tx, target)?;
        let target_id = target_row.id;

        if target_id == source_id {
            // Same track id (for example a video-only release matched on the
            // artist's profile): keep the refreshed metadata and mark reviewed
            // so it leaves the unmatched queue. Unlike 'none', other versions
            // may still link to it.
            tx.execute(
                "UPDATE songs SET version_of = NULL, version_by = 'reviewed' WHERE id = ?1",
                [source_id],
            )?;
            tx.commit()?;
            return Ok(());
        }

        // Collapse to the target's canonical song so links stay one hop deep.
        let canonical: i64 = tx.query_row(
            "SELECT COALESCE(version_of, id) FROM songs WHERE id = ?1",
            [target_id],
            |row| row.get(0),
        )?;

        if canonical == source_id {
            // `target_id` was previously a version pointing to `source_id`.
            // Promote `target_id` to canonical and move `source_id` and its
            // siblings under `target_id`.
            tx.execute(
                "UPDATE songs SET version_of = NULL, version_by = 'rule' WHERE id = ?1",
                [target_id],
            )?;
            tx.execute(
                "UPDATE songs SET version_of = ?1, version_by = ?2 WHERE id = ?3",
                params![target_id, by.as_str(), source_id],
            )?;
            tx.execute(
                "UPDATE songs SET version_of = ?1 WHERE version_of = ?2 AND id <> ?1",
                params![target_id, source_id],
            )?;
        } else {
            tx.execute(
                "UPDATE songs SET version_by = 'rule' WHERE id = ?1 AND version_by = 'none'",
                [canonical],
            )?;
            tx.execute(
                "UPDATE songs SET version_of = ?1, version_by = ?2 WHERE id = ?3",
                params![canonical, by.as_str(), source_id],
            )?;
            tx.execute(
                "UPDATE songs SET version_of = ?1 WHERE version_of = ?2",
                params![canonical, source_id],
            )?;
        }

        tx.commit()?;
        Ok(())
    }

    /// Removes a song's link (or marks an unlinked song as "keep separate") so
    /// it stays unlinked and leaves the match review queue.
    pub fn unlink_song(&self, track_id: &str) -> Result<()> {
        let state = self.state();
        let conn = &state.conn;
        conn.execute(
            "UPDATE songs SET version_of = NULL, version_by = 'none' WHERE track_id = ?1",
            [track_id],
        )?;
        Ok(())
    }

    /// Restores songs previously marked "keep separate" back to the review queue.
    /// Songs whose details the listener confirmed ('reviewed') stay out of it.
    pub fn restore_dismissed(&self) -> Result<()> {
        let state = self.state();
        let conn = &state.conn;
        conn.execute(
            "UPDATE songs SET version_by = 'rule' WHERE version_of IS NULL AND version_by = 'none'",
            [],
        )?;
        Ok(())
    }
}

/// Every song `?1` leads, and the other kinds led by an artist named `?2`. Both
/// halves go through an index: an `OR` across the two tables would read every
/// song.
/// It stops at `MAX_COMPARED` songs, since each has its title worked out.
const SONGS_BY_ARTIST: &str =
    "SELECT COALESCE(s.version_of, s.id), s.title, s.duration_s, s.album IS NOT NULL
     FROM song_artists sa
     JOIN songs s ON s.id = sa.song
     LEFT JOIN songs root ON root.id = s.version_of
     WHERE sa.artist IN (
         SELECT id FROM artists WHERE id = ?1
         UNION
         SELECT id FROM artists WHERE lower(name) = lower(?2)
       )
       AND (sa.artist = ?1 OR s.kind <> ?4)
       AND sa.position = 0 AND s.id <> ?3
       AND s.version_by <> 'none'
       AND COALESCE(root.version_by, 'rule') <> 'none'
     ORDER BY s.id
     LIMIT ?5";

const MAX_COMPARED: u32 = 5_000;

/// Links a song heard for the first time to one already known with the same
/// title and main artist, so a song, its video and a local copy are one song
/// in Recap. Done once per song: the link is kept, not worked out again.
///
/// Songs marked "keep separate" (`version_by = 'none'`) are never linked into.
/// A song (with an album) more than 30 seconds longer than its video (no album)
/// is treated as another cut and kept apart. Videos often run longer because of
/// an intro or ending, so the check is one-way.
pub(super) fn link_version(
    conn: &Connection,
    id: i64,
    song: &HeardSong,
    kind: SongKind,
    artist: Option<i64>,
) -> rusqlite::Result<()> {
    let (Some(artist), Some(named)) = (artist, song.artists.first()) else {
        return Ok(());
    };
    let own_by: String =
        conn.query_row("SELECT version_by FROM songs WHERE id = ?1", [id], |row| {
            row.get(0)
        })?;
    if own_by == "none" || own_by == "reviewed" {
        return Ok(());
    }

    let cur_dur = song.duration_ms.map(super::to_seconds);
    let cur_has_album = song.album.is_some();
    // Same artist id matches everything (including multiple releases under one
    // Topic channel). Across different channel ids with the same name, only
    // link across kinds (e.g. a music video on an artist's regular channel to
    // the song on their separate "- Topic" channel) so two distinct bands that
    // share a name do not merge their album songs.
    let mut others = conn.prepare_cached(SONGS_BY_ARTIST)?;
    let own_title = title::Analysed::new(&song.title, &named.name);
    let mut rows = others.query(params![artist, named.name, id, kind.as_str(), MAX_COMPARED])?;
    while let Some(row) = rows.next()? {
        let other_title: String = row.get(1)?;
        if !own_title.same_as(&title::Analysed::new(&other_title, &named.name)) {
            continue;
        }
        let other_dur: Option<u32> = row.get(2)?;
        let other_has_album: bool = row.get(3)?;
        if let (Some(a), Some(b)) = (cur_dur, other_dur) {
            let too_long = match (cur_has_album, other_has_album) {
                (true, false) => a > b.saturating_add(30),
                (false, true) => b > a.saturating_add(30),
                (true, true) => a.abs_diff(b) > 30,
                (false, false) => false,
            };
            if too_long {
                continue;
            }
        }
        set_rule_link(conn, id, row.get(0)?)?;
        break;
    }
    Ok(())
}

/// `link_version` for a song new to an import, which has already found the ones
/// that share its title in its `TitleIndex`. No lengths to compare: a Takeout
/// entry has none.
pub(super) fn link_imported(
    conn: &Connection,
    id: i64,
    kind: SongKind,
    artist: i64,
    same_title: &[i64],
) -> rusqlite::Result<()> {
    let mut main_song = conn.prepare_cached(
        "SELECT COALESCE(s.version_of, s.id)
         FROM songs s
         JOIN song_artists sa ON sa.song = s.id AND sa.position = 0
         LEFT JOIN songs root ON root.id = s.version_of
         WHERE s.id = ?1
           AND (sa.artist = ?2 OR s.kind <> ?3)
           AND s.version_by <> 'none'
           AND COALESCE(root.version_by, 'rule') <> 'none'",
    )?;
    for other in same_title {
        let found = main_song
            .query_row(params![other, artist, kind.as_str()], |row| row.get(0))
            .optional()?;
        if let Some(main) = found {
            return set_rule_link(conn, id, main);
        }
    }
    Ok(())
}

fn set_rule_link(conn: &Connection, id: i64, main: i64) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE songs SET version_of = ?1, version_by = 'rule' WHERE id = ?2",
        [main, id],
    )?;
    Ok(())
}

/// Links `id` to the song YouTube Music named as its counterpart, when that
/// one has been heard: YouTube's own word beats a title match. The two groups
/// become one, under the counterpart's main song, unless either side carries a
/// decision of the listener's. A song they reviewed can still gain versions.
pub(super) fn link_counterpart(
    conn: &Connection,
    id: i64,
    counterpart: &str,
) -> rusqlite::Result<()> {
    let roots: Option<(i64, i64, String, String)> = conn
        .query_row(
            "SELECT COALESCE(s.version_of, s.id), COALESCE(c.version_of, c.id),
                    s.version_by, c.version_by
             FROM songs s, songs c WHERE s.id = ?1 AND c.track_id = ?2",
            params![id, counterpart],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()?;
    let Some((mine, theirs, s_by, c_by)) = roots else {
        return Ok(());
    };
    let decided = |by: &str| matches!(by, "none" | "user" | "model");
    if mine == theirs || decided(&s_by) || decided(&c_by) {
        return Ok(());
    }
    // Respect manual or dismissed decisions anywhere in `mine`'s group, and
    // dismissed status on `theirs`'s canonical root.
    let mine_locked: bool = conn.query_row(
        "SELECT EXISTS(
           SELECT 1 FROM songs
           WHERE (id = ?1 OR version_of = ?1) AND version_by IN ('none', 'user', 'model', 'reviewed')
         )",
        [mine],
        |row| row.get(0),
    )?;
    let theirs_dismissed: bool = conn.query_row(
        "SELECT EXISTS(
           SELECT 1 FROM songs
           WHERE (id = ?1 OR version_of = ?1) AND version_by = 'none'
         )",
        [theirs],
        |row| row.get(0),
    )?;
    if mine_locked || theirs_dismissed {
        return Ok(());
    }

    conn.execute(
        "UPDATE songs SET version_of = ?2, version_by = 'youtube'
         WHERE id = ?1 OR version_of = ?1",
        [mine, theirs],
    )?;
    Ok(())
}

/// Makes a stronger version the one the others link to, when the one that `id`
/// and its versions link to has no album: a song with an album beats one
/// without, and an official song (`kind = 'song'`, e.g. a Topic track) beats a
/// video. A local file never takes over from an official song. Anything the
/// listener decided in Match songs is left alone.
pub(super) fn prefer_album_version(conn: &Connection, id: i64) -> rusqlite::Result<()> {
    let better: Option<(i64, i64, String)> = conn
        .query_row(
            "SELECT version.id, main.id, version.version_by
             FROM songs s
               JOIN songs main ON main.id = COALESCE(s.version_of, s.id)
               JOIN songs version ON version.version_of = main.id
             WHERE s.id = ?1
               AND main.album IS NULL
               AND version.version_by NOT IN ('user', 'model', 'none', 'reviewed')
               AND main.version_by NOT IN ('user', 'model', 'none', 'reviewed')
               AND NOT (version.kind = 'local' AND main.kind = 'song')
               AND (version.album IS NOT NULL
                 OR (version.kind = 'song' AND main.kind <> 'song'))
             ORDER BY version.album IS NULL, version.kind <> 'song', version.id
             LIMIT 1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    if let Some((version, main, link_by)) = better {
        conn.execute(
            "UPDATE songs SET version_of = NULL, version_by = 'rule' WHERE id = ?1",
            [version],
        )?;
        conn.execute(
            "UPDATE songs SET version_of = ?1, version_by = ?2 WHERE id = ?3",
            params![version, link_by, main],
        )?;
        conn.execute(
            "UPDATE songs SET version_of = ?1 WHERE version_of = ?2 AND id <> ?1",
            [version, main],
        )?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn looking_for_versions_never_reads_a_whole_table() {
        let history = History::open_in_memory().unwrap();
        let state = history.state();
        let conn = &state.conn;
        let plan: Vec<String> = conn
            .prepare(&format!("EXPLAIN QUERY PLAN {SONGS_BY_ARTIST}"))
            .unwrap()
            .query_map(params![1, "Band", 1, "video", MAX_COMPARED], |row| {
                row.get(3)
            })
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        for table in ["sa", "s", "artists"] {
            assert!(
                !plan.iter().any(|step| step == &format!("SCAN {table}")),
                "scans {table}: {plan:#?}"
            );
        }
        assert!(
            plan.iter().any(|step| step.contains("artists_name")),
            "{plan:#?}"
        );
    }
}

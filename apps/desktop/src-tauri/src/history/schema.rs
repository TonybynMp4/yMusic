//! The listening history's tables, as an ordered list of migrations.
//!
//! Unlike the library index, this is data nothing can rebuild, so a schema
//! change never drops a table. Each entry runs once, in order, and
//! `PRAGMA user_version` records how many have run. A change is a new entry at
//! the end; entries already released are never edited.

use rusqlite::Connection;

use super::{HistoryError, Result};

const MIGRATIONS: &[&str] = &[
    // 1: songs, their artists and albums as last heard, and one row per play.
    // `songs.track_id` is the queue's id, kept once so that a play only holds a number.
    // The unique indexes are what makes two artists or albums the same one: the
    // YouTube id when there is one, the name otherwise (with its artist, for an
    // album). Times are in whole seconds. A song has its own cover only when it has no album to take it from.
    // `version_of` links a video or a local copy to the song it is a version of.
    "CREATE TABLE artists (
        id         INTEGER PRIMARY KEY,
        channel_id TEXT,
        name       TEXT NOT NULL
    );
    CREATE UNIQUE INDEX artists_key ON artists (COALESCE(channel_id, lower(name)));
    CREATE INDEX artists_name ON artists (lower(name));
    CREATE TABLE albums (
        id        INTEGER PRIMARY KEY,
        browse_id TEXT,
        title     TEXT NOT NULL,
        artist    INTEGER REFERENCES artists (id),
        cover     TEXT
    );
    CREATE UNIQUE INDEX albums_key
        ON albums (COALESCE(browse_id, lower(title) || char(31) || COALESCE(artist, '')));
    CREATE INDEX albums_title ON albums (lower(title));
    CREATE TABLE songs (
        id          INTEGER PRIMARY KEY,
        track_id    TEXT NOT NULL UNIQUE,
        title       TEXT NOT NULL,
        album       INTEGER REFERENCES albums (id),
        duration_s  INTEGER,
        cover       TEXT,
        version_of  INTEGER REFERENCES songs (id)
    );
    CREATE INDEX songs_version_of ON songs (version_of);
    CREATE TABLE song_artists (
        song     INTEGER NOT NULL REFERENCES songs (id),
        artist   INTEGER NOT NULL REFERENCES artists (id),
        position INTEGER NOT NULL,
        PRIMARY KEY (song, artist)
    ) WITHOUT ROWID;
    CREATE INDEX song_artists_artist ON song_artists (artist);
    CREATE TABLE listens (
        id          INTEGER PRIMARY KEY,
        song        INTEGER NOT NULL REFERENCES songs (id),
        started_at  INTEGER NOT NULL,
        listened_s  INTEGER NOT NULL,
        utc_offset_minutes INTEGER NOT NULL,
        counted     INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX listens_play ON listens (started_at, song);",
    // 2: how `version_of` was decided: 'rule' (automatic), 'user' (confirmed
    // by the listener), 'model' (suggested by the model, confirmed by the
    // listener), 'youtube' (YouTube's own counterpart), 'reviewed' (confirmed as
    // the song it is, but open to versions), or 'none' (explicitly kept separate).
    "ALTER TABLE songs ADD COLUMN version_by TEXT NOT NULL DEFAULT 'rule';",
    // 3: imported play batches (Google Takeout YouTube Music history, etc.)
    // so an import can be undone cleanly without touching plays recorded by yMusic.
    "CREATE TABLE imports (
        id          INTEGER PRIMARY KEY,
        service     TEXT NOT NULL,
        imported_at INTEGER NOT NULL,
        file_name   TEXT NOT NULL
    );
    ALTER TABLE listens ADD COLUMN import_id INTEGER REFERENCES imports (id);
    CREATE INDEX listens_import ON listens (import_id);",
    // 4: index listens by song for fast per-song counts, and record whether a
    // song row is an official song ('song', e.g. has an album or came from a
    // YouTube Music "- Topic" channel), a video ('video'), or a local file ('local').
    "CREATE INDEX listens_song ON listens (song);
    ALTER TABLE songs ADD COLUMN kind TEXT NOT NULL DEFAULT 'video';
    UPDATE songs SET kind = 'local' WHERE track_id LIKE 'local:%';
    UPDATE songs SET kind = 'song' WHERE album IS NOT NULL AND track_id NOT LIKE 'local:%';",
    // 5: an artist's own picture, as a URL, once Recap has asked YouTube for it.
    "ALTER TABLE artists ADD COLUMN picture TEXT;",
];

/// Brings `conn` up to the latest schema. A database from a newer build is
/// refused rather than guessed at, since writing to it could lose its data.
pub fn migrate(conn: &mut Connection) -> Result<()> {
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    // Deleted rows are overwritten, so a cleared history is gone from the file.
    conn.pragma_update(None, "secure_delete", "ON")?;
    // Recap adds plays up in a temporary table, which has no need of a disk.
    conn.pragma_update(None, "temp_store", "MEMORY")?;

    let found: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    let found = usize::try_from(found).unwrap_or(0);
    if found > MIGRATIONS.len() {
        return Err(HistoryError::Newer {
            found,
            known: MIGRATIONS.len(),
        });
    }
    // SQLite ignores `PRAGMA foreign_keys` inside a transaction. A step that rebuilds
    // a table has to turn them off before this one opens, then run
    // `PRAGMA foreign_key_check`.
    for (index, sql) in MIGRATIONS.iter().enumerate().skip(found) {
        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", index as i64 + 1)?;
        tx.commit()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrates_once_and_is_idempotent() {
        let mut conn = Connection::open_in_memory().unwrap();
        migrate(&mut conn).unwrap();
        migrate(&mut conn).unwrap();
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, MIGRATIONS.len() as i64);
    }

    #[test]
    fn refuses_a_newer_database() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "user_version", MIGRATIONS.len() as i64 + 1)
            .unwrap();
        assert!(matches!(
            migrate(&mut conn),
            Err(HistoryError::Newer { .. })
        ));
    }

    #[test]
    fn upgrades_populated_v1_database_preserving_rows_and_backfilling_kinds() {
        let mut conn = Connection::open_in_memory().unwrap();
        // Apply only migration 1 and populate realistic local, album, and video rows.
        conn.execute_batch(MIGRATIONS[0]).unwrap();
        conn.pragma_update(None, "user_version", 1i64).unwrap();

        conn.execute(
            "INSERT INTO artists (id, channel_id, name) VALUES (1, 'UCband', 'Band')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO albums (id, browse_id, title, artist, cover)
             VALUES (1, 'MPREb_1', 'Record', 1, 'art.jpg')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO songs (id, track_id, title, album, duration_s, cover, version_of)
             VALUES
               (1, 'yt:album_song', 'Tune', 1, 200, NULL, NULL),
               (2, 'yt:video_id', 'Tune (Official Video)', NULL, 210, 'still.jpg', 1),
               (3, 'local:abc', 'Tune', 1, 200, NULL, NULL),
               (4, 'yt:unlinked_vid', 'Clip', NULL, 180, NULL, NULL)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO listens (song, started_at, listened_s, utc_offset_minutes, counted)
             VALUES (1, 1000, 200, 0, 1), (2, 2000, 210, 0, 1), (3, 3000, 200, 0, 1)",
            [],
        )
        .unwrap();

        migrate(&mut conn).unwrap();

        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, MIGRATIONS.len() as i64);

        let rows: Vec<(String, String, String, Option<i64>)> = conn
            .prepare("SELECT track_id, kind, version_by, version_of FROM songs ORDER BY id")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        assert_eq!(
            rows,
            vec![
                ("yt:album_song".into(), "song".into(), "rule".into(), None),
                ("yt:video_id".into(), "video".into(), "rule".into(), Some(1)),
                ("local:abc".into(), "local".into(), "rule".into(), None),
                (
                    "yt:unlinked_vid".into(),
                    "video".into(),
                    "rule".into(),
                    None
                ),
            ]
        );
        let listen_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM listens", [], |r| r.get(0))
            .unwrap();
        assert_eq!(listen_count, 3);
    }
}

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
}

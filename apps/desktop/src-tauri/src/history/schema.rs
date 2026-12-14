//! The listening history's tables, as an ordered list of migrations.
//!
//! Unlike the library index, this is data nothing can rebuild, so a schema
//! change never drops a table. Each entry runs once, in order, and
//! `PRAGMA user_version` records how many have run. A change is a new entry at
//! the end; entries already released are never edited.

use rusqlite::Connection;

const MIGRATIONS: &[&str] = &[
    // 1: one row per song heard, and the song as it was last heard.
    "CREATE TABLE songs (
        id          TEXT PRIMARY KEY,
        title       TEXT NOT NULL,
        artists     TEXT NOT NULL,
        album       TEXT,
        album_id    TEXT,
        duration_ms INTEGER,
        thumbnails  TEXT NOT NULL
    );
    CREATE TABLE listens (
        id          INTEGER PRIMARY KEY,
        song        TEXT NOT NULL REFERENCES songs (id),
        started_at  INTEGER NOT NULL,
        listened_ms INTEGER NOT NULL,
        counted     INTEGER NOT NULL
    );
    CREATE INDEX listens_started_at ON listens (started_at);",
];

/// Brings `conn` up to the latest schema. A database from a newer build is
/// refused rather than guessed at, since writing to it could lose its data.
pub fn migrate(conn: &mut Connection) -> rusqlite::Result<()> {
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "foreign_keys", "ON")?;

    let found: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    let found = usize::try_from(found).unwrap_or(0);
    if found > MIGRATIONS.len() {
        return Err(rusqlite::Error::InvalidParameterName(format!(
            "the listening history is at version {found}, newer than this build knows ({})",
            MIGRATIONS.len()
        )));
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
        assert!(migrate(&mut conn).is_err());
    }
}

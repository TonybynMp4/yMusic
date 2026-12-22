//! The titles an import has come across, by artist. A Takeout file can hold
//! thousands of songs by one artist, and working out every title they have for
//! each new song would keep the history locked for minutes.

use std::collections::HashMap;

use rusqlite::Connection;

use super::title::Analysed;

/// How many titles a new song is compared with at most. A real one shares its
/// title with a handful.
const MAX_COMPARED: usize = 256;

const SONGS_OF_ARTIST: &str = "SELECT s.id, s.title FROM song_artists sa
     JOIN songs s ON s.id = sa.song
     WHERE sa.artist = ?1 AND sa.position = 0
     ORDER BY s.id";

const SONGS_OF_NAME: &str = "SELECT s.id, s.title FROM song_artists sa
     JOIN songs s ON s.id = sa.song
     WHERE sa.artist IN (SELECT id FROM artists WHERE lower(name) = lower(?1))
       AND sa.position = 0
     ORDER BY s.id";

/// Song ids, oldest first, under each of `Analysed::lookups`.
type Titles = HashMap<String, Vec<i64>>;

/// Holds the songs of each artist asked about: those already in the history,
/// read the first time, and those added since.
#[derive(Default)]
pub(super) struct TitleIndex {
    titles: HashMap<i64, Analysed>,
    by_artist: HashMap<i64, Titles>,
    /// Two channels can share a name, so these are kept apart from the above.
    by_name: HashMap<String, Titles>,
}

impl TitleIndex {
    /// The songs with the title `own` whose main artist is `artist` or has the
    /// name `name`, oldest first.
    pub(super) fn find(
        &mut self,
        conn: &Connection,
        artist: i64,
        name: &str,
        own: &Analysed,
    ) -> rusqlite::Result<Vec<i64>> {
        if !self.by_artist.contains_key(&artist) {
            let songs = self.read(conn, SONGS_OF_ARTIST, artist, name)?;
            self.by_artist.insert(artist, songs);
        }
        // SQLite's lower() leaves everything but ASCII alone.
        let lower = name.to_ascii_lowercase();
        if !self.by_name.contains_key(&lower) {
            let songs = self.read(conn, SONGS_OF_NAME, name, name)?;
            self.by_name.insert(lower.clone(), songs);
        }

        let (of_artist, of_name) = (&self.by_artist[&artist], &self.by_name[&lower]);
        let mut found: Vec<i64> = own
            .lookups()
            .flat_map(|key| [of_artist.get(key), of_name.get(key)])
            .flatten()
            .flat_map(|ids| ids.iter().take(MAX_COMPARED))
            .copied()
            .collect();
        found.sort_unstable();
        found.dedup();
        found.truncate(MAX_COMPARED);
        found.retain(|id| own.same_as(&self.titles[id]));
        Ok(found)
    }

    /// Adds a song whose main artist's row is `artist`, called `row_name`.
    /// Artists nobody asked about are read with it once somebody does.
    pub(super) fn add(&mut self, id: i64, artist: i64, row_name: &str, title: Analysed) {
        let by_name = self.by_name.get_mut(&row_name.to_ascii_lowercase());
        let by_artist = self.by_artist.get_mut(&artist);
        for songs in [by_artist, by_name].into_iter().flatten() {
            file_under(songs, id, &title);
        }
        self.titles.insert(id, title);
    }

    fn read(
        &mut self,
        conn: &Connection,
        sql: &str,
        of: impl rusqlite::ToSql,
        name: &str,
    ) -> rusqlite::Result<Titles> {
        let mut songs = Titles::new();
        let mut stmt = conn.prepare_cached(sql)?;
        let mut rows = stmt.query([of])?;
        while let Some(row) = rows.next()? {
            let id = row.get(0)?;
            let title: String = row.get(1)?;
            let title = self
                .titles
                .entry(id)
                .or_insert_with(|| Analysed::new(&title, name));
            file_under(&mut songs, id, title);
        }
        Ok(songs)
    }
}

fn file_under(songs: &mut Titles, id: i64, title: &Analysed) {
    for key in title.lookups() {
        songs.entry(key.clone()).or_default().push(id);
    }
}

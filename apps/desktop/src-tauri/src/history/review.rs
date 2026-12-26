//! Queries backing the Match Songs review dialog and Recap's unmatched counter.

use std::collections::{BTreeMap, HashMap};

use super::{
    HeardArtist, HeardSong, History, LinkSource, LinkedGroup, LinkedVersion, MatchReviewList,
    Result, ReviewSong, SongKind,
};

/// Which songs `s` still need a match: a video or a local file that stands on
/// its own, was not decided on, and has no official song among its versions.
const UNMATCHED: &str = "s.version_of IS NULL
    AND s.version_by NOT IN ('none', 'reviewed')
    AND s.kind <> 'song'
    AND NOT EXISTS (SELECT 1 FROM songs v WHERE v.version_of = s.id AND v.kind = 'song')";

impl History {
    /// Fast count of unlinked videos and local files for Recap's "Match songs"
    /// button, without loading artists or link groups.
    pub fn unmatched_count(&self) -> Result<u32> {
        let state = self.state();
        let conn = &state.conn;
        let count: u32 = conn.query_row(
            &format!(
                "SELECT COUNT(*) FROM songs s
                 WHERE {UNMATCHED} AND EXISTS (SELECT 1 FROM listens l WHERE l.song = s.id)"
            ),
            [],
            |row| row.get(0),
        )?;
        Ok(count)
    }

    /// Unlinked videos and local files plus grouped existing links, computed in
    /// a single pass over `listens` with one batched artist query.
    pub fn review_songs(&self) -> Result<MatchReviewList> {
        let state = self.state();
        let conn = &state.conn;

        let mut unmatched_stmt = conn.prepare(&format!(
            "WITH counts AS (
               SELECT song, SUM(counted) AS n, SUM(listened_s) AS s
               FROM listens GROUP BY song
             )
             SELECT s.id, s.track_id, s.title, al.title, al.browse_id, s.duration_s * 1000,
               COALESCE(al.cover, s.cover), s.kind, c.n, c.s * 1000
             FROM counts c
               JOIN songs s ON s.id = c.song
               LEFT JOIN albums al ON al.id = s.album
             WHERE {UNMATCHED}
             ORDER BY c.n DESC, c.s DESC, s.id DESC",
        ))?;
        let mut unmatched_rows = unmatched_stmt
            .query_map([], |row| {
                let kind_str: String = row.get(7)?;
                Ok((
                    row.get::<_, i64>(0)?,
                    ReviewSong {
                        song: HeardSong {
                            id: row.get(1)?,
                            title: row.get(2)?,
                            artists: Vec::new(),
                            album: row.get(3)?,
                            album_id: row.get(4)?,
                            duration_ms: row.get(5)?,
                            cover: row.get(6)?,
                        },
                        kind: SongKind::from_db(&kind_str),
                        listens: row.get(8)?,
                        listened_ms: row.get(9)?,
                    },
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        let mut linked_stmt = conn.prepare(
            "WITH counts AS (
               SELECT song, SUM(counted) AS n, SUM(listened_s) AS s
               FROM listens GROUP BY song
             )
             SELECT s.id, s.track_id, s.title, sal.title, sal.browse_id, s.duration_s * 1000,
               COALESCE(sal.cover, s.cover), s.kind, s.version_by,
               COALESCE(sc.n, 0), COALESCE(sc.s, 0) * 1000,
               t.id, t.track_id, t.title, tal.title, tal.browse_id, t.duration_s * 1000,
               COALESCE(tal.cover, t.cover), t.kind, COALESCE(tc.n, 0)
             FROM songs s
               JOIN songs t ON t.id = s.version_of
               LEFT JOIN albums sal ON sal.id = s.album
               LEFT JOIN albums tal ON tal.id = t.album
               LEFT JOIN counts sc ON sc.song = s.id
               LEFT JOIN counts tc ON tc.song = t.id
             ORDER BY t.id, COALESCE(sc.n, 0) DESC, s.id DESC",
        )?;

        let raw_linked = linked_stmt
            .query_map([], |row| {
                let kind_str: String = row.get(7)?;
                let by_str: String = row.get(8)?;
                let target_kind_str: String = row.get(18)?;
                Ok((
                    row.get::<_, i64>(0)?,
                    LinkedVersion {
                        song: HeardSong {
                            id: row.get(1)?,
                            title: row.get(2)?,
                            artists: Vec::new(),
                            album: row.get(3)?,
                            album_id: row.get(4)?,
                            duration_ms: row.get(5)?,
                            cover: row.get(6)?,
                        },
                        kind: SongKind::from_db(&kind_str),
                        by: LinkSource::from_db(&by_str),
                        listens: row.get(9)?,
                        listened_ms: row.get(10)?,
                    },
                    row.get::<_, i64>(11)?,
                    HeardSong {
                        id: row.get(12)?,
                        title: row.get(13)?,
                        artists: Vec::new(),
                        album: row.get(14)?,
                        album_id: row.get(15)?,
                        duration_ms: row.get(16)?,
                        cover: row.get(17)?,
                    },
                    SongKind::from_db(&target_kind_str),
                    row.get::<_, u32>(19)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        // Load all needed artists in a single query rather than N+1 lookups.
        let mut artists_by_song: HashMap<i64, Vec<HeardArtist>> = HashMap::new();
        let mut artist_stmt = conn.prepare(&format!(
            "SELECT sa.song, ar.name, ar.channel_id
             FROM song_artists sa
             JOIN artists ar ON ar.id = sa.artist
             WHERE sa.song IN (
               SELECT id FROM songs WHERE version_of IS NOT NULL
               UNION
               SELECT version_of FROM songs WHERE version_of IS NOT NULL
               UNION
               SELECT s.id FROM songs s WHERE {UNMATCHED}
             )
             ORDER BY sa.song, sa.position",
        ))?;
        let mut artist_rows = artist_stmt.query([])?;
        while let Some(row) = artist_rows.next()? {
            let sid: i64 = row.get(0)?;
            artists_by_song.entry(sid).or_default().push(HeardArtist {
                name: row.get(1)?,
                channel_id: row.get(2)?,
            });
        }

        for (id, item) in &mut unmatched_rows {
            if let Some(list) = artists_by_song.get(id) {
                item.song.artists = list.clone();
            }
        }

        let mut groups_by_target: BTreeMap<i64, LinkedGroup> = BTreeMap::new();
        for (sid, mut ver, tid, mut target, target_kind, target_listens) in raw_linked {
            if let Some(list) = artists_by_song.get(&sid) {
                ver.song.artists = list.clone();
            }
            let group = match groups_by_target.entry(tid) {
                std::collections::btree_map::Entry::Occupied(e) => e.into_mut(),
                std::collections::btree_map::Entry::Vacant(e) => {
                    if let Some(list) = artists_by_song.get(&tid) {
                        target.artists = list.clone();
                    }
                    e.insert(LinkedGroup {
                        target,
                        target_kind,
                        target_listens,
                        total_listens: target_listens,
                        versions: Vec::new(),
                    })
                }
            };
            group.total_listens = group.total_listens.saturating_add(ver.listens);
            group.versions.push(ver);
        }
        let mut linked: Vec<LinkedGroup> = groups_by_target.into_values().collect();
        linked.sort_by(|a, b| {
            b.total_listens
                .cmp(&a.total_listens)
                .then_with(|| b.versions.len().cmp(&a.versions.len()))
        });

        let dismissed: u32 = conn.query_row(
            "SELECT COUNT(*) FROM songs WHERE version_of IS NULL AND version_by = 'none'",
            [],
            |row| row.get(0),
        )?;

        Ok(MatchReviewList {
            unmatched: unmatched_rows.into_iter().map(|(_, s)| s).collect(),
            linked,
            dismissed,
        })
    }
}

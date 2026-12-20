//! The listening history: what gets recorded, and the Recap built from it.

use ymusic_lib::history::{HeardArtist, HeardSong, History, Listen, RecapRange};

const MINUTE: i64 = 60_000;
const DAY: i64 = 24 * 60 * MINUTE;

fn song(id: &str, title: &str, artist: (&str, Option<&str>), album: Option<&str>) -> HeardSong {
    HeardSong {
        id: id.into(),
        title: title.into(),
        artists: vec![HeardArtist {
            name: artist.0.into(),
            channel_id: artist.1.map(Into::into),
        }],
        album: album.map(Into::into),
        album_id: None,
        duration_ms: Some(200_000),
        cover: None,
    }
}

fn listen(song: &HeardSong, started_at: i64, listened_ms: u32) -> Listen {
    Listen {
        song: song.clone(),
        started_at,
        listened_ms,
    }
}

fn all_time() -> RecapRange {
    RecapRange {
        from: 0,
        to: i64::MAX,
        utc_offset_minutes: 0,
        limit: 5,
    }
}

#[test]
fn youtube_and_local_songs_both_count() {
    let history = History::open_in_memory().unwrap();
    let yt = song("yt:abc", "Online", ("Band", Some("UCband")), Some("Record"));
    let local = song("local:123", "On disk", ("Band", None), Some("Record"));
    history.record(&listen(&yt, DAY, 200_000)).unwrap();
    history
        .record(&listen(&yt, DAY + 10 * MINUTE, 150_000))
        .unwrap();
    history
        .record(&listen(&local, DAY + 20 * MINUTE, 100_000))
        .unwrap();

    let recap = history.recap(&all_time()).unwrap();
    assert_eq!(recap.listens, 3);
    assert_eq!(recap.songs, 2);
    assert_eq!(recap.listened_ms, 450_000);
    assert_eq!(recap.top_songs[0].song.id, "yt:abc");
    assert_eq!(recap.top_songs[0].listens, 2);
    assert_eq!(recap.top_songs[1].song.id, "local:123");
    assert_eq!(recap.first_listen_at, Some(DAY));
}

#[test]
fn a_skip_is_not_kept() {
    let history = History::open_in_memory().unwrap();
    let skipped = song("yt:skip", "Skipped", ("Someone", None), None);
    history.record(&listen(&skipped, DAY, 10_000)).unwrap();
    history.record(&listen(&skipped, DAY, 0)).unwrap();

    let recap = history.recap(&all_time()).unwrap();
    assert_eq!(recap.listens, 0);
    assert_eq!(recap.listened_ms, 0);
    assert_eq!(recap.first_listen_at, None);
}

#[test]
fn an_album_gives_its_songs_their_cover() {
    let history = History::open_in_memory().unwrap();
    let mut one = song("yt:1", "One", ("Band", None), Some("Record"));
    one.album_id = Some("MPREb_1".into());
    one.cover = Some("record.jpg".into());
    let mut video = song("yt:2", "Video", ("Other", None), None);
    video.cover = Some("frame.jpg".into());
    history.record(&listen(&one, DAY, 150_000)).unwrap();
    history.record(&listen(&one, DAY, 150_000)).unwrap();
    history.record(&listen(&video, DAY, 150_000)).unwrap();
    // Heard again from a list that leaves the album out.
    one.album = None;
    one.album_id = None;
    one.cover = Some("other.jpg".into());
    history.record(&listen(&one, DAY, 150_000)).unwrap();

    let recap = history.recap(&all_time()).unwrap();
    let top = &recap.top_songs[0].song;
    assert_eq!(top.album.as_deref(), Some("Record"));
    assert_eq!(top.album_id.as_deref(), Some("MPREb_1"));
    assert_eq!(top.cover.as_deref(), Some("record.jpg"));
    assert_eq!(top.artists[0].name, "Band");
    assert_eq!(recap.top_songs[1].song.cover.as_deref(), Some("frame.jpg"));
    assert_eq!(recap.top_albums.len(), 1);
    assert_eq!(recap.top_albums[0].listens, 3);
    assert_eq!(recap.top_albums[0].cover.as_deref(), Some("record.jpg"));
    assert_eq!(recap.top_artists[0].cover.as_deref(), Some("record.jpg"));
}

#[test]
fn artists_and_albums_group_across_songs() {
    let history = History::open_in_memory().unwrap();
    let one = song("yt:1", "One", ("Band", Some("UCband")), Some("Record"));
    let two = song("yt:2", "Two", ("Band", Some("UCband")), Some("Record"));
    let other = song("local:9", "Other", ("solo act", None), None);
    let other_again = song("local:8", "Again", ("Solo Act", None), None);
    for (song, at) in [
        (&one, 0),
        (&two, 1),
        (&two, 2),
        (&other, 3),
        (&other_again, 4),
    ] {
        history
            .record(&listen(song, DAY + at * MINUTE, 120_000))
            .unwrap();
    }

    let recap = history.recap(&all_time()).unwrap();
    assert_eq!(recap.artists, 2);
    assert_eq!(recap.top_artists[0].name, "Band");
    assert_eq!(recap.top_artists[0].channel_id.as_deref(), Some("UCband"));
    assert_eq!(recap.top_artists[0].listens, 3);
    // Names without a channel match regardless of case.
    assert_eq!(recap.top_artists[1].listens, 2);
    assert_eq!(recap.top_albums.len(), 1);
    assert_eq!(recap.top_albums[0].title, "Record");
    assert_eq!(recap.top_albums[0].listens, 3);
}

#[test]
fn the_range_and_time_zone_are_respected() {
    let history = History::open_in_memory().unwrap();
    let song = song("yt:1", "One", ("Band", None), None);
    // 23:30 UTC on day 10, which is 00:30 on day 11 an hour east.
    history
        .record(&listen(
            &song,
            10 * DAY + 23 * 60 * MINUTE + 30 * MINUTE,
            120_000,
        ))
        .unwrap();
    history.record(&listen(&song, 20 * DAY, 120_000)).unwrap();

    let early = history
        .recap(&RecapRange {
            from: 0,
            to: 15 * DAY,
            utc_offset_minutes: 60,
            limit: 5,
        })
        .unwrap();
    assert_eq!(early.listens, 1);
    assert_eq!(early.days.len(), 1);
    assert_eq!(early.days[0].day, 11);
    assert_eq!(early.hours[0], 120_000);
    // The start of the whole history, whatever the range.
    assert_eq!(
        early.first_listen_at,
        Some(10 * DAY + 23 * 60 * MINUTE + 30 * MINUTE)
    );
}

#[test]
fn the_history_survives_a_restart_and_clears() {
    // Cargo's own scratch directory, fixed at compile time, rather than `TMPDIR`:
    // CodeQL reports a path read from the environment as user input.
    let dir = std::path::Path::new(env!("CARGO_TARGET_TMPDIR"))
        .join(format!("ymusic-history-{}", std::process::id()));
    let path = dir.join("userdata.sqlite3");
    let _ = std::fs::remove_dir_all(&dir);
    {
        let history = History::open(&path).unwrap();
        let song = song("yt:1", "One", ("Band", None), None);
        history.record(&listen(&song, DAY, 120_000)).unwrap();
    }
    let history = History::open(&path).unwrap();
    assert_eq!(history.recap(&all_time()).unwrap().listens, 1);
    history.clear().unwrap();
    assert_eq!(history.recap(&all_time()).unwrap().listens, 0);
    drop(history);
    let _ = std::fs::remove_dir_all(&dir);
}

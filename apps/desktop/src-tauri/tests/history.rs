//! The listening history: what gets recorded, and the Recap built from it.

use ymusic_lib::history::{
    Bucket, HeardArtist, HeardSong, History, LinkBy, LinkSource, Listen, RecapChartRange,
    RecapRange,
};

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
        utc_offset_minutes: 0,
        listened_ms,
        counterpart: None,
    }
}

fn all_time() -> RecapRange {
    RecapRange {
        from: 0,
        to: i64::MAX,
        limit: 5,
    }
}

fn whole_chart(bucket: Bucket) -> RecapChartRange {
    RecapChartRange {
        from: 0,
        to: i64::MAX,
        bucket,
    }
}

/// A directory for one test's files. It is in Cargo's own scratch directory,
/// fixed at compile time, rather than `TMPDIR`: CodeQL reports a path read from
/// the environment as user input.
fn scratch() -> tempfile::TempDir {
    tempfile::tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap()
}

#[test]
fn youtube_and_local_songs_both_count() {
    let history = History::open_in_memory().unwrap();
    let yt = song(
        "yt:abc",
        "Online",
        ("Band", Some("UCband000000000000000000")),
        Some("Record"),
    );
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
fn a_skip_adds_time_but_not_a_listen() {
    let history = History::open_in_memory().unwrap();
    let skipped = song("yt:skip", "Skipped", ("Someone", None), Some("Record"));
    history.record(&listen(&skipped, DAY, 10_000)).unwrap();
    // Nothing heard at all is not kept, nor a moment too short to round to a second.
    history.record(&listen(&skipped, DAY, 0)).unwrap();
    history.record(&listen(&skipped, 3 * DAY, 400)).unwrap();

    let recap = history.recap(&all_time()).unwrap();
    assert_eq!(recap.listens, 0);
    assert_eq!(recap.songs, 0);
    assert_eq!(recap.artists, 0);
    assert_eq!(recap.listened_ms, 10_000);
    assert_eq!(
        history
            .chart(&whole_chart(Bucket::Day))
            .unwrap()
            .buckets
            .len(),
        1
    );
    assert!(recap.top_songs.is_empty());
    assert!(recap.top_artists.is_empty());
    assert!(recap.top_albums.is_empty());

    // Once the song is heard properly, the skip's time is part of its total.
    history
        .record(&listen(&skipped, DAY + MINUTE, 150_000))
        .unwrap();
    let recap = history.recap(&all_time()).unwrap();
    assert_eq!(recap.top_songs[0].listens, 1);
    assert_eq!(recap.top_songs[0].listened_ms, 160_000);
}

#[test]
fn a_play_grows_as_it_is_heard() {
    let history = History::open_in_memory().unwrap();
    let song = song("yt:1", "One", ("Band", None), None);
    // Saved as it plays, with the last two landing out of order.
    for ms in [10_000, 50_000, 130_000, 120_000] {
        history.record(&listen(&song, DAY, ms)).unwrap();
    }

    let recap = history.recap(&all_time()).unwrap();
    assert_eq!(recap.listens, 1);
    assert_eq!(recap.listened_ms, 130_000);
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
    history
        .record(&listen(&one, DAY + MINUTE, 150_000))
        .unwrap();
    history.record(&listen(&video, DAY, 150_000)).unwrap();
    // Heard again from a list that leaves the album out.
    one.album = None;
    one.album_id = None;
    one.cover = Some("other.jpg".into());
    history
        .record(&listen(&one, DAY + 2 * MINUTE, 150_000))
        .unwrap();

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
fn an_artists_picture_is_kept_across_plays_and_beside_the_cover() {
    let history = History::open_in_memory().unwrap();
    let channel = "UCband000000000000000000";
    let mut one = song("yt:1", "One", ("Band", Some(channel)), None);
    one.cover = Some("frame.jpg".into());
    history.record(&listen(&one, DAY, 150_000)).unwrap();
    let top = || history.recap(&all_time()).unwrap().top_artists.remove(0);
    assert_eq!(top().picture, None);

    history.set_artist_picture(channel, "band.jpg").unwrap();
    history
        .set_artist_picture("UCsomeone", "other.jpg")
        .unwrap();
    history
        .record(&listen(&one, DAY + MINUTE, 150_000))
        .unwrap();
    assert_eq!(top().picture.as_deref(), Some("band.jpg"));
    assert_eq!(top().cover.as_deref(), Some("frame.jpg"));
}

#[test]
fn artists_and_albums_group_across_songs() {
    let history = History::open_in_memory().unwrap();
    let one = song(
        "yt:1",
        "One",
        ("Band", Some("UCband000000000000000000")),
        Some("Record"),
    );
    let two = song(
        "yt:2",
        "Two",
        ("Band", Some("UCband000000000000000000")),
        Some("Record"),
    );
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
    assert_eq!(
        recap.top_artists[0].channel_id.as_deref(),
        Some("UCband000000000000000000")
    );
    assert_eq!(recap.top_artists[0].listens, 3);
    // Names without a channel match regardless of case.
    assert_eq!(recap.top_artists[1].listens, 2);
    assert_eq!(recap.top_albums.len(), 1);
    assert_eq!(recap.top_albums[0].title, "Record");
    assert_eq!(recap.top_albums[0].listens, 3);
}

#[test]
fn local_and_youtube_copies_share_their_artist_and_album() {
    let yt = |id: &str, channel: &str| {
        let mut song = song(id, "Online", ("Band", Some(channel)), Some("Record"));
        song.album_id = Some(format!("MPREb_{channel}"));
        song.cover = Some("online.jpg".into());
        song
    };
    let mut local = song("local:1", "On disk", ("band", None), Some("record"));
    local.cover = Some("disk.jpg".into());

    // Whichever is heard first.
    for order in [[&yt("yt:1", "UC1"), &local], [&local, &yt("yt:1", "UC1")]] {
        let history = History::open_in_memory().unwrap();
        for song in order {
            history.record(&listen(song, DAY, 120_000)).unwrap();
        }
        let recap = history.recap(&all_time()).unwrap();
        assert_eq!(recap.artists, 1);
        assert_eq!(recap.top_artists[0].listens, 2);
        assert_eq!(recap.top_artists[0].channel_id.as_deref(), Some("UC1"));
        assert_eq!(recap.top_albums.len(), 1);
        assert_eq!(recap.top_albums[0].album_id.as_deref(), Some("MPREb_UC1"));
        assert_eq!(recap.top_albums[0].cover.as_deref(), Some("online.jpg"));
    }

    // Two channels with one name: the file can't tell which is meant.
    let history = History::open_in_memory().unwrap();
    for song in [&yt("yt:1", "UC1"), &yt("yt:2", "UC2"), &local] {
        history.record(&listen(song, DAY, 120_000)).unwrap();
    }
    assert_eq!(history.recap(&all_time()).unwrap().artists, 3);
    // Nor can a third channel by that name, heard later, claim the file.
    history
        .record(&listen(&yt("yt:3", "UC3"), DAY + MINUTE, 120_000))
        .unwrap();
    let recap = history.recap(&all_time()).unwrap();
    assert_eq!(recap.artists, 4);
    assert!(recap.top_artists.iter().any(|a| a.channel_id.is_none()));
}

#[test]
fn an_album_under_two_ids_keeps_the_local_copy_apart() {
    let history = History::open_in_memory().unwrap();
    let edition = |id: &str, browse_id: &str| {
        // Titles apart, so the songs don't link as versions of one another.
        let mut song = song(
            id,
            id,
            ("Band", Some("UCband000000000000000000")),
            Some("Record"),
        );
        song.album_id = Some(browse_id.into());
        song
    };
    let local = song("local:1", "On disk", ("band", None), Some("record"));
    for (i, song) in [
        &edition("yt:1", "MPREb_1"),
        &edition("yt:2", "MPREb_2"),
        &local,
        &edition("yt:3", "MPREb_3"),
    ]
    .into_iter()
    .enumerate()
    {
        let at = DAY + i as i64 * 10 * MINUTE;
        history.record(&listen(song, at, 120_000)).unwrap();
    }
    let recap = history.recap(&all_time()).unwrap();
    assert_eq!(recap.artists, 1);
    assert_eq!(recap.top_albums.len(), 4);
    assert!(recap.top_albums.iter().any(|a| a.album_id.is_none()));
}

#[test]
fn the_range_and_time_zone_are_respected() {
    let history = History::open_in_memory().unwrap();
    let song = song("yt:1", "One", ("Band", None), None);
    // 23:30 UTC on day 10, which is 00:30 on day 11 an hour east.
    let mut late = listen(&song, 10 * DAY + 23 * 60 * MINUTE + 30 * MINUTE, 120_000);
    late.utc_offset_minutes = 60;
    history.record(&late).unwrap();
    // The same clock time after the clocks went forward.
    let mut summer = listen(&song, 20 * DAY + 22 * 60 * MINUTE + 30 * MINUTE, 120_000);
    summer.utc_offset_minutes = 120;
    history.record(&summer).unwrap();
    assert_eq!(
        history.chart(&whole_chart(Bucket::Day)).unwrap().hours[0],
        240_000
    );

    let early = history
        .recap(&RecapRange {
            to: 15 * DAY,
            ..all_time()
        })
        .unwrap();
    assert_eq!(early.listens, 1);
    let early_chart = history
        .chart(&RecapChartRange {
            to: 15 * DAY,
            ..whole_chart(Bucket::Day)
        })
        .unwrap();
    assert_eq!(early_chart.buckets.len(), 1);
    assert_eq!(early_chart.buckets[0].start, 11);
    assert_eq!(early_chart.hours[0], 120_000);
    // The start of the whole history, whatever the range.
    assert_eq!(
        early.first_listen_at,
        Some(10 * DAY + 23 * 60 * MINUTE + 30 * MINUTE)
    );
}

#[test]
fn the_history_survives_a_restart_and_clears() {
    let tmp = scratch();
    // Not there yet: opening the history makes it.
    let dir = tmp.path().join("data");
    let path = dir.join("userdata.sqlite3");
    {
        let history = History::open(&path).unwrap();
        let song = song("yt:1", "Private title", ("Band", None), None);
        history.record(&listen(&song, DAY, 120_000)).unwrap();
    }
    let history = History::open(&path).unwrap();
    assert_eq!(history.recap(&all_time()).unwrap().listens, 1);
    history.clear(2 * DAY).unwrap();
    // Nothing is left to read in the files either, with the app still open.
    for file in ["userdata.sqlite3", "userdata.sqlite3-wal"] {
        let bytes = std::fs::read(dir.join(file)).unwrap();
        assert!(!bytes.windows(13).any(|window| window == b"Private title"));
    }
    assert_eq!(history.recap(&all_time()).unwrap().listens, 0);
}

#[test]
fn a_play_under_way_does_not_come_back_after_a_clear() {
    let history = History::open_in_memory().unwrap();
    let song = song("yt:1", "Tune", ("Band", None), None);
    history.record(&listen(&song, DAY, 20_000)).unwrap();
    history.clear(DAY + MINUTE).unwrap();

    history.record(&listen(&song, DAY, 120_000)).unwrap();
    assert_eq!(history.recap(&all_time()).unwrap().listened_ms, 0);

    history
        .record(&listen(&song, DAY + 2 * MINUTE, 120_000))
        .unwrap();
    assert_eq!(history.recap(&all_time()).unwrap().listens, 1);
}

#[test]
fn a_clear_that_fails_halfway_keeps_every_play() {
    let dir = scratch();
    let path = dir.path().join("userdata.sqlite3");
    let history = History::open(&path).unwrap();
    let song = song("yt:1", "Tune", ("Band", None), Some("Record"));
    history.record(&listen(&song, DAY, 120_000)).unwrap();
    // The plays are deleted before the albums, where this stops it.
    let other = rusqlite::Connection::open(&path).unwrap();
    other
        .execute_batch(
            "CREATE TRIGGER stop BEFORE DELETE ON albums
             BEGIN SELECT RAISE(FAIL, 'stopped'); END",
        )
        .unwrap();

    assert!(history.clear(2 * DAY).is_err());
    let recap = history.recap(&all_time()).unwrap();
    assert_eq!((recap.listens, recap.top_albums.len()), (1, 1));

    // Later plays are still saved, the one under way among them.
    history.record(&listen(&song, DAY, 180_000)).unwrap();
    history
        .record(&listen(&song, DAY + 10 * MINUTE, 120_000))
        .unwrap();
    drop(history);
    let history = History::open(&path).unwrap();
    let recap = history.recap(&all_time()).unwrap();
    assert_eq!((recap.listens, recap.listened_ms), (2, 300_000));
}

#[test]
fn a_file_that_cannot_be_opened_is_left_alone() {
    let dir = scratch();
    let path = dir.path().join("userdata.sqlite3");
    let damaged = b"not a database, but long enough for its header to be read. ".repeat(100);
    std::fs::write(&path, &damaged).unwrap();

    assert!(History::open(&path).is_err());
    assert_eq!(std::fs::read(&path).unwrap(), damaged);
}

#[cfg(unix)]
#[test]
fn a_file_that_cannot_be_read_or_written_is_refused() {
    use std::os::unix::fs::PermissionsExt;
    let dir = scratch();
    let path = dir.path().join("userdata.sqlite3");
    let song = song("yt:1", "Tune", ("Band", None), None);
    let history = History::open(&path).unwrap();
    history.record(&listen(&song, DAY, 120_000)).unwrap();
    drop(history);
    let set = |mode| std::fs::set_permissions(&path, std::fs::Permissions::from_mode(mode));

    for mode in [0o000, 0o444] {
        set(mode).unwrap();
        // Root, as in CI, may write to it anyway.
        if std::fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .is_err()
        {
            assert!(History::open(&path).is_err(), "mode {mode:o}");
        }
    }
    set(0o644).unwrap();
    let history = History::open(&path).unwrap();
    assert_eq!(history.recap(&all_time()).unwrap().listens, 1);
}

#[test]
fn an_empty_file_becomes_a_new_history() {
    let dir = scratch();
    let path = dir.path().join("userdata.sqlite3");
    std::fs::write(&path, b"").unwrap();
    let history = History::open(&path).unwrap();
    let song = song("yt:1", "Tune", ("Band", None), None);
    history.record(&listen(&song, DAY, 120_000)).unwrap();
    assert_eq!(history.recap(&all_time()).unwrap().listens, 1);
}

#[test]
fn a_stand_in_counts_plays_but_does_not_claim_to_clear() {
    let history = History::stand_in().unwrap();
    assert!(!history.is_saved());
    let song = song("yt:1", "Tune", ("Band", None), None);
    history.record(&listen(&song, DAY, 120_000)).unwrap();
    assert_eq!(history.recap(&all_time()).unwrap().listens, 1);
    assert!(history.clear(2 * DAY).is_err());
}

#[test]
fn a_song_its_video_and_a_local_copy_are_one_song() {
    let history = History::open_in_memory().unwrap();
    let band = ("Band", Some("UCband000000000000000000"));
    let with_cover = |song: HeardSong, cover: &str| HeardSong {
        cover: Some(cover.into()),
        ..song
    };
    let video = with_cover(
        song("yt:video", "Band - Tune (Official Video)", band, None),
        "still",
    );
    let audio = with_cover(song("yt:song", "Tune", band, Some("Record")), "sleeve");
    let local = song("local:1", "tune", ("band", None), Some("Record"));
    let live = song("yt:live", "Tune (Live)", band, Some("Record"));
    let cover = song("yt:other", "Tune", ("Others", Some("UCothers")), None);
    // The video is heard most, but the song is the one with an album.
    for (i, heard) in [
        &video, &video, &video, &audio, &audio, &local, &live, &cover,
    ]
    .into_iter()
    .enumerate()
    {
        let at = DAY + i as i64 * 10 * MINUTE;
        history.record(&listen(heard, at, 200_000)).unwrap();
    }

    let recap = history.recap(&all_time()).unwrap();
    assert_eq!(recap.listens, 8);
    assert_eq!(recap.songs, 3);
    let top = &recap.top_songs[0];
    assert_eq!(top.song.id, "yt:song");
    assert_eq!(top.listens, 6);
    assert_eq!(top.listened_ms, 1_200_000);
    // The video's plays go to the album, and the artist shows its art.
    assert_eq!(recap.top_albums[0].listens, 7);
    assert_eq!(recap.top_artists[0].listens, 7);
    assert_eq!(recap.top_artists[0].cover.as_deref(), Some("sleeve"));

    // The link holds for a range where only the video was heard.
    let recap = history
        .recap(&RecapRange {
            to: DAY + 25 * MINUTE,
            ..all_time()
        })
        .unwrap();
    assert_eq!(recap.top_songs[0].song.id, "yt:song");
    assert_eq!(recap.top_songs[0].listens, 3);
}

#[test]
fn songs_with_no_artist_stay_apart() {
    let history = History::open_in_memory().unwrap();
    for (i, id) in ["local:1", "local:2"].into_iter().enumerate() {
        let mut untagged = song(id, "Track 01", ("", None), None);
        untagged.artists.clear();
        let at = DAY + i as i64 * 10 * MINUTE;
        history.record(&listen(&untagged, at, 200_000)).unwrap();
    }
    assert_eq!(history.recap(&all_time()).unwrap().songs, 2);
}

#[test]
fn a_version_takes_over_once_its_album_is_known() {
    let history = History::open_in_memory().unwrap();
    let band = ("Band", Some("UCband000000000000000000"));
    let video = song("yt:video", "Tune (Video)", band, None);
    let bare = song("yt:song", "Tune", band, None);
    let full = song("yt:song", "Tune", band, Some("Record"));
    let top = |history: &History| history.recap(&all_time()).unwrap().top_songs;

    history.record(&listen(&video, DAY, 200_000)).unwrap();
    history
        .record(&listen(&bare, DAY + 10 * MINUTE, 200_000))
        .unwrap();
    assert_eq!(top(&history).len(), 1);
    assert_eq!(top(&history)[0].song.id, "yt:video");

    history
        .record(&listen(&full, DAY + 20 * MINUTE, 200_000))
        .unwrap();
    assert_eq!(top(&history).len(), 1);
    assert_eq!(top(&history)[0].song.id, "yt:song");
    assert_eq!(top(&history)[0].listens, 3);

    history.clear(2 * DAY).unwrap();
    assert!(top(&history).is_empty());
}

#[test]
fn youtube_naming_the_counterpart_links_titles_that_differ() {
    let history = History::open_in_memory().unwrap();
    let band = ("Band", Some("UCband000000000000000000"));
    // Titles the rule can't match: a video renamed, a song in another language.
    let video = song("yt:video", "Tune, the film", band, None);
    let tune = song("yt:song", "Melodie", band, Some("Record"));
    let other = song("yt:other", "Other", band, None);
    let top = |history: &History| history.recap(&all_time()).unwrap().top_songs;

    history.record(&listen(&video, DAY, 200_000)).unwrap();
    let mut named = listen(&tune, DAY + 10 * MINUTE, 200_000);
    named.counterpart = Some("yt:video".into());
    history.record(&named).unwrap();
    // A counterpart not heard yet links nothing.
    let mut unheard = listen(&other, DAY + 20 * MINUTE, 200_000);
    unheard.counterpart = Some("yt:never".into());
    history.record(&unheard).unwrap();

    let top = top(&history);
    assert_eq!(top.len(), 2);
    assert_eq!(top[0].song.id, "yt:song");
    assert_eq!(top[0].listens, 2);
    assert_eq!(top[1].song.id, "yt:other");
}

#[test]
fn the_chart_adds_time_up_by_day_or_month() {
    let history = History::open_in_memory().unwrap();
    let song = song("yt:1", "One", ("Band", None), None);
    // 1970-01-31 23:30 UTC, which is February 1 an hour east.
    let mut february = listen(&song, 30 * DAY + 23 * 60 * MINUTE + 30 * MINUTE, 60_000);
    february.utc_offset_minutes = 60;
    history.record(&february).unwrap();
    // 1970-02-20 and 1971-03-05.
    history.record(&listen(&song, 50 * DAY, 60_000)).unwrap();
    history.record(&listen(&song, 428 * DAY, 60_000)).unwrap();

    let by = |bucket| {
        history
            .chart(&whole_chart(bucket))
            .unwrap()
            .buckets
            .into_iter()
            .map(|b| (b.start, b.listened_ms))
            .collect::<Vec<_>>()
    };
    assert_eq!(
        by(Bucket::Day),
        vec![(31, 60_000), (50, 60_000), (428, 60_000)]
    );
    // February 1970 starts on day 31, March 1971 on day 424.
    assert_eq!(by(Bucket::Month), vec![(31, 120_000), (424, 60_000)]);
}

#[test]
fn a_group_joined_through_its_video_keeps_the_album_version() {
    let history = History::open_in_memory().unwrap();
    let band = ("Band", Some("UCband"));
    let named = song("yt:named", "Another title", band, None);
    let album = song("yt:album", "Tune", band, Some("Record"));
    let video = song("yt:video", "Tune (Official Video)", band, None);
    history.record(&listen(&named, DAY, 120_000)).unwrap();
    history.record(&listen(&album, 2 * DAY, 120_000)).unwrap();
    // The video joins the album version by title, then takes it along to the
    // song YouTube names.
    history
        .record(&Listen {
            counterpart: Some("yt:named".into()),
            ..listen(&video, 3 * DAY, 120_000)
        })
        .unwrap();

    let recap = history.recap(&all_time()).unwrap();
    assert_eq!(recap.top_songs.len(), 1);
    assert_eq!(recap.top_songs[0].song.id, "yt:album");
    assert_eq!(recap.top_songs[0].listens, 3);
    assert_eq!(recap.top_albums[0].listens, 3);
}

#[test]
fn topic_and_artist_channels_with_different_ids_still_link() {
    let history = History::open_in_memory().unwrap();
    let topic_song = song(
        "yt:topic1",
        "CURSED",
        ("WesGhost", Some("UCtopic1")),
        Some("CURSED"),
    );
    let lyric_video = song(
        "yt:video1",
        "WesGhost - CURSED (OFFICIAL LYRIC VIDEO)",
        ("WesGhost", Some("UCartist1")),
        None,
    );

    history.record(&listen(&topic_song, DAY, 140_000)).unwrap();
    history
        .record(&listen(&lyric_video, DAY + 10 * MINUTE, 140_000))
        .unwrap();

    let recap = history.recap(&all_time()).unwrap();
    assert_eq!(recap.top_songs.len(), 1);
    assert_eq!(recap.top_songs[0].song.id, "yt:topic1");
    assert_eq!(recap.top_songs[0].listens, 2);
}

#[test]
fn length_guard_keeps_longer_song_cuts_apart_but_allows_video_intros() {
    let history = History::open_in_memory().unwrap();
    let band = ("Band", Some("UCband000000000000000000"));

    // Video with a 60s intro still links to the shorter album song.
    let mut intro_video = song("yt:vid1", "Track A (Official Video)", band, None);
    intro_video.duration_ms = Some(260_000);
    let mut studio = song("yt:song1", "Track A", band, Some("Record"));
    studio.duration_ms = Some(200_000);
    history.record(&listen(&intro_video, DAY, 200_000)).unwrap();
    history
        .record(&listen(&studio, DAY + 10 * MINUTE, 200_000))
        .unwrap();
    assert_eq!(history.recap(&all_time()).unwrap().songs, 1);

    // A song more than 30s longer than the video is another cut and stays apart.
    let mut short_video = song("yt:vid2", "Track B (Official Video)", band, None);
    short_video.duration_ms = Some(180_000);
    let mut extended_song = song("yt:song2", "Track B", band, Some("Record"));
    extended_song.duration_ms = Some(250_000);
    history
        .record(&listen(&short_video, DAY + 20 * MINUTE, 180_000))
        .unwrap();
    history
        .record(&listen(&extended_song, DAY + 30 * MINUTE, 200_000))
        .unwrap();
    assert_eq!(history.recap(&all_time()).unwrap().songs, 3);
}

#[test]
fn manual_link_and_unlink_update_review_and_recap() {
    let history = History::open_in_memory().unwrap();
    let artist = ("Massive Attack", Some("UCma"));
    let video = song(
        "yt:vid",
        "Splitting The Atom (Edouard Salier Version)",
        artist,
        None,
    );
    history.record(&listen(&video, DAY, 200_000)).unwrap();

    let review = history.review_songs().unwrap();
    assert_eq!(review.unmatched.len(), 1);
    assert_eq!(review.unmatched[0].song.id, "yt:vid");
    assert!(review.linked.is_empty());

    // Link to a YouTube Music song that has never been played yet.
    let target = song(
        "yt:album_song",
        "Splitting The Atom (feat. Horace Andy)",
        artist,
        Some("Heligoland"),
    );
    history.link_song("yt:vid", &target, LinkBy::User).unwrap();

    let review = history.review_songs().unwrap();
    assert!(review.unmatched.is_empty());
    assert_eq!(review.linked.len(), 1);
    assert_eq!(review.linked[0].target.id, "yt:album_song");
    assert_eq!(review.linked[0].versions.len(), 1);
    assert_eq!(review.linked[0].versions[0].by, LinkSource::User);
    assert_eq!(review.linked[0].versions[0].song.id, "yt:vid");

    // Recap counts the video's play under the confirmed album track.
    let recap = history.recap(&all_time()).unwrap();
    assert_eq!(recap.top_songs.len(), 1);
    assert_eq!(recap.top_songs[0].song.id, "yt:album_song");
    assert_eq!(recap.top_songs[0].listens, 1);

    // Unlinking keeps the video separate so it does not nag again until restored.
    history.unlink_song("yt:vid").unwrap();
    let review = history.review_songs().unwrap();
    assert!(review.unmatched.is_empty());
    assert!(review.linked.is_empty());
    assert_eq!(review.dismissed, 1);

    history.restore_dismissed().unwrap();
    let review = history.review_songs().unwrap();
    assert_eq!(review.unmatched.len(), 1);
    assert_eq!(review.dismissed, 0);

    // Confirming the same track id refreshes metadata (e.g. a video-only
    // release on the artist's profile) and clears it from unmatched.
    let mut video_only = song(
        "yt:onlyvid",
        "COLLY - Shelter Me (Official Music Video)",
        ("Colly", Some("UCcolly")),
        None,
    );
    video_only.duration_ms = None;
    history.record(&listen(&video_only, DAY, 200_000)).unwrap();
    assert!(history
        .review_songs()
        .unwrap()
        .unmatched
        .iter()
        .any(|u| u.song.id == "yt:onlyvid"));

    let mut refreshed = song(
        "yt:onlyvid",
        "Shelter Me",
        ("COLLY", Some("UCcolly_artist")),
        None,
    );
    refreshed.duration_ms = Some(215_000);
    history
        .link_song("yt:onlyvid", &refreshed, LinkBy::User)
        .unwrap();
    let after_self = history.review_songs().unwrap();
    assert!(after_self
        .unmatched
        .iter()
        .all(|u| u.song.id != "yt:onlyvid"));
    let recap_after = history.recap(&all_time()).unwrap();
    let colly_song = recap_after
        .top_songs
        .iter()
        .find(|s| s.song.id == "yt:onlyvid")
        .unwrap();
    assert_eq!(colly_song.song.title, "Shelter Me");
    assert_eq!(colly_song.song.artists[0].name, "COLLY");
    assert_eq!(
        colly_song.song.artists[0].channel_id.as_deref(),
        Some("UCcolly_artist")
    );
}

#[test]
fn takeout_import_dedups_estimates_skips_and_undoes_cleanly() {
    let history = History::open_in_memory().unwrap();
    let dir = std::env::temp_dir().join(format!("ymusic-takeout-test-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("watch-history.json");

    // Record one native play in yMusic at 2026-11-15T14:22:00Z (1794752520s).
    let native_time_ms = 1_794_752_520_000i64;
    let native_song = song(
        "yt:6S3JP3OTimA",
        "Crescendolls",
        ("Daft Punk", Some("UC_kRDKYrUlrbtrSiyu5Tflg")),
        Some("Discovery"),
    );
    history
        .record(&listen(&native_song, native_time_ms, 200_000))
        .unwrap();

    // Takeout has:
    // 1. Same song 10s later (near-duplicate of native play -> skipped)
    // 2. Official video 7 minutes earlier (links via title rule to Crescendolls!)
    // 3. A quick skip (10s gap before the next play -> stored, not counted)
    // 4. Another song 10s later (counted)
    // 5. A plain YouTube video (skipped)
    let json = r#"[
        {
            "header": "YouTube Music",
            "title": "Watched Crescendolls",
            "titleUrl": "https://www.youtube.com/watch?v=6S3JP3OTimA",
            "subtitles": [{"name": "Daft Punk - Topic", "url": "https://www.youtube.com/channel/UC_kRDKYrUlrbtrSiyu5Tflg"}],
            "time": "2026-11-15T14:22:10Z"
        },
        {
            "header": "YouTube Music",
            "title": "Watched Daft Punk - Crescendolls (Official Video)",
            "titleUrl": "https://www.youtube.com/watch?v=6S3JP3OTimB",
            "subtitles": [{"name": "Daft Punk", "url": "https://www.youtube.com/channel/UC_kRDKYrUlrbtrSiyu5Tflg"}],
            "time": "2026-11-15T14:15:00Z"
        },
        {
            "header": "YouTube Music",
            "title": "Watched Quick Skip",
            "titleUrl": "https://www.youtube.com/watch?v=skip1234567",
            "subtitles": [{"name": "Other Act - Topic", "url": "https://www.youtube.com/channel/UCother00000000000000000"}],
            "time": "2026-11-15T14:00:00Z"
        },
        {
            "header": "YouTube Music",
            "title": "Watched Kept Song",
            "titleUrl": "https://www.youtube.com/watch?v=kept1234567",
            "subtitles": [{"name": "Other Act - Topic", "url": "https://www.youtube.com/channel/UCother00000000000000000"}],
            "time": "2026-11-15T14:00:10Z"
        },
        {
            "header": "YouTube",
            "title": "Watched Non Music Video",
            "titleUrl": "https://www.youtube.com/watch?v=nonmusic123",
            "time": "2026-11-15T13:00:00Z"
        }
    ]"#;
    std::fs::write(&path, json).unwrap();

    let preview = history.preview_takeout(&path).unwrap();
    assert_eq!(preview.total_entries, 5);
    assert_eq!(preview.music_plays, 4);
    assert_eq!(preview.skipped_non_music, 1);
    assert_eq!(preview.already_present, 1);
    assert_eq!(preview.new_plays, 3);

    let record = history.import_takeout_token(&preview.token).unwrap();
    assert_eq!(record.plays, 3);
    assert_eq!(history.imports().unwrap().len(), 1);
    // Token is single-use.
    assert!(history.import_takeout_token(&preview.token).is_err());

    // Re-importing the same file adds nothing.
    let again = history.import_takeout(&path).unwrap();
    assert_eq!(again.plays, 0);
    assert_eq!(history.imports().unwrap().len(), 1);

    let recap = history.recap(&all_time()).unwrap();
    assert!(recap.has_estimates);
    // Native Crescendolls (1) + linked video (1) + Kept Song (1); Quick Skip not counted.
    assert_eq!(recap.listens, 3);
    assert_eq!(recap.top_songs[0].song.id, "yt:6S3JP3OTimA");
    assert_eq!(recap.top_songs[0].listens, 2);

    // Topic tracks (Kept Song, Quick Skip) are marked kind='song' and do NOT
    // clutter Unmatched; Crescendolls video linked automatically to Crescendolls.
    let review = history.review_songs().unwrap();
    assert!(review.unmatched.is_empty());
    assert_eq!(review.linked.len(), 1);
    assert_eq!(review.linked[0].target.id, "yt:6S3JP3OTimA");
    assert_eq!(review.linked[0].versions[0].song.id, "yt:6S3JP3OTimB");

    // Undoing removes only the imported plays and orphaned songs/artists.
    let removed = history.undo_import(record.id).unwrap();
    assert_eq!(removed, 3);
    assert!(history.imports().unwrap().is_empty());

    let recap = history.recap(&all_time()).unwrap();
    assert!(!recap.has_estimates);
    assert_eq!(recap.listens, 1);
    assert_eq!(recap.songs, 1);
    assert_eq!(recap.artists, 1);
    assert_eq!(recap.top_songs[0].song.id, "yt:6S3JP3OTimA");

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn undo_import_preserves_unrelated_manual_links_and_promotes_surviving_versions() {
    let history = History::open_in_memory().unwrap();
    let dir = std::path::Path::new(env!("CARGO_TARGET_TMPDIR"))
        .join(format!("ymusic-undo-h1-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("watch-history.json");

    // 1. A native video manually linked to an unplayed target song.
    let native_video = song("yt:native_vid", "My Rare Video", ("Band", None), None);
    history
        .record(&listen(&native_video, DAY, 200_000))
        .unwrap();
    let unplayed_target = song(
        "yt:unplayed_target",
        "Official Track",
        ("Band", Some("UCband000000000000000000")),
        Some("Album"),
    );
    history
        .link_song("yt:native_vid", &unplayed_target, LinkBy::User)
        .unwrap();

    // 2. An import introduces an imported canonical song plus a separate video,
    // and two native videos are linked to that imported canonical song.
    let json = r#"[
        {
            "header": "YouTube Music",
            "title": "Watched Imported Root",
            "titleUrl": "https://www.youtube.com/watch?v=impRoot0001",
            "subtitles": [{"name": "Other Band - Topic", "url": "https://www.youtube.com/channel/UCother00000000000000000"}],
            "time": "2026-11-15T14:00:00Z"
        },
        {
            "header": "YouTube Music",
            "title": "Watched Same Second A",
            "titleUrl": "https://www.youtube.com/watch?v=sameSec0001",
            "subtitles": [{"name": "Third - Topic", "url": "https://www.youtube.com/channel/UCthird00000000000000000"}],
            "time": "2026-11-15T15:00:00Z"
        },
        {
            "header": "YouTube Music",
            "title": "Watched Same Second B",
            "titleUrl": "https://www.youtube.com/watch?v=sameSec0002",
            "subtitles": [{"name": "Third - Topic", "url": "https://www.youtube.com/channel/UCthird00000000000000000"}],
            "time": "2026-11-15T15:00:00Z"
        }
    ]"#;
    std::fs::write(&path, json).unwrap();
    let record = history.import_takeout(&path).unwrap();
    assert_eq!(record.plays, 3);

    // Same-second Takeout plays: first one had gap=0 so it must NOT count as a full listen.
    let recap_before_undo = history.recap(&all_time()).unwrap();
    let third_listens: u32 = recap_before_undo
        .top_songs
        .iter()
        .filter(|s| s.song.id == "yt:sameSec0001" || s.song.id == "yt:sameSec0002")
        .map(|s| s.listens)
        .sum();
    assert_eq!(third_listens, 1);

    // Two native plays that link into the imported canonical song.
    let v1 = song(
        "yt:surviving_v1",
        "Imported Root (Official Video)",
        ("Other Band", Some("UCother00000000000000000")),
        None,
    );
    let v2 = song(
        "yt:surviving_v2",
        "Imported Root (Lyric Video)",
        ("Other Band", Some("UCother00000000000000000")),
        None,
    );
    history.record(&listen(&v1, DAY + MINUTE, 200_000)).unwrap();
    history
        .record(&listen(&v2, DAY + 2 * MINUTE, 200_000))
        .unwrap();

    // Undo the import.
    history.undo_import(record.id).unwrap();

    // Unrelated manual link to the unplayed target MUST survive intact!
    let review = history.review_songs().unwrap();
    let manual_group = review
        .linked
        .iter()
        .find(|g| g.target.id == "yt:unplayed_target")
        .expect("unrelated manual link target must survive undo_import");
    assert_eq!(manual_group.versions.len(), 1);
    assert_eq!(manual_group.versions[0].song.id, "yt:native_vid");

    // Surviving versions of the pruned imported root must stay grouped together
    // under one promoted surviving song rather than splitting into two songs.
    let promoted_group = review
        .linked
        .iter()
        .find(|g| g.target.id == "yt:surviving_v1" || g.target.id == "yt:surviving_v2")
        .expect("surviving versions must promote a new canonical song");
    assert_eq!(promoted_group.versions.len(), 1);
    assert_eq!(promoted_group.total_listens, 2);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn keep_separate_and_manual_links_are_respected_and_youtube_links_are_labeled() {
    let history = History::open_in_memory().unwrap();
    let band = ("Band", Some("UCband000000000000000000"));

    // 1. Dismissed video stays separate even when matching album song or counterpart arrives.
    let vid = song("yt:dismissed_vid", "Track (Official Video)", band, None);
    history.record(&listen(&vid, DAY, 200_000)).unwrap();
    assert_eq!(history.unmatched_count().unwrap(), 1);
    history.unlink_song("yt:dismissed_vid").unwrap();
    assert_eq!(history.unmatched_count().unwrap(), 0);

    let album_song = song("yt:album_track", "Track", band, Some("Record"));
    let mut with_cp = listen(&album_song, DAY + MINUTE, 200_000);
    with_cp.counterpart = Some("yt:dismissed_vid".into());
    history.record(&with_cp).unwrap();

    // Neither link_version nor link_counterpart nor prefer_album_version may relink it.
    let recap = history.recap(&all_time()).unwrap();
    assert_eq!(recap.songs, 2);
    assert!(history.review_songs().unwrap().linked.is_empty());

    // 2. Manual link is not overridden by a later counterpart.
    let mv = song("yt:manual_vid", "Song B Video", band, None);
    let chosen = song(
        "yt:chosen_target",
        "Song B (Preferred)",
        band,
        Some("Album 1"),
    );
    let other_cp = song("yt:other_cp", "Song B (Alt)", band, Some("Album 2"));
    history
        .record(&listen(&mv, DAY + 2 * MINUTE, 200_000))
        .unwrap();
    history
        .link_song("yt:manual_vid", &chosen, LinkBy::User)
        .unwrap();
    let mut override_attempt = listen(&other_cp, DAY + 3 * MINUTE, 200_000);
    override_attempt.counterpart = Some("yt:manual_vid".into());
    history.record(&override_attempt).unwrap();
    let mut reverse_override = listen(&mv, DAY + 3 * MINUTE + 30_000, 200_000);
    reverse_override.counterpart = Some("yt:other_cp".into());
    history.record(&reverse_override).unwrap();

    let review = history.review_songs().unwrap();
    let manual_group = review
        .linked
        .iter()
        .find(|g| g.target.id == "yt:chosen_target")
        .expect("manual link preserved");
    assert_eq!(manual_group.versions.len(), 1);
    assert_eq!(manual_group.versions[0].song.id, "yt:manual_vid");

    // 3. Normal YouTube counterpart link is labeled LinkSource::Youtube.
    let cp_vid = song("yt:cp_vid", "Completely Different Clip Name", band, None);
    let cp_song = song("yt:cp_song", "Official Audio Name", band, Some("Album 3"));
    history
        .record(&listen(&cp_vid, DAY + 4 * MINUTE, 200_000))
        .unwrap();
    let mut cp_listen = listen(&cp_song, DAY + 5 * MINUTE, 200_000);
    cp_listen.counterpart = Some("yt:cp_vid".into());
    history.record(&cp_listen).unwrap();

    let review = history.review_songs().unwrap();
    let cp_group = review
        .linked
        .iter()
        .find(|g| g.target.id == "yt:cp_song")
        .expect("counterpart linked group");
    assert_eq!(cp_group.versions.len(), 1);
    assert_eq!(cp_group.versions[0].song.id, "yt:cp_vid");
    assert_eq!(cp_group.versions[0].by, LinkSource::Youtube);
}

#[test]
fn linking_canonical_to_its_own_version_promotes_the_version() {
    let history = History::open_in_memory().unwrap();
    let band = ("Band", Some("UCband000000000000000000"));

    // v1 is heard first and becomes canonical; v2 auto-links to v1.
    let v1 = song("yt:v1", "Track (Clip)", band, None);
    let v2 = song("yt:v2", "Track (Official Video)", band, None);
    let v3 = song("yt:v3", "Track (Lyric Video)", band, None);
    history.record(&listen(&v1, DAY, 200_000)).unwrap();
    history.record(&listen(&v2, DAY + MINUTE, 200_000)).unwrap();
    history
        .record(&listen(&v3, DAY + 2 * MINUTE, 200_000))
        .unwrap();

    // Now the user links v1 (the current canonical) to v2 (one of its versions).
    history.link_song("yt:v1", &v2, LinkBy::User).unwrap();

    let review = history.review_songs().unwrap();
    assert_eq!(review.linked.len(), 1);
    assert_eq!(review.linked[0].target.id, "yt:v2");
    assert_eq!(review.linked[0].total_listens, 3);
    assert_eq!(review.linked[0].versions.len(), 2);
    assert!(review.linked[0]
        .versions
        .iter()
        .any(|v| v.song.id == "yt:v1" && v.by == LinkSource::User));
    assert!(review.linked[0]
        .versions
        .iter()
        .any(|v| v.song.id == "yt:v3"));
}

/// One Takeout entry for a song on an artist's Topic channel.
fn takeout_entry(video: &str, title: &str, time: &str) -> String {
    format!(
        r#"{{"header": "YouTube Music", "title": "Watched {title}",
            "titleUrl": "https://www.youtube.com/watch?v={video}",
            "subtitles": [{{"name": "Band - Topic", "url": "https://www.youtube.com/channel/UCband000000000000000000"}}],
            "time": "{time}"}}"#
    )
}

/// Writes `entries` as a Takeout file and hands its path to `work`.
fn with_takeout<T>(name: &str, entries: &[String], work: impl FnOnce(&std::path::Path) -> T) -> T {
    let dir = std::path::Path::new(env!("CARGO_TARGET_TMPDIR"))
        .join(format!("ymusic-{name}-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("watch-history.json");
    std::fs::write(&path, format!("[{}]", entries.join(","))).unwrap();
    let out = work(&path);
    let _ = std::fs::remove_dir_all(&dir);
    out
}

#[test]
fn a_play_takeout_lists_twice_counts_once() {
    let history = History::open_in_memory().unwrap();
    let entries = [
        takeout_entry("next0000001", "Next", "2026-11-15T14:10:00Z"),
        takeout_entry("twice000001", "Twice", "2026-11-15T14:00:00.900Z"),
        takeout_entry("twice000001", "Twice", "2026-11-15T14:00:00.100Z"),
    ];
    let record = with_takeout("twice", &entries, |path| history.import_takeout(path)).unwrap();
    assert_eq!(record.plays, 2);

    let recap = history.recap(&all_time()).unwrap();
    assert_eq!(recap.listens, 2);
    let twice = recap
        .top_songs
        .iter()
        .find(|s| s.song.id == "yt:twice000001")
        .expect("the doubled play still counts");
    assert_eq!(twice.listens, 1);
    assert_eq!(twice.listened_ms, 180_000);
}

#[test]
fn a_takeout_preview_lasts_until_it_is_imported_replaced_or_dropped() {
    let history = History::open_in_memory().unwrap();
    let entries = [takeout_entry("tune0000001", "Tune", "2026-11-15T14:00:00Z")];
    with_takeout("preview", &entries, |path| {
        // Only the last one is kept.
        let first = history.preview_takeout(path).unwrap();
        let second = history.preview_takeout(path).unwrap();
        assert!(history.import_takeout_token(&first.token).is_err());

        // Cancelling an old one leaves the new one alone.
        history.discard_takeout_preview(&first.token);
        history.discard_takeout_preview(&second.token);
        assert!(history.import_takeout_token(&second.token).is_err());

        // Clearing the history forgets it too.
        let third = history.preview_takeout(path).unwrap();
        history.clear(DAY).unwrap();
        assert!(history.import_takeout_token(&third.token).is_err());

        let fourth = history.preview_takeout(path).unwrap();
        assert_eq!(
            history.import_takeout_token(&fourth.token).unwrap().plays,
            1
        );
        assert!(history.import_takeout_token(&fourth.token).is_err());
    });
}

#[test]
fn a_failed_import_can_be_tried_again() {
    let dir = std::path::Path::new(env!("CARGO_TARGET_TMPDIR"))
        .join(format!("ymusic-retry-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let db = dir.join("userdata.sqlite3");
    let history = History::open(&db).unwrap();
    let entries = [takeout_entry("tune0000001", "Tune", "2026-11-15T14:00:00Z")];
    let token = with_takeout("retry-file", &entries, |path| {
        history.preview_takeout(path).unwrap().token
    });

    let other = rusqlite::Connection::open(&db).unwrap();
    other
        .execute_batch(
            "CREATE TRIGGER refuse BEFORE INSERT ON imports
             BEGIN SELECT RAISE(ABORT, 'refused'); END;",
        )
        .unwrap();
    assert!(history.import_takeout_token(&token).is_err());
    other.execute_batch("DROP TRIGGER refuse").unwrap();
    assert_eq!(history.import_takeout_token(&token).unwrap().plays, 1);

    drop((history, other));
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn undoing_an_import_keeps_the_song_a_manual_link_points_to() {
    for by in [LinkBy::User, LinkBy::Model] {
        let history = History::open_in_memory().unwrap();
        let video = song("yt:video_a", "Some Clip", ("Band", None), None);
        history.record(&listen(&video, DAY, 200_000)).unwrap();
        let target = song(
            "yt:target00001",
            "Official Song",
            ("Band", Some("UCband000000000000000000")),
            Some("Album"),
        );
        history.link_song("yt:video_a", &target, by).unwrap();

        // The import plays the target, which nothing had played before.
        let entries = [takeout_entry(
            "target00001",
            "Official Song",
            "2026-11-15T14:00:00Z",
        )];
        let record =
            with_takeout("undo-target", &entries, |path| history.import_takeout(path)).unwrap();
        assert_eq!(history.undo_import(record.id).unwrap(), 1);

        let review = history.review_songs().unwrap();
        assert_eq!(review.linked.len(), 1);
        assert_eq!(review.linked[0].target.id, "yt:target00001");
        assert_eq!(review.linked[0].target.album.as_deref(), Some("Album"));
        assert_eq!(review.linked[0].versions[0].song.id, "yt:video_a");
        let kept = match by {
            LinkBy::User => LinkSource::User,
            LinkBy::Model => LinkSource::Model,
        };
        assert_eq!(review.linked[0].versions[0].by, kept);
        assert_eq!(
            history.recap(&all_time()).unwrap().top_songs[0].song.id,
            "yt:target00001"
        );
    }
}

#[test]
fn a_local_file_linked_to_its_song_is_not_unmatched() {
    let artist = ("Band", Some("UCband000000000000000000"));
    let local = song("local:1", "Tune", ("Band", None), Some("Record"));

    // The official song first, from a Topic channel and so with no album.
    let history = History::open_in_memory().unwrap();
    let entries = [takeout_entry("topic000001", "Tune", "2026-11-15T14:00:00Z")];
    with_takeout("topic", &entries, |path| history.import_takeout(path)).unwrap();
    history.record(&listen(&local, DAY, 200_000)).unwrap();
    let review = history.review_songs().unwrap();
    assert_eq!(history.unmatched_count().unwrap(), 0);
    assert!(review.unmatched.is_empty());
    assert_eq!(review.linked[0].target.id, "yt:topic000001");

    // The local file first, with an album, which stays the main one.
    let history = History::open_in_memory().unwrap();
    history.record(&listen(&local, DAY, 200_000)).unwrap();
    assert_eq!(history.unmatched_count().unwrap(), 1);
    with_takeout("topic-later", &entries, |path| history.import_takeout(path)).unwrap();
    assert_eq!(history.unmatched_count().unwrap(), 0);
    assert!(history.review_songs().unwrap().unmatched.is_empty());

    // A music video alone does not settle it.
    let history = History::open_in_memory().unwrap();
    let plain_local = song("local:2", "Tune", artist, None);
    let video = song("yt:video", "Tune (Official Video)", artist, None);
    history.record(&listen(&plain_local, DAY, 200_000)).unwrap();
    history
        .record(&listen(&video, DAY + MINUTE, 200_000))
        .unwrap();
    assert_eq!(history.unmatched_count().unwrap(), 1);
    assert_eq!(history.review_songs().unwrap().unmatched.len(), 1);
}

#[test]
fn a_reviewed_song_leaves_the_queue_but_still_gains_versions() {
    let history = History::open_in_memory().unwrap();
    let band = ("Band", Some("UCband000000000000000000"));
    let video = song("yt:video", "Tune (Official Video)", band, None);
    history.record(&listen(&video, DAY, 200_000)).unwrap();
    let updated = song("yt:video", "Tune", band, None);
    history
        .link_song("yt:video", &updated, LinkBy::User)
        .unwrap();

    let assert_reviewed = || {
        assert_eq!(history.unmatched_count().unwrap(), 0);
        let review = history.review_songs().unwrap();
        assert!(review.unmatched.is_empty());
        assert_eq!(review.dismissed, 0, "not one of the songs kept separate");
    };
    assert_reviewed();
    history.restore_dismissed().unwrap();
    assert_reviewed();

    // Another upload links to it by title, and one more by hand.
    let lyric = song("yt:lyric", "Tune (Lyric Video)", band, None);
    history
        .record(&listen(&lyric, DAY + MINUTE, 200_000))
        .unwrap();
    let fan = song("yt:fan", "a tune i like", ("Fan", None), None);
    history
        .record(&listen(&fan, DAY + 2 * MINUTE, 200_000))
        .unwrap();
    history.link_song("yt:fan", &updated, LinkBy::User).unwrap();
    let review = history.review_songs().unwrap();
    assert_eq!(review.linked.len(), 1);
    assert_eq!(review.linked[0].target.id, "yt:video");
    assert_eq!(review.linked[0].versions.len(), 2);

    // Taking both away again leaves it reviewed.
    history.unlink_song("yt:lyric").unwrap();
    history.unlink_song("yt:fan").unwrap();
    assert_eq!(history.unmatched_count().unwrap(), 0);
    assert_eq!(history.review_songs().unwrap().dismissed, 2);
}

#[test]
fn a_confirmed_model_link_is_as_firm_as_a_manual_one() {
    let history = History::open_in_memory().unwrap();
    let band = ("Band", Some("UCband000000000000000000"));
    let video = song("yt:video", "Some Clip", band, None);
    let chosen = song("yt:chosen", "Chosen", band, Some("Album 1"));
    let other = song("yt:other", "Other", band, Some("Album 2"));
    history.record(&listen(&video, DAY, 200_000)).unwrap();
    history
        .link_song("yt:video", &chosen, LinkBy::Model)
        .unwrap();
    history
        .record(&listen(&other, DAY + MINUTE, 200_000))
        .unwrap();
    let mut again = listen(&video, DAY + 2 * MINUTE, 200_000);
    again.counterpart = Some("yt:other".into());
    history.record(&again).unwrap();

    let review = history.review_songs().unwrap();
    assert_eq!(review.linked.len(), 1);
    assert_eq!(review.linked[0].target.id, "yt:chosen");
    assert_eq!(review.linked[0].versions[0].by, LinkSource::Model);
}

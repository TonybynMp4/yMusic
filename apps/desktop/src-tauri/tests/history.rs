//! The listening history: what gets recorded, and the Recap built from it.

use ymusic_lib::history::{
    Bucket, HeardArtist, HeardSong, History, Listen, RecapChartRange, RecapRange,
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
        let mut song = song(id, id, ("Band", Some("UCband")), Some("Record"));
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
fn last_played_is_the_latest_counted_listen_of_each_song() {
    let history = History::open_in_memory().unwrap();
    let one = song("yt:1", "One", ("Band", None), None);
    let two = song("local:2", "Two", ("Band", None), None);
    let skimmed = song("yt:3", "Three", ("Band", None), None);
    history.record(&listen(&one, DAY, 120_000)).unwrap();
    history.record(&listen(&one, 3 * DAY, 120_000)).unwrap();
    history.record(&listen(&two, 2 * DAY, 120_000)).unwrap();
    // A skim adds time but is not a listen, so it does not hold the song back.
    history.record(&listen(&skimmed, 4 * DAY, 5_000)).unwrap();
    // A later skim of a song does not move its last listen.
    history.record(&listen(&one, 5 * DAY, 5_000)).unwrap();

    let last = history.last_played(0).unwrap();
    assert_eq!(last.len(), 2);
    assert_eq!(last["yt:1"], 3 * DAY);
    assert_eq!(last["local:2"], 2 * DAY);
    // Only listens since the cutoff.
    let recent = history.last_played(3 * DAY).unwrap();
    assert_eq!(recent.len(), 1);
    assert_eq!(recent["yt:1"], 3 * DAY);
    history.clear(6 * DAY).unwrap();
    assert!(history.last_played(0).unwrap().is_empty());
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
    let band = ("Band", Some("UCband"));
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
    let band = ("Band", Some("UCband"));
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
    let band = ("Band", Some("UCband"));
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

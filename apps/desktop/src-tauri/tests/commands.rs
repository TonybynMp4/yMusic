//! Drives the commands the way the frontend does, through Tauri's IPC layer on
//! a mock runtime, so an argument name or payload shape that only the webview
//! would exercise cannot drift unnoticed.

use tauri::{
    ipc::{CallbackFn, InvokeBody},
    test::{get_ipc_response, mock_builder, INVOKE_KEY},
    webview::InvokeRequest,
    Manager, WebviewWindowBuilder,
};

use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::time::{Duration, Instant};

use ymusic_lib::{
    account::{Account, MemoryKeys},
    library::Library,
    platform::media::MediaSession,
    playback::{EventSink, PlaybackEvent, Player},
    queue::QueueStore,
    settings::SettingsStore,
    volume::VolumeStore,
    ymusic_invoke_handler,
};

/// Flips once mpv reports a position, which only happens after `loadfile` has
/// actually opened the file.
#[derive(Clone, Default)]
struct LoadedFlag(Arc<AtomicBool>);

impl EventSink for LoadedFlag {
    fn send(&self, event: PlaybackEvent) {
        if matches!(event, PlaybackEvent::Position { .. }) {
            self.0.store(true, Ordering::SeqCst);
        }
    }
}

fn request(command: &str, body: serde_json::Value) -> InvokeRequest {
    InvokeRequest {
        cmd: command.into(),
        callback: CallbackFn(0),
        error: CallbackFn(1),
        url: "tauri://localhost".parse().expect("mock url"),
        body: InvokeBody::Json(body),
        headers: Default::default(),
        invoke_key: INVOKE_KEY.to_string(),
    }
}

#[test]
fn every_command_is_reachable_over_ipc() {
    std::env::set_var("YMUSIC_AUDIO_OUTPUT", "null");

    let app = mock_builder()
        .invoke_handler(ymusic_invoke_handler!(tauri::test::MockRuntime))
        .build(tauri::generate_context!())
        .expect("mock app");
    let player = Player::new().expect("libmpv");
    let loaded = LoadedFlag::default();
    player.subscribe(loaded.clone());
    app.manage(player);
    app.manage(VolumeStore::in_memory());

    // Default rather than `attach`: no OS session is registered, which is also
    // the path a desktop without a session bus takes.
    app.manage(MediaSession::default());

    let art_dir = std::env::temp_dir().join(format!("ymusic-ipc-art-{}", std::process::id()));
    app.manage(Library::open_in_memory(art_dir).expect("in-memory library"));
    let account_path = std::env::temp_dir()
        .join(format!("ymusic-ipc-account-{}", std::process::id()))
        .join("account.bin");
    app.manage(Account::open(account_path, MemoryKeys::default()));
    app.manage(QueueStore::in_memory());

    let webview = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .expect("mock webview");

    // Returns a payload, so this also pins the serde casing the frontend parses.
    let summary = get_ipc_response(&webview, request("platform_summary", serde_json::json!({})))
        .expect("platform_summary should succeed")
        .deserialize::<serde_json::Value>()
        .expect("summary json");
    // The values depend on the machine, so only the field names are pinned.
    let mut fields: Vec<_> = summary.as_object().expect("an object").keys().collect();
    fields.sort();
    insta::assert_json_snapshot!("platform_summary_fields", fields);

    let volume = get_ipc_response(
        &webview,
        request("player_saved_volume", serde_json::json!({})),
    )
    .expect("player_saved_volume should succeed")
    .deserialize::<serde_json::Value>()
    .expect("volume json");
    insta::assert_json_snapshot!("player_saved_volume", volume);

    // player_load carries the one non-trivial payload: the lease, headers and
    // all. It goes first because mpv rejects a seek with nothing loaded, which
    // is also the order the app uses.
    let load = serde_json::json!({
        "request": {
            "trackId": "abc123",
            "url": format!("{}/tests/fixtures/tone.wav", env!("CARGO_MANIFEST_DIR")),
            // A comma in a header value would corrupt a comma-joined header
            // list, so this pins the one-at-a-time change-list path.
            "headers": { "User-Agent": "YMUSIC/0.1", "Cookie": "a=1, b=2" },
            "startPaused": false,
            "startMs": 500,
            "attempt": 1
        }
    });
    get_ipc_response(&webview, request("player_load", load)).expect("player_load should succeed");

    // `loadfile` is asynchronous: mpv rejects a seek until the file is open, so
    // wait the way the UI does rather than racing it.
    let deadline = Instant::now() + Duration::from_secs(10);
    while !loaded.0.load(Ordering::SeqCst) {
        assert!(Instant::now() < deadline, "mpv never opened the fixture");
        std::thread::sleep(Duration::from_millis(50));
    }

    // The transport commands, with the argument names the TS client sends;
    // Tauri maps camelCase onto the snake_case parameters.
    let calls = [
        (
            "player_queue_next",
            serde_json::json!({
                "after": "abc123",
                "request": {
                    "trackId": "def456",
                    "url": format!("{}/tests/fixtures/tone.wav", env!("CARGO_MANIFEST_DIR")),
                    "headers": { "User-Agent": "YMUSIC/0.1", "Cookie": "a=1, b=2" },
                    "loudnessDb": -2.5,
                    "attempt": 1
                }
            }),
        ),
        (
            "player_queue_next",
            serde_json::json!({ "after": "abc123", "request": null }),
        ),
        ("player_set_volume", serde_json::json!({ "volume": 0.5 })),
        ("player_play", serde_json::json!({})),
        ("player_pause", serde_json::json!({})),
        ("player_seek", serde_json::json!({ "positionMs": 1000 })),
        ("player_stop", serde_json::json!({})),
        (
            "media_set_track",
            serde_json::json!({ "track": {
                "title": "Tone",
                "artist": "Fixture",
                "album": null,
                "coverUrl": null,
                "coverPath": "/tmp/cover art.jpg",
                "durationMs": 3000
            } }),
        ),
        ("media_set_track", serde_json::json!({ "track": null })),
        ("media_set_volume", serde_json::json!({ "volume": 0.5 })),
        (
            "queue_save",
            serde_json::json!({ "queue": { "items": [], "cursor": null } }),
        ),
        (
            "queue_save_position",
            serde_json::json!({ "position": { "trackId": "yt:abc", "positionMs": 1500 } }),
        ),
        ("queue_load", serde_json::json!({})),
        // `account_sign_in` opens a real Google page, so it stays out of here.
        ("account_refresh", serde_json::json!({ "stale": "" })),
        ("account_rotate", serde_json::json!({})),
        ("account_sign_out", serde_json::json!({})),
    ];
    let cookie = get_ipc_response(&webview, request("account_cookie", serde_json::json!({})))
        .expect("account_cookie should succeed")
        .deserialize::<Option<String>>()
        .expect("cookie json");
    assert_eq!(cookie, None, "a fresh account is signed out");

    for (command, body) in calls {
        get_ipc_response(&webview, request(command, body))
            .unwrap_or_else(|error| panic!("`{command}` failed over IPC: {error}"));
    }
}

/// `http_fetch` takes raw bytes rather than JSON, so this pins that the frame
/// reaches the command intact. The URL is off YouTube so the answer is the
/// scope refusal, with no network involved.
#[test]
fn http_fetch_reads_a_raw_frame_over_ipc() {
    let app = mock_builder()
        .invoke_handler(ymusic_invoke_handler!(tauri::test::MockRuntime))
        .build(tauri::generate_context!())
        .expect("mock app");
    app.manage(ymusic_lib::http::Http::new());
    let webview = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .expect("mock webview");

    let head = serde_json::to_vec(&serde_json::json!({
        "method": "GET",
        "url": "https://example.com/",
        "headers": [],
    }))
    .expect("head json");
    let mut frame = (head.len() as u32).to_le_bytes().to_vec();
    frame.extend_from_slice(&head);

    let mut raw = request("http_fetch", serde_json::Value::Null);
    raw.body = InvokeBody::Raw(frame);
    let error = get_ipc_response(&webview, raw).expect_err("an off-YouTube url is refused");
    assert!(
        error.to_string().contains("not a YouTube url"),
        "unexpected error: {error}"
    );

    let error = get_ipc_response(&webview, request("http_fetch", serde_json::json!({})))
        .expect_err("a JSON body is refused");
    assert!(
        error.to_string().contains("raw bytes"),
        "unexpected error: {error}"
    );
}

/// Keeps the part of a path below `tests/fixtures/library`, which is the same
/// on every machine, so a snapshot still shows which file a path points at.
fn strip_fixtures(
    value: insta::internals::Content,
    _: insta::internals::ContentPath,
) -> insta::internals::Content {
    let root = format!("{}/tests/fixtures/library/", env!("CARGO_MANIFEST_DIR"));
    value
        .as_str()
        .map(|path| path.replace(&root, "<fixtures>/").into())
        .unwrap_or(value)
}

/// Pins the casing the zod schema in `packages/ipc` parses, and that a patch
/// arrives under the argument name the TS client sends.
#[test]
fn settings_round_trip_over_ipc() {
    let app = mock_builder()
        .invoke_handler(ymusic_invoke_handler!(tauri::test::MockRuntime))
        .build(tauri::generate_context!())
        .expect("mock app");
    app.manage(SettingsStore::in_memory());
    let webview = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .expect("mock webview");

    let settings = get_ipc_response(&webview, request("settings_get", serde_json::json!({})))
        .expect("settings_get should succeed")
        .deserialize::<serde_json::Value>()
        .expect("settings json");
    insta::assert_json_snapshot!("settings_get", settings);

    let changed = get_ipc_response(
        &webview,
        request(
            "settings_set",
            serde_json::json!({ "patch": { "pauseWatchHistory": true } }),
        ),
    )
    .expect("settings_set should succeed")
    .deserialize::<serde_json::Value>()
    .expect("settings json");
    insta::assert_json_snapshot!("settings_set", changed);
}

/// The library half of the surface, driven the same way. Kept separate from the
/// player test because it needs no audio device and no waiting.
#[test]
fn library_commands_round_trip_over_ipc() {
    let app = mock_builder()
        .invoke_handler(ymusic_invoke_handler!(tauri::test::MockRuntime))
        .build(tauri::generate_context!())
        .expect("mock app");

    let home = std::env::temp_dir().join(format!("ymusic-ipc-library-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&home);
    std::fs::create_dir_all(&home).expect("temp home");
    app.manage(Library::open_in_memory(home.join("art")).expect("in-memory library"));

    let webview = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .expect("mock webview");

    // `library_add_folder` opens the native picker, which a test cannot
    // answer, so the folder goes in the way the command adds it.
    let fixtures = format!("{}/tests/fixtures/library", env!("CARGO_MANIFEST_DIR"));
    let fixtures = std::path::Path::new(&fixtures);
    let library = app.state::<Library>();
    library.add_folder(fixtures).expect("add folder");
    let report = library.scan_folder(fixtures).expect("scan folder");
    assert_eq!(report.added, 3, "the fixtures hold three songs");

    let tracks = get_ipc_response(&webview, request("library_tracks", serde_json::json!({})))
        .expect("library_tracks should succeed")
        .deserialize::<serde_json::Value>()
        .expect("tracks json");
    let tracks = tracks.as_array().expect("an array of tracks");
    assert_eq!(tracks.len(), 3);
    // Pins the casing the zod schema in `packages/ipc` parses, and the values.
    insta::assert_json_snapshot!("library_track", tracks[0], {
        ".id" => "[id]",
        ".path" => insta::dynamic_redaction(strip_fixtures),
        ".addedAt" => "[timestamp]",
        ".coverArt.path" => "[art cache]",
    });

    let found = get_ipc_response(
        &webview,
        request("library_search", serde_json::json!({ "query": "nebula" })),
    )
    .expect("library_search should succeed")
    .deserialize::<serde_json::Value>()
    .expect("search json");
    let found: Vec<_> = found
        .as_array()
        .expect("array")
        .iter()
        .map(|track| {
            format!(
                "{} / {} / {}",
                track["title"], track["artist"], track["album"]
            )
        })
        .collect();
    insta::assert_snapshot!("library_search_nebula", found.join("\n"));

    let id = tracks[0]["id"].as_str().expect("a track id");
    let lease = get_ipc_response(
        &webview,
        request("library_resolve", serde_json::json!({ "id": id })),
    )
    .expect("library_resolve should succeed")
    .deserialize::<serde_json::Value>()
    .expect("lease json");
    // The lease must satisfy the same schema a YouTube lease will. A local
    // file never expires and has no YouTube loudness.
    insta::assert_json_snapshot!("library_lease", lease, {
        ".trackId" => "[id]",
        ".url" => insta::dynamic_redaction(strip_fixtures),
    });

    let folders = get_ipc_response(&webview, request("library_folders", serde_json::json!({})))
        .expect("library_folders should succeed")
        .deserialize::<Vec<String>>()
        .expect("folders json");
    assert_eq!(folders.len(), 1);

    let cover = get_ipc_response(
        &webview,
        request(
            "library_folder_cover",
            serde_json::json!({ "path": folders[0] }),
        ),
    )
    .expect("library_folder_cover should succeed")
    .deserialize::<serde_json::Value>()
    .expect("cover json");
    insta::assert_json_snapshot!("library_folder_cover", cover, {
        ".path" => "[art cache]",
    });
    assert!(
        tracks
            .iter()
            .all(|track| track["coverArt"]["path"] != cover["path"]),
        "songs keep their own art and never take the folder's cover"
    );

    get_ipc_response(
        &webview,
        request(
            "library_remove_folder",
            serde_json::json!({ "path": folders[0] }),
        ),
    )
    .expect("library_remove_folder should succeed");

    let after = get_ipc_response(&webview, request("library_tracks", serde_json::json!({})))
        .expect("library_tracks should succeed")
        .deserialize::<Vec<serde_json::Value>>()
        .expect("tracks json");
    assert!(after.is_empty(), "removing the folder removes its tracks");

    get_ipc_response(&webview, request("library_scan", serde_json::json!({})))
        .expect("library_scan should succeed with no folders");

    let _ = std::fs::remove_dir_all(&home);
}

#[test]
fn cache_commands_report_and_clear_by_scope() {
    let app = mock_builder()
        .invoke_handler(ymusic_invoke_handler!(tauri::test::MockRuntime))
        .build(tauri::generate_context!())
        .expect("mock app");

    let home = std::env::temp_dir().join(format!("ymusic-ipc-cache-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&home);
    let images_dir = home.join("images");
    let art_dir = home.join("art");
    std::fs::create_dir_all(&images_dir).expect("images dir");
    std::fs::create_dir_all(&art_dir).expect("art dir");
    std::fs::write(images_dir.join("thumb1"), [0u8; 120]).expect("write artwork");
    std::fs::write(art_dir.join("local_1.jpg"), [0u8; 80]).expect("write local art");

    app.manage(ymusic_lib::images::Images::new(images_dir));
    app.manage(Library::open_in_memory(art_dir).expect("in-memory library"));

    let webview = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .expect("mock webview");

    let info = get_ipc_response(&webview, request("cache_info", serde_json::json!({})))
        .expect("cache_info should succeed")
        .deserialize::<serde_json::Value>()
        .expect("cache info json");
    assert_eq!(info["artwork"]["bytes"], 120);
    assert_eq!(info["artwork"]["files"], 1);
    assert_eq!(info["localArt"]["bytes"], 80);
    assert_eq!(info["localArt"]["files"], 1);
    assert_eq!(info["artworkCapBytes"], ymusic_lib::images::CAP_BYTES);

    get_ipc_response(
        &webview,
        request("cache_clear", serde_json::json!({ "scope": "localArt" })),
    )
    .expect("clearing localArt should succeed");

    let after_local = get_ipc_response(&webview, request("cache_info", serde_json::json!({})))
        .expect("cache_info after localArt")
        .deserialize::<serde_json::Value>()
        .expect("cache info json");
    assert_eq!(after_local["artwork"]["bytes"], 120);
    assert_eq!(after_local["localArt"]["bytes"], 0);
    assert_eq!(after_local["localArt"]["files"], 0);

    get_ipc_response(
        &webview,
        request("cache_clear", serde_json::json!({ "scope": "artwork" })),
    )
    .expect("clearing artwork should succeed");

    let after_artwork = get_ipc_response(&webview, request("cache_info", serde_json::json!({})))
        .expect("cache_info after artwork")
        .deserialize::<serde_json::Value>()
        .expect("cache info json");
    assert_eq!(after_artwork["artwork"]["bytes"], 0);
    assert_eq!(after_artwork["artwork"]["files"], 0);

    let _ = std::fs::remove_dir_all(&home);
}

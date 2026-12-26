#![cfg_attr(
    test,
    allow(
        clippy::disallowed_methods,
        reason = "the bans are about what users run"
    )
)]

pub mod account;
mod autostart;
pub mod botguard;
pub mod commands;
pub mod files;
pub mod history;
pub mod http;
pub mod images;
pub mod library;
mod logging;
pub mod matcher;
pub mod platform;
pub mod playback;
pub mod queue;
pub mod settings;
mod tray;
pub mod updates;
pub mod volume;

use account::{Account, OsKeyring};
use history::History;
use library::Library;
use platform::media::MediaSession;
use playback::Player;
use queue::{QueuePosition, QueueStore};
use settings::SettingsStore;
use tauri::Manager;
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use volume::VolumeStore;

/// The commands the frontend's types are generated from, for runtime `$r`, in
/// one place so tests mount exactly what ships and the bindings name exactly
/// what is registered. A macro because `collect_commands!` cannot name an
/// outer generic. `http_fetch` is not here: it takes and returns raw bytes,
/// which specta has no type for, so `ymusic_invoke_handler!` routes it by name.
#[macro_export]
macro_rules! ymusic_specta {
    ($r:ty) => {{
        use $crate::commands::*;
        tauri_specta::Builder::<$r>::new()
            .commands(tauri_specta::collect_commands![
                platform_summary::<$r>,
                player_subscribe,
                player_load,
                player_queue_next,
                player_log_failure,
                player_play,
                player_pause,
                player_seek,
                player_position,
                player_set_volume,
                player_saved_volume,
                player_stop,
                player_audio_devices,
                player_stats,
                media_subscribe,
                media_set_track,
                media_set_volume,
                library_folders,
                library_folder_cover,
                library_add_folder::<$r>,
                library_remove_folder,
                library_scan,
                library_tracks,
                library_search,
                library_resolve,
                library_open_folder,
                library_reveal,
                history_record,
                history_recap,
                history_set_artist_picture,
                history_chart,
                history_clear,
                history_saved,
                history_unmatched_count,
                history_review_songs,
                history_link_song,
                history_unlink_song,
                history_restore_dismissed,
                history_pick_takeout::<$r>,
                history_import_takeout,
                history_discard_takeout_preview,
                history_imports,
                history_undo_import,
                matcher_status,
                matcher_download,
                matcher_cancel_download,
                matcher_remove,
                matcher_unload,
                matcher_pick,
                account_cookie,
                account_sign_in::<$r>,
                account_browsers,
                account_import,
                account_refresh,
                account_rotate,
                account_sign_out,
                settings_get,
                settings_set::<$r>,
                autostart_get::<$r>,
                autostart_set::<$r>,
                queue_load,
                queue_save,
                queue_save_position,
                update_check::<$r>,
                update_install::<$r>,
                open_logs_folder::<$r>,
                cache_size,
                cache_clear::<$r>,
            ])
            .constant("defaultSettings", $crate::settings::Settings::default())
            .constant(
                "maxModelCandidates",
                $crate::matcher::MAX_MODEL_CANDIDATES as u32,
            )
            // Commands reject with their error as it is, as a plain `invoke`
            // does: a string, except for `library_resolve`. The generated
            // calls do not name its type, so it is exported here.
            .typ::<$crate::library::ResolveError>()
            .error_handling(tauri_specta::ErrorHandlingMode::Throw)
            // The 64-bit integers that cross are milliseconds, byte counts and
            // itags, all far below 2^53, so `number` holds them exactly.
            .dangerously_cast_bigints_to_number()
    }};
}

/// Every command the frontend can call, for runtime `$r`: the specta ones and
/// `http_fetch`.
#[macro_export]
macro_rules! ymusic_invoke_handler {
    ($r:ty) => {{
        let typed = $crate::ymusic_specta!($r).invoke_handler();
        let raw =
            $crate::handler_for::<$r, _>(tauri::generate_handler![$crate::commands::http_fetch]);
        move |invoke: tauri::ipc::Invoke<$r>| match invoke.message.command() {
            "http_fetch" => raw(invoke),
            _ => typed(invoke),
        }
    }};
}

/// Gives `generate_handler!`'s closure its runtime, which it cannot infer.
#[doc(hidden)]
pub fn handler_for<R: tauri::Runtime, F: Fn(tauri::ipc::Invoke<R>) -> bool>(handler: F) -> F {
    handler
}

/// Where the generated bindings live, beside the wrappers that use them.
pub const BINDINGS_PATH: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../../packages/ipc/src/bindings.ts"
);

/// Writes the TypeScript bindings for every command and the types they carry.
pub fn export_bindings(path: &std::path::Path) -> Result<(), String> {
    ymusic_specta!(tauri::Wry)
        .export(
            specta_typescript::Typescript::default()
                .header("// Run `pnpm bindings` after changing a command or a type it carries."),
            path,
        )
        .map_err(|error| error.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Before the builder, so plugin initialisation is logged too. The file
    // starts in setup, once the app knows its log directory.
    logging::init();
    tauri::Builder::default()
        // First, so a second launch hands over to the running window before
        // anything else starts, a second player above all.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            tray::show_window(app);
        }))
        // Before the windows are built, so the main window is resized and
        // placed while still hidden. It starts hidden (tauri.conf.json) and
        // `setup` shows it once it is where it was.
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_state_flags(platform::window::saved_state())
                .with_filter(|label| label == "main")
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_sharekit::init())
        .plugin(tauri_plugin_dialog::init())
        .register_uri_scheme_protocol(botguard::SCHEME, |_, request| botguard::respond(&request))
        .register_asynchronous_uri_scheme_protocol(images::SCHEME, |context, request, responder| {
            let images = context
                .app_handle()
                .state::<images::Images>()
                .inner()
                .clone();
            tauri::async_runtime::spawn(async move {
                responder.respond(images.respond(&request).await);
            });
        })
        .setup(|app| {
            logging::open(app.path().app_log_dir().ok().as_deref());
            let window = app
                .get_webview_window("main")
                .expect("the main window is declared in tauri.conf.json");
            platform::window::apply_backdrop(&window);
            platform::window::forward_touchpad_pinch(&window);
            // WebKitGTK's default cache model keeps up to 64 MB of images no
            // page shows any more. DOCUMENT_BROWSER caps that at 24 MB: enough
            // that going back to a page draws its artwork from memory at once,
            // where DOCUMENT_VIEWER keeps none and every visit waits on the
            // `img` scheme again (docs/memory.md).
            #[cfg(target_os = "linux")]
            let _ = window.with_webview(|webview| {
                use webkit2gtk::{CacheModel, WebContextExt, WebViewExt};
                if let Some(context) = webview.inner().context() {
                    context.set_cache_model(CacheModel::DocumentBrowser);
                }
            });
            platform::window::keep_on_screen(&window);
            let settings = open_settings(app.handle());
            let startup_settings = settings.get();
            app.manage(settings);
            app.manage(open_queue(app.handle()));

            // The loader already refuses to start without `libmpv.so.2` (mpv
            // 0.35), so what can still fail here is mpv itself. The app is a
            // music player without it, so say so and quit rather than open a
            // window where nothing plays.
            let started = match Player::new() {
                Ok(player) => {
                    // Media keys are a nicety; `attach` logs and carries on
                    // without them rather than failing startup.
                    let media = MediaSession::attach(&window);
                    player.observe(media.clone());
                    player.apply_settings(&startup_settings);
                    let volume = open_volume(app.handle());
                    if let Err(error) = player.remember_volume(volume.clone()) {
                        tracing::warn!("{error}");
                    }
                    app.manage(volume);
                    app.manage(player);
                    app.manage(media);
                    true
                }
                Err(error) => {
                    tracing::error!("{error}");
                    app.dialog()
                        .message(format!(
                            "yMusic plays audio through libmpv, and it would not start.\n\n\
                             Check that mpv 0.35 or newer is installed (the libmpv2 \
                             package on Debian and Ubuntu), then open yMusic again.\n\n\
                             {error}"
                        ))
                        .title("yMusic cannot play audio")
                        .kind(MessageDialogKind::Error)
                        // Not `AppHandle::exit`: on that path the window-state
                        // plugin saves the never-shown window's creation-time
                        // geometry over where the user last left it. Nothing
                        // else has an exit hook with work to do yet.
                        .show(|_| std::process::exit(1));
                    false
                }
            };

            app.manage(http::Http::new());
            app.manage(updates::Pending::default());
            app.manage(images::Images::new(cache_dir(app.handle()).join("images")));
            app.manage(matcher::Matcher::new(model_dir(app.handle())));
            app.manage(open_library(app.handle()));
            app.manage(open_history(app.handle()));
            app.manage(open_account(app.handle()));
            // Last, so nothing the page invokes finds its state missing. With
            // no mpv the window stays hidden behind the error dialog, and
            // there is no tray icon whose Quit would exit the app the way
            // the dialog must not.
            if started {
                tray::sync(app.handle(), startup_settings.close_to_tray);
                // A login launch stays in the tray. Without the tray there
                // would be no way back to the window, so it shows then too.
                let in_tray = autostart::launched_at_login() && tray::keeps_playing(app.handle());
                platform::window::reveal(&window, !in_tray);
                if in_tray {
                    tray::show_window_without_host(app.handle());
                }
            }
            autostart::refresh(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            match event {
                tauri::WindowEvent::CloseRequested { api, .. } => {
                    // Hidden in the tray, the app may next end in a logout
                    // or a kill, which skips the plugin's save on exit.
                    platform::window::save_state(window);
                    if tray::keeps_playing(window.app_handle()) {
                        api.prevent_close();
                        let _ = window.hide();
                    }
                }
                tauri::WindowEvent::Focused(false) => {
                    platform::window::save_state(window);
                }
                _ => {}
            }
        })
        .invoke_handler(ymusic_invoke_handler!(tauri::Wry))
        .build(tauri::generate_context!())
        .expect("error while building ymusic")
        .run(|app, event| {
            // Before `Exit`, where the window-state plugin saves.
            if let tauri::RunEvent::ExitRequested { .. } = event {
                platform::window::forget_unshown(app);
            }
            if let tauri::RunEvent::Exit = event {
                save_position(app);
                if let Some(player) = app.try_state::<Player>() {
                    player.flush_volume();
                }
            }
        });
}

/// Saves where the playing song is, on the way out. The frontend saves it as
/// it plays too, but only every few seconds, and it may be gone by now.
fn save_position<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    let (Some(player), Some(store)) = (app.try_state::<Player>(), app.try_state::<QueueStore>())
    else {
        return;
    };
    let Some((track_id, position_ms)) = player.position() else {
        return;
    };
    let position = QueuePosition {
        track_id,
        position_ms,
    };
    if let Err(error) = store.save_position(&position) {
        tracing::error!("{error}");
    }
}

/// Opens the on-disk library, falling back to an in-memory one if the data
/// directory cannot be used. A player that forgets your folders on restart is
/// a much better outcome than a player that refuses to start.
fn open_library<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Library {
    let art_dir = cache_dir(app).join("art");

    let db_path = app
        .path()
        .app_data_dir()
        .map(|dir| dir.join("library.sqlite3"));

    match db_path {
        Ok(path) => match Library::open(&path, art_dir.clone()) {
            Ok(library) => return library,
            Err(err) => tracing::error!(error = %err, "falling back to an in-memory library"),
        },
        Err(err) => {
            tracing::error!(error = %err, "no app data directory, using an in-memory library")
        }
    }

    Library::open_in_memory(art_dir).expect("an in-memory library cannot fail to open")
}

/// Opens the listening history, falling back to an in-memory one that is lost
/// on quit if the data directory cannot be used, or the file is damaged,
/// read-only or from a newer build. The file is left alone in every case, and
/// Recap and Settings say so.
fn open_history<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> History {
    match app.path().app_data_dir() {
        Ok(dir) => match History::open(&dir.join("userdata.sqlite3")) {
            Ok(history) => return history,
            Err(err) => {
                tracing::error!(error = %err, "falling back to an in-memory listening history")
            }
        },
        Err(err) => {
            tracing::error!(error = %err, "no app data directory, using an in-memory listening history")
        }
    }
    History::stand_in().expect("an in-memory listening history cannot fail to open")
}

#[expect(
    clippy::disallowed_methods,
    reason = "only without a cache directory, and losing it costs a download"
)]
fn cache_dir<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> std::path::PathBuf {
    app.path()
        .app_cache_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("ymusic"))
}

/// Where the matcher's model goes. Not `cache_dir`, whose fallback is a folder
/// any user of the computer can put files in: the model is loaded as code would be.
fn model_dir<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<std::path::PathBuf> {
    match app.path().app_cache_dir() {
        Ok(dir) => Some(dir.join("models").join("laya-multilingual")),
        Err(err) => {
            tracing::error!(error = %err, "no app cache directory, the matcher model is unavailable");
            None
        }
    }
}

fn open_queue<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> QueueStore {
    match app.path().app_data_dir() {
        Ok(dir) => QueueStore::open(dir),
        Err(err) => {
            tracing::error!(error = %err, "no app data directory, the queue will not persist");
            QueueStore::in_memory()
        }
    }
}

fn open_settings<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> SettingsStore {
    match app.path().app_data_dir() {
        Ok(dir) => SettingsStore::open(dir.join("settings.json")),
        Err(err) => {
            tracing::error!(error = %err, "no app data directory, settings will not persist");
            SettingsStore::in_memory()
        }
    }
}

/// The saved volume, beside the settings. Without a data directory every
/// launch starts at full volume, as it would with nothing saved.
fn open_volume<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> VolumeStore {
    match app.path().app_data_dir() {
        Ok(dir) => VolumeStore::open(dir.join("volume.json")),
        Err(err) => {
            tracing::error!(error = %err, "no app data directory, the volume will not persist");
            VolumeStore::in_memory()
        }
    }
}

#[expect(
    clippy::disallowed_methods,
    reason = "only without a data directory, and the file is encrypted"
)]
fn open_account<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Account {
    let dir = app.path().app_data_dir().unwrap_or_else(|err| {
        tracing::error!(error = %err, "no app data directory, the session will not persist");
        std::env::temp_dir().join("ymusic")
    });
    Account::open(dir.join("account.bin"), OsKeyring)
}

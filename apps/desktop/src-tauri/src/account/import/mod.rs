//! Importing the YouTube session from a browser the user is already signed in to.
//!
//! This is the same cookie session the sign-in window collects (see `sign_in`),
//! read from the browser's cookie store on disk instead. Firefox and its forks
//! keep cookies in the clear. Chromium browsers encrypt them, on Linux with a
//! key this can read from the Secret Service. On Windows they use app-bound
//! encryption, which only the browser itself can undo, so Windows offers
//! Firefox-family browsers only.
//!
//! The session stays shared with the browser: signing out there ends it here
//! too.

#[cfg(target_os = "linux")]
mod chromium;
mod firefox;

use rusqlite::{Connection, OpenFlags};
use std::{
    fs,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use tempfile::TempDir;

use super::sign_in::cookie_header;

/// A browser profile with a cookie store. The id is what the frontend sends
/// back to import it; the path behind it never leaves Rust.
#[derive(Clone, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct Browser {
    pub id: String,
    pub name: String,
    #[serde(skip)]
    store: Store,
}

#[derive(Clone, Debug, PartialEq)]
enum Store {
    /// A profile's `cookies.sqlite`.
    Firefox(PathBuf),
    /// A profile's `Cookies` database, and the name the browser most likely
    /// files its key under in the keyring ("Chrome" for "Chrome Safe Storage").
    #[cfg(target_os = "linux")]
    Chromium { cookies: PathBuf, keyring: String },
}

/// Every browser profile on this machine that has a cookie store.
pub fn browsers() -> Vec<Browser> {
    let home = home_dir();
    let mut found = Vec::new();
    for (name, roots) in firefox::roots(&home) {
        let stores: Vec<_> = roots
            .iter()
            .flat_map(|root| firefox::profiles(root))
            .collect();
        found.extend(labelled(name, stores));
    }
    #[cfg(target_os = "linux")]
    for (name, keyring, roots) in chromium::roots(&home) {
        let stores: Vec<_> = roots
            .iter()
            .flat_map(|root| chromium::profiles(root, &keyring))
            .collect();
        found.extend(labelled(&name, stores));
    }
    found
}

/// Reads the session out of one of `browsers()`, by its id, off the caller's
/// thread: reading the keyring can wait on an unlock prompt.
pub async fn import(id: String) -> Result<String, String> {
    // The blocking thread carries the caller's span, so its lines sit under
    // the right command.
    let span = tracing::Span::current();
    tauri::async_runtime::spawn_blocking(move || span.in_scope(|| read_session(&id)))
        .await
        .map_err(|error| error.to_string())?
}

/// The span names the browser, not the profile path in `id`, and neither the
/// span nor anything in it ever carries a cookie.
#[tracing::instrument(name = "import", skip_all, fields(browser = tracing::field::Empty))]
fn read_session(id: &str) -> Result<String, String> {
    let browser = browsers()
        .into_iter()
        .find(|b| b.id == id)
        .ok_or("that browser profile is gone")?;
    tracing::Span::current().record("browser", browser.name.as_str());
    let cookies = match &browser.store {
        Store::Firefox(path) => firefox::read(path),
        #[cfg(target_os = "linux")]
        Store::Chromium { cookies, keyring } => chromium::read(cookies, keyring),
    }
    .map_err(|error| format!("could not read {}'s cookies: {error}", browser.name))?;
    tracing::debug!(cookies = cookies.len(), "read the cookie store");
    cookie_header(&cookies).ok_or_else(|| format!("{} is not signed in to YouTube", browser.name))
}

/// Names each profile after its browser, adding the profile's own name only
/// when the browser has more than one.
fn labelled(browser: &str, stores: Vec<(String, Store)>) -> Vec<Browser> {
    let single = stores.len() == 1;
    stores
        .into_iter()
        .map(|(profile, store)| Browser {
            id: store_path(&store).to_string_lossy().into_owned(),
            name: if single {
                browser.to_string()
            } else {
                format!("{browser} ({profile})")
            },
            store,
        })
        .collect()
}

fn store_path(store: &Store) -> &Path {
    match store {
        Store::Firefox(path) => path,
        #[cfg(target_os = "linux")]
        Store::Chromium { cookies, .. } => cookies,
    }
}

fn home_dir() -> PathBuf {
    #[cfg(windows)]
    let home = std::env::var_os("USERPROFILE");
    #[cfg(not(windows))]
    let home = std::env::var_os("HOME");
    home.map(PathBuf::from).unwrap_or_default()
}

#[cfg(not(windows))]
fn config_dir(home: &Path) -> PathBuf {
    std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|dir| dir.is_absolute())
        .unwrap_or_else(|| home.join(".config"))
}

/// Whether a cookie set for `host` and `path` is sent to music.youtube.com.
fn applies_to_music(host: &str, path: &str) -> bool {
    matches!(
        host,
        ".youtube.com" | "music.youtube.com" | ".music.youtube.com"
    ) && path == "/"
}

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Opens a copy of a browser's cookie database. The browser may hold it open,
/// and its most recent writes may still sit in the write-ahead log beside it,
/// so both are copied to a private folder first.
///
/// Bind the folder first, as here. Variables drop in reverse order, and Windows
/// won't delete the copied cookies while the connection has them open.
fn open_copy(db: &Path) -> Result<(TempDir, Connection), String> {
    let dir = private_dir().map_err(|error| error.to_string())?;
    let copy = dir.path().join("cookies.sqlite");
    fs::copy(db, &copy).map_err(|error| error.to_string())?;
    let mut wal = db.as_os_str().to_owned();
    wal.push("-wal");
    let _ = fs::copy(&wal, dir.path().join("cookies.sqlite-wal"));
    let connection = Connection::open_with_flags(&copy, OpenFlags::SQLITE_OPEN_READ_WRITE)
        .map_err(|error| error.to_string())?;
    Ok((dir, connection))
}

/// A folder only this user can read, removed when dropped. It briefly holds
/// the copied cookies.
fn private_dir() -> std::io::Result<TempDir> {
    let mut builder = tempfile::Builder::new();
    builder.prefix("ymusic-import-");
    #[cfg(unix)]
    builder.permissions(std::os::unix::fs::PermissionsExt::from_mode(0o700));
    builder.tempdir()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn the_copied_cookies_sit_in_a_folder_only_this_user_can_read() {
        use std::os::unix::fs::PermissionsExt;

        let dir = private_dir().unwrap();
        let path = dir.path().to_path_buf();
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o700
        );
        drop(dir);
        assert!(!path.exists());
    }

    #[test]
    fn names_profiles_only_when_a_browser_has_several() {
        let store = |p: &str| Store::Firefox(PathBuf::from(p));
        let one = labelled("Firefox", vec![("default".into(), store("/a"))]);
        insta::assert_json_snapshot!("one_profile", one);
        let two = labelled(
            "Firefox",
            vec![
                ("default".into(), store("/a")),
                ("work".into(), store("/b")),
            ],
        );
        insta::assert_json_snapshot!("two_profiles", two);
    }
}

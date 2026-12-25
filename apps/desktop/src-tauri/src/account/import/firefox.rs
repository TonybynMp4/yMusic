//! Firefox and its forks, which keep their cookies in the clear.

use std::{
    fs,
    path::{Path, PathBuf},
};
use tauri::webview::Cookie;

#[cfg(not(windows))]
use super::config_dir;
use super::{applies_to_music, now_secs, open_copy, Store};

/// The folders holding each Firefox-family browser's `profiles.ini`, including
/// the Snap and Flatpak packages.
pub fn roots(home: &Path) -> Vec<(&'static str, Vec<PathBuf>)> {
    #[cfg(windows)]
    {
        let appdata = std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join("AppData/Roaming"));
        vec![
            ("Firefox", vec![appdata.join("Mozilla/Firefox")]),
            ("LibreWolf", vec![appdata.join("librewolf")]),
            ("Zen", vec![appdata.join("zen")]),
            ("Floorp", vec![appdata.join("Floorp")]),
            ("Waterfox", vec![appdata.join("Waterfox")]),
        ]
    }
    #[cfg(not(windows))]
    {
        let config = config_dir(home);
        let flatpak = |app: &str, dir: &str| home.join(".var/app").join(app).join(dir);
        vec![
            (
                "Firefox",
                vec![
                    home.join(".mozilla/firefox"),
                    config.join("mozilla/firefox"),
                    home.join("snap/firefox/common/.mozilla/firefox"),
                    flatpak("org.mozilla.firefox", ".mozilla/firefox"),
                    flatpak("org.mozilla.firefox", "config/mozilla/firefox"),
                ],
            ),
            (
                "LibreWolf",
                vec![
                    home.join(".librewolf"),
                    flatpak("io.gitlab.librewolf-community", ".librewolf"),
                ],
            ),
            (
                "Zen",
                vec![home.join(".zen"), flatpak("app.zen_browser.zen", ".zen")],
            ),
            (
                "Floorp",
                vec![
                    home.join(".floorp"),
                    flatpak("one.ablaze.floorp", ".floorp"),
                ],
            ),
            ("Waterfox", vec![home.join(".waterfox")]),
        ]
    }
}

/// The profiles `profiles.ini` lists, by name, that have a cookie store.
pub fn profiles(root: &Path) -> Vec<(String, Store)> {
    let Ok(ini) = fs::read_to_string(root.join("profiles.ini")) else {
        return Vec::new();
    };
    let mut profiles = Vec::new();
    let mut section = Vec::<(String, String)>::new();
    let mut flush = |section: &mut Vec<(String, String)>| {
        let get = |key: &str| {
            section
                .iter()
                .find(|(k, _)| k == key)
                .map(|(_, v)| v.as_str())
        };
        if let Some(path) = get("Path") {
            let dir = if get("IsRelative") == Some("0") {
                PathBuf::from(path)
            } else {
                root.join(path)
            };
            let cookies = dir.join("cookies.sqlite");
            if cookies.is_file() {
                let name = get("Name").unwrap_or(path).to_string();
                profiles.push((name, Store::Firefox(cookies)));
            }
        }
        section.clear();
    };
    let mut in_profile = false;
    for line in ini.lines().map(str::trim) {
        if line.starts_with('[') {
            flush(&mut section);
            in_profile = line.starts_with("[Profile");
        } else if let Some((key, value)) = line.split_once('=') {
            if in_profile {
                section.push((key.trim().to_string(), value.trim().to_string()));
            }
        }
    }
    flush(&mut section);
    profiles
}

pub fn read(db: &Path) -> Result<Vec<Cookie<'static>>, String> {
    let (_dir, connection) = open_copy(db)?;
    // Container tabs keep their own cookies under a non-empty origin
    // attribute; the session to import is the one outside any container.
    let mut statement = connection
        .prepare(
            "SELECT name, value, host, path, expiry FROM moz_cookies WHERE originAttributes = ''",
        )
        .map_err(|error| error.to_string())?;
    let now = now_secs();
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, i64>(4)?,
            ))
        })
        .map_err(|error| error.to_string())?;
    let mut cookies = Vec::new();
    for row in rows {
        let (name, value, host, path, expiry) = row.map_err(|error| error.to_string())?;
        // Newer Firefox stores the expiry in milliseconds, older in seconds.
        let expiry = if expiry > 100_000_000_000 {
            expiry / 1000
        } else {
            expiry
        };
        if applies_to_music(&host, &path) && expiry > now {
            cookies.push(Cookie::new(name, value));
        }
    }
    Ok(cookies)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;

    #[test]
    fn reads_firefox_profiles_and_their_youtube_session() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path();
        fs::write(
            root.join("profiles.ini"),
            "[General]\nVersion=2\n\n[Profile1]\nName=work\nIsRelative=1\nPath=abc.work\n\n\
             [Profile0]\nName=default-release\nIsRelative=1\nPath=xyz.default-release\nDefault=1\n",
        )
        .unwrap();
        fs::create_dir_all(root.join("abc.work")).unwrap();
        let profile = root.join("xyz.default-release");
        fs::create_dir_all(&profile).unwrap();
        let db = profile.join("cookies.sqlite");
        let connection = Connection::open(&db).unwrap();
        connection
            .execute_batch(
                "CREATE TABLE moz_cookies (name TEXT, value TEXT, host TEXT, path TEXT,
                   expiry INTEGER, originAttributes TEXT NOT NULL DEFAULT '');",
            )
            .unwrap();
        let future = now_secs() + 3600;
        for (name, host, path, expiry, origin) in [
            ("SAPISID", ".youtube.com", "/", future, ""),
            ("LOGIN_INFO", ".youtube.com", "/", future * 1000, ""),
            ("PREF", "music.youtube.com", "/", future, ""),
            ("OLD", ".youtube.com", "/", 1, ""),
            ("SID", ".google.com", "/", future, ""),
            ("WWW", "www.youtube.com", "/", future, ""),
            ("DEEP", ".youtube.com", "/embed", future, ""),
            ("BOXED", ".youtube.com", "/", future, "^userContextId=1"),
        ] {
            connection
                .execute(
                    "INSERT INTO moz_cookies VALUES (?1, 'v', ?2, ?3, ?4, ?5)",
                    rusqlite::params![name, host, path, expiry, origin],
                )
                .unwrap();
        }
        drop(connection);

        assert_eq!(
            profiles(root),
            vec![("default-release".to_string(), Store::Firefox(db.clone()))]
        );
        let names: Vec<_> = read(&db)
            .unwrap()
            .iter()
            .map(|c| c.name().to_string())
            .collect();
        assert_eq!(names, ["SAPISID", "LOGIN_INFO", "PREF"]);
    }
}

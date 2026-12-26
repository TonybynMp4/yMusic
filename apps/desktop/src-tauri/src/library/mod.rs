//! The local music library: a filesystem scan, tag extraction, and a SQLite
//! index that the UI queries.
//!
//! This exists before any YouTube code because a file on disk is the simplest
//! possible source: `resolve` hands back the same `StreamLease` shape a
//! googlevideo URL will, minus the headers and the expiry. Playback therefore
//! never learns that two kinds of track exist.

mod scan;
mod schema;

pub use scan::{is_supported_audio, ScanReport};

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use reqwest::Url;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

#[derive(Debug, thiserror::Error)]
pub enum LibraryError {
    #[error("library database error: {0}")]
    Db(#[from] rusqlite::Error),
    #[error("{0}")]
    Io(#[from] std::io::Error),
    #[error("no track in the library with id `{0}`")]
    UnknownTrack(String),
    #[error("the file for `{0}` is no longer on disk: {1}")]
    MissingFile(String, PathBuf),
    #[error("`{0}` is not a directory")]
    NotADirectory(PathBuf),
    #[error("could not check `{0}`: {1}")]
    Unchecked(PathBuf, std::io::Error),
}

/// Why a track has no lease, as the webview gets it.
#[derive(Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ResolveError {
    /// The file is no longer on disk, or the track no longer in the library:
    /// trying again will not help.
    pub missing: bool,
    pub message: String,
}

impl From<LibraryError> for ResolveError {
    fn from(error: LibraryError) -> Self {
        Self {
            missing: matches!(
                error,
                LibraryError::UnknownTrack(_) | LibraryError::MissingFile(..)
            ),
            message: error.to_string(),
        }
    }
}

pub type Result<T> = std::result::Result<T, LibraryError>;

/// The codec a file holds, the local half of `AudioCodec` in `@ymusic/core`.
/// Stored in SQLite by its serde name.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum AudioCodec {
    Opus,
    Aac,
    Mp3,
    Flac,
    Alac,
    Vorbis,
    Pcm,
    Unknown,
}

impl AudioCodec {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Opus => "opus",
            Self::Aac => "aac",
            Self::Mp3 => "mp3",
            Self::Flac => "flac",
            Self::Alac => "alac",
            Self::Vorbis => "vorbis",
            Self::Pcm => "pcm",
            Self::Unknown => "unknown",
        }
    }

    fn from_name(name: &str) -> Self {
        [
            Self::Opus,
            Self::Aac,
            Self::Mp3,
            Self::Flac,
            Self::Alac,
            Self::Vorbis,
            Self::Pcm,
        ]
        .into_iter()
        .find(|codec| codec.as_str() == name)
        .unwrap_or(Self::Unknown)
    }
}

impl rusqlite::types::ToSql for AudioCodec {
    fn to_sql(&self, a: rusqlite::types::Assign<'_>) -> rusqlite::Result<()> {
        self.as_str().to_sql(a)
    }
}

impl rusqlite::types::FromSql for AudioCodec {
    fn column_result(value: rusqlite::types::ValueRef<'_>) -> rusqlite::types::FromSqlResult<Self> {
        value.as_str().map(Self::from_name)
    }
}

/// Mirrors `Thumbnail` in `@ymusic/core`. Cover art is extracted to the cache
/// directory during a scan; the frontend converts `path` with Tauri's
/// `convertFileSrc` because a bare `file://` will not load in the webview.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CoverArt {
    pub path: String,
    pub width: u32,
    pub height: u32,
}

/// Mirrors `Track` in `@ymusic/core`, in its local-file flavour.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LocalTrack {
    /// Namespaced as `local:<hash>` so it can share a queue with `yt:` ids.
    pub id: String,
    pub path: String,
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub album_artist: Option<String>,
    pub track_number: Option<u32>,
    pub disc_number: Option<u32>,
    pub year: Option<u32>,
    pub duration_ms: Option<i64>,
    pub codec: AudioCodec,
    pub bitrate: Option<u32>,
    pub cover_art: Option<CoverArt>,
    /// When the file was first scanned, in seconds since the Unix epoch.
    pub added_at: i64,
}

/// Mirrors `StreamLease` in `@ymusic/core`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LocalLease {
    pub track_id: String,
    pub url: String,
    pub itag: Option<i64>,
    pub codec: AudioCodec,
    pub bitrate: Option<u32>,
    pub is_premium_format: bool,
    pub loudness_db: Option<f64>,
    pub headers: std::collections::HashMap<String, String>,
    pub expires_at: Option<i64>,
    pub player_client: Option<String>,
    pub degraded: Option<String>,
}

pub struct Library {
    conn: Mutex<Connection>,
    /// Where extracted cover art is written. Cache, not data: deleting it only
    /// costs a rescan.
    art_dir: PathBuf,
}

impl Library {
    pub fn open(db_path: &Path, art_dir: PathBuf) -> Result<Self> {
        if let Some(parent) = db_path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::create_dir_all(&art_dir)?;
        let conn = Connection::open(db_path)?;
        schema::migrate(&conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
            art_dir,
        })
    }

    /// For tests, and for the case where the data directory is unwritable: an
    /// in-memory library still lets the app run, it just forgets on exit.
    pub fn open_in_memory(art_dir: PathBuf) -> Result<Self> {
        std::fs::create_dir_all(&art_dir)?;
        let conn = Connection::open_in_memory()?;
        schema::migrate(&conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
            art_dir,
        })
    }

    fn with_conn<T>(&self, f: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
        let guard = self.conn.lock().expect("library mutex poisoned");
        f(&guard)
    }

    pub fn folders(&self) -> Result<Vec<String>> {
        self.with_conn(|conn| {
            let mut stmt = conn.prepare("SELECT path FROM folders ORDER BY path")?;
            let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
            Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
        })
    }

    pub fn add_folder(&self, path: &Path) -> Result<()> {
        let metadata = std::fs::metadata(path)
            .map_err(|error| LibraryError::Unchecked(path.to_path_buf(), error))?;
        if !metadata.is_dir() {
            return Err(LibraryError::NotADirectory(path.to_path_buf()));
        }
        let canonical = path.canonicalize()?;
        self.with_conn(|conn| {
            conn.execute(
                "INSERT OR IGNORE INTO folders (path) VALUES (?1)",
                [canonical.to_string_lossy().as_ref()],
            )?;
            Ok(())
        })
    }

    /// Forgets the folder and every track under it. Files on disk are untouched.
    pub fn remove_folder(&self, path: &str) -> Result<()> {
        self.with_conn(|conn| {
            conn.execute("DELETE FROM folders WHERE path = ?1", [path])?;
            conn.execute("DELETE FROM tracks WHERE folder = ?1", [path])?;
            Ok(())
        })
    }

    pub fn tracks(&self) -> Result<Vec<LocalTrack>> {
        self.with_conn(|conn| {
            let mut stmt = conn.prepare(&schema::select_all())?;
            let rows = stmt.query_map([], schema::row_to_track)?;
            Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
        })
    }

    /// Substring match across title, artist and album. Deliberately not FTS:
    /// a personal library is small enough that LIKE is instant, and FTS would
    /// need its own index to keep in sync with every scan.
    pub fn search(&self, query: &str) -> Result<Vec<LocalTrack>> {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return self.tracks();
        }
        let pattern = format!(
            "%{}%",
            trimmed
                .replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_")
        );
        self.with_conn(|conn| {
            let sql = format!(
                "{} WHERE title LIKE ?1 ESCAPE '\\' OR artist LIKE ?1 ESCAPE '\\' \
                 OR IFNULL(album, '') LIKE ?1 ESCAPE '\\' {}",
                schema::SELECT_TRACK_COLUMNS_NO_ORDER,
                schema::TRACK_ORDER
            );
            let mut stmt = conn.prepare(&sql)?;
            let rows = stmt.query_map([&pattern], schema::row_to_track)?;
            Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
        })
    }

    pub fn track(&self, id: &str) -> Result<LocalTrack> {
        self.with_conn(|conn| {
            let sql = format!("{} WHERE id = ?1", schema::SELECT_TRACK_COLUMNS_NO_ORDER);
            let mut stmt = conn.prepare(&sql)?;
            let mut rows = stmt.query_map([id], schema::row_to_track)?;
            match rows.next() {
                Some(track) => Ok(track?),
                None => Err(LibraryError::UnknownTrack(id.to_string())),
            }
        })
    }

    /// The local analogue of resolving a stream. The file is checked here
    /// rather than at play time so a moved file surfaces as a clear error
    /// instead of an opaque mpv failure.
    pub fn resolve(&self, id: &str) -> Result<LocalLease> {
        let track = self.track(id)?;
        let path = PathBuf::from(&track.path);
        // Any other error, such as a folder that can't be opened, may clear.
        // Windows reports a share it can't find as a missing file too.
        match path.try_exists() {
            Ok(true) => {}
            Ok(false) => return Err(LibraryError::MissingFile(id.to_string(), path)),
            Err(error) => return Err(LibraryError::Unchecked(path, error)),
        }
        Ok(LocalLease {
            track_id: track.id,
            url: file_url(&path),
            itag: None,
            codec: track.codec,
            bitrate: track.bitrate,
            is_premium_format: false,
            loudness_db: None,
            headers: std::collections::HashMap::new(),
            expires_at: None,
            player_client: None,
            degraded: None,
        })
    }

    /// Rescans every registered folder. Unchanged files are skipped by mtime,
    /// so a rescan of a large library costs a stat per file rather than a full
    /// tag parse.
    pub fn scan_all(&self) -> Result<ScanReport> {
        let mut report = ScanReport::default();
        for folder in self.folders()? {
            report.merge(self.scan_folder(Path::new(&folder))?);
        }
        Ok(report)
    }

    pub fn scan_folder(&self, folder: &Path) -> Result<ScanReport> {
        scan::scan_folder(self, folder)
    }

    /// The cover image at the top of a folder in the library, if it has one.
    /// Only folders the user added: the webview names the path, and should
    /// not be able to copy images out of arbitrary directories.
    pub fn folder_cover(&self, path: &str) -> Result<Option<CoverArt>> {
        if !self.folders()?.iter().any(|folder| folder == path) {
            return Ok(None);
        }
        scan::folder_cover(self, Path::new(path))
    }

    pub(crate) fn art_dir(&self) -> &Path {
        &self.art_dir
    }
}

/// mpv wants a URL, and a percent-encoded `file://` is the portable way to
/// hand it a path containing spaces or `#`. A path with no URL goes as it is.
/// So does one on a Windows network share: its URL names the server as the
/// host, which mpv would read as the first folder of a relative path.
fn file_url(path: &Path) -> String {
    Url::from_file_path(path)
        .ok()
        .filter(|url| url.host_str().is_none())
        .map_or_else(|| path.to_string_lossy().into_owned(), String::from)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn a_file_url_escapes_what_a_url_gives_a_meaning() {
        assert_eq!(
            file_url(Path::new("/music/a b/#1? 100%.flac")),
            "file:///music/a%20b/%231%3F%20100%25.flac"
        );
    }
}

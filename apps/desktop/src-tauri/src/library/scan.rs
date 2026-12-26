//! Filesystem walk and tag extraction.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use lofty::file::{AudioFile, FileType, TaggedFileExt};
use lofty::probe::Probe;
use lofty::tag::{Accessor, ItemKey, Tag};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use walkdir::WalkDir;

use super::{AudioCodec, CoverArt, Library, Result};

/// Extensions mpv can decode and lofty can read tags from. Checked before
/// opening anything, so a folder of JPEGs costs one string compare each.
const AUDIO_EXTENSIONS: &[&str] = &[
    "mp3", "flac", "m4a", "m4b", "aac", "ogg", "oga", "opus", "wav", "wv", "aiff", "aif", "ape",
    "mpc", "alac",
];

/// Image files a folder's cover art is commonly saved as, best first. Matched
/// on the stem, in any case, with any of `COVER_EXTENSIONS`.
const COVER_NAMES: &[&str] = &["cover", "folder", "front", "album"];
const COVER_EXTENSIONS: &[&str] = &["jpg", "jpeg", "png", "webp"];

pub fn is_supported_audio(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| AUDIO_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

#[derive(Debug, Default, Clone, Serialize, Deserialize, PartialEq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ScanReport {
    pub added: usize,
    pub updated: usize,
    /// Skipped because the file has not changed since the last scan.
    pub unchanged: usize,
    /// Files that looked like audio but could not be read. Reported rather
    /// than thrown away so a corrupt file is visible instead of silently
    /// missing from the library.
    pub failed: Vec<ScanFailure>,
    /// Library folders the scan could not look in, such as one on an unplugged
    /// drive. A subfolder is only logged: a drive's `lost+found` would be here
    /// after every scan.
    pub unreadable_folders: Vec<ScanFailure>,
    pub removed: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ScanFailure {
    pub path: String,
    pub reason: String,
}

impl ScanReport {
    pub fn merge(&mut self, other: ScanReport) {
        self.added += other.added;
        self.updated += other.updated;
        self.unchanged += other.unchanged;
        self.removed += other.removed;
        self.failed.extend(other.failed);
        self.unreadable_folders.extend(other.unreadable_folders);
    }
}

/// Stable across runs and independent of tags, so re-tagging a file updates the
/// existing row instead of orphaning it and creating a duplicate. Moving the
/// file does create a new id -- that is the tradeoff for not having to
/// content-hash every file on every scan.
fn track_id_for(path: &Path) -> String {
    format!("local:{}", short_hash(path.to_string_lossy().as_bytes()))
}

/// The first 16 hex characters of the bytes' SHA-256.
fn short_hash(bytes: &[u8]) -> String {
    Sha256::digest(bytes)[..8]
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// SQLite has no unsigned integer type, so times are carried as i64.
fn mtime_of(path: &Path) -> i64 {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

#[tracing::instrument(name = "scan", skip(library), fields(folder = %folder.display()))]
pub(super) fn scan_folder(library: &Library, folder: &Path) -> Result<ScanReport> {
    let folder_key = folder.to_string_lossy().to_string();
    let mut report = ScanReport::default();
    let mut seen = HashSet::new();
    // A library folder inside this one can be on an unplugged drive, whose mount
    // point is then gone from here without an error.
    let mut unreadable: Vec<PathBuf> = library
        .folders()?
        .into_iter()
        .map(PathBuf::from)
        .filter(|other| other.starts_with(folder) && std::fs::read_dir(other).is_err())
        .collect();

    for entry in WalkDir::new(folder).follow_links(false) {
        let entry = match entry {
            Ok(entry) => entry,
            Err(error) => {
                let path = error.path().unwrap_or(folder);
                tracing::warn!(path = %path.display(), %error, "could not look in a folder");
                // An error partway through a listing has no path. The folder did
                // open then, so it is not reported.
                if error.path() == Some(folder) {
                    report.unreadable_folders.push(ScanFailure {
                        path: folder_key.clone(),
                        reason: error
                            .io_error()
                            .map_or_else(|| error.to_string(), |io| io.to_string()),
                    });
                }
                // Spelled as the `path` column has it, for `prune_missing`.
                unreadable.push(PathBuf::from(path.to_string_lossy().into_owned()));
                continue;
            }
        };
        if !entry.file_type().is_file() || !is_supported_audio(entry.path()) {
            continue;
        }
        let path = entry.path();
        let id = track_id_for(path);
        seen.insert(id.clone());

        let mtime = mtime_of(path);
        let known_mtime: Option<i64> = library.with_conn(|conn| {
            Ok(conn
                .query_row("SELECT mtime FROM tracks WHERE id = ?1", [&id], |row| {
                    row.get(0)
                })
                .ok())
        })?;

        if known_mtime == Some(mtime) {
            report.unchanged += 1;
            continue;
        }
        let is_update = known_mtime.is_some();

        match index_file(library, &folder_key, &id, path, mtime) {
            Ok(()) if is_update => report.updated += 1,
            Ok(()) => report.added += 1,
            Err(err) => {
                tracing::debug!(path = %path.display(), error = %err, "could not index");
                report.failed.push(ScanFailure {
                    path: path.to_string_lossy().to_string(),
                    reason: err.to_string(),
                })
            }
        }
    }

    report.removed = prune_missing(library, &folder_key, &seen, &unreadable)?;
    tracing::debug!(
        added = report.added,
        updated = report.updated,
        unchanged = report.unchanged,
        removed = report.removed,
        failed = report.failed.len(),
        unreadable_folders = report.unreadable_folders.len(),
        "scanned"
    );
    Ok(report)
}

/// Drops rows for files that vanished from the folder since the last scan. Files
/// under an `unreadable` path were not looked for, so their rows stay: the drive
/// they are on may only be unplugged.
fn prune_missing(
    library: &Library,
    folder_key: &str,
    seen: &HashSet<String>,
    unreadable: &[PathBuf],
) -> Result<usize> {
    library.with_conn(|conn| {
        let mut stmt = conn.prepare("SELECT id, path FROM tracks WHERE folder = ?1")?;
        let existing: Vec<(String, String)> = stmt
            .query_map([folder_key], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        let mut removed = 0;
        for (id, path) in existing {
            let skipped = unreadable
                .iter()
                .any(|dir| Path::new(&path).starts_with(dir));
            if !skipped && !seen.contains(&id) {
                conn.execute("DELETE FROM tracks WHERE id = ?1", [&id])?;
                removed += 1;
            }
        }
        Ok(removed)
    })
}

fn index_file(
    library: &Library,
    folder_key: &str,
    id: &str,
    path: &Path,
    mtime: i64,
) -> Result<()> {
    let tagged = Probe::open(path).map_err(to_io)?.read().map_err(to_io)?;

    let properties = tagged.properties();
    let duration_ms = {
        let ms = properties.duration().as_millis();
        if ms == 0 {
            None
        } else {
            Some(ms as i64)
        }
    };
    let codec = codec_of(tagged.file_type());
    let bitrate = properties.audio_bitrate().filter(|b| *b > 0);

    let tag = tagged.primary_tag().or_else(|| tagged.first_tag());

    // An untitled file is still playable, so fall back to the filename rather
    // than refusing to index it.
    let title = tag
        .and_then(|t| t.title().map(|s| s.to_string()))
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| {
            path.file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_default()
        });
    let artist = tag
        .and_then(|t| t.artist().map(|s| s.to_string()))
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "Unknown Artist".to_string());
    let album = tag
        .and_then(|t| t.album().map(|s| s.to_string()))
        .filter(|s| !s.trim().is_empty());
    let album_artist = tag
        .and_then(|t| t.get_string(ItemKey::AlbumArtist).map(|s| s.to_string()))
        .filter(|s| !s.trim().is_empty());
    let track_number = tag.and_then(|t| t.track());
    let disc_number = tag.and_then(|t| t.disk());
    let year = tag.and_then(|t| t.date().map(|date| u32::from(date.year)));

    let art = tag.and_then(|t| extract_cover_art(library, id, t).ok().flatten());

    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);

    library.with_conn(|conn| {
        conn.execute(
            "INSERT INTO tracks (id, folder, path, title, artist, album, album_artist,
                track_number, disc_number, year, duration_ms, codec, bitrate,
                art_path, art_width, art_height, mtime, added_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)
             ON CONFLICT(id) DO UPDATE SET
                folder = excluded.folder, path = excluded.path, title = excluded.title,
                artist = excluded.artist, album = excluded.album,
                album_artist = excluded.album_artist, track_number = excluded.track_number,
                disc_number = excluded.disc_number, year = excluded.year,
                duration_ms = excluded.duration_ms, codec = excluded.codec,
                bitrate = excluded.bitrate, art_path = excluded.art_path,
                art_width = excluded.art_width, art_height = excluded.art_height,
                mtime = excluded.mtime",
            params![
                id,
                folder_key,
                path.to_string_lossy(),
                title,
                artist,
                album,
                album_artist,
                track_number,
                disc_number,
                year,
                duration_ms,
                codec,
                bitrate,
                art.as_ref().map(|a| a.0.clone()),
                art.as_ref().map(|a| a.1),
                art.as_ref().map(|a| a.2),
                mtime,
                now,
            ],
        )?;
        Ok(())
    })
}

/// Writes the first embedded picture to the art cache and returns
/// (path, width, height). Art is written once per track id and overwritten on
/// rescan, so the cache cannot grow without bound.
fn extract_cover_art(library: &Library, id: &str, tag: &Tag) -> Result<Option<(String, u32, u32)>> {
    let Some(picture) = tag.pictures().first() else {
        return Ok(None);
    };
    let extension = picture
        .mime_type()
        .and_then(|mime| match mime.as_str() {
            "image/png" => Some("png"),
            "image/jpeg" => Some("jpg"),
            "image/webp" => Some("webp"),
            _ => None,
        })
        .unwrap_or("bin");

    // `local:` is in the id and is not legal in a Windows filename.
    let file_name = format!("{}.{extension}", id.replace(':', "_"));
    let out = library.art_dir().join(file_name);
    std::fs::write(&out, picture.data())?;

    // Dimensions are only a hint for layout; the webview scales the real image
    // anyway, so an unparsed header is not worth failing a scan over.
    let (width, height) = image_dimensions(picture.data()).unwrap_or((0, 0));
    Ok(Some((out.to_string_lossy().to_string(), width, height)))
}

/// A folder's own cover image, copied to the art cache because the webview
/// can only load images from there. Only the folder's top level counts: a
/// cover inside an album's subfolder belongs to that album, not the folder.
/// Songs never take it, they keep the art embedded in their own tags.
pub(super) fn folder_cover(library: &Library, folder: &Path) -> Result<Option<CoverArt>> {
    // Named after the folder and the image's bytes: a replaced cover gets a
    // new name, so a new asset URL, and the webview cannot keep the old one.
    let prefix = format!(
        "folder_{}_",
        short_hash(folder.to_string_lossy().as_bytes())
    );
    let cover = match cover_in(folder) {
        Ok(cover) => cover,
        // On a drive that is away, say. Its cover is still the last one seen.
        Err(error) => {
            tracing::debug!(folder = %folder.display(), %error, "could not look for a cover");
            return cached_cover(library.art_dir(), &prefix);
        }
    };
    let found = match cover {
        Some((image, extension)) => {
            let data = std::fs::read(&image)?;
            let file = format!("{prefix}{}.{extension}", short_hash(&data));
            Some((data, file))
        }
        None => None,
    };
    // A cover replaced or removed leaves no stale copy.
    for entry in std::fs::read_dir(library.art_dir())?.filter_map(|entry| entry.ok()) {
        let name = entry.file_name().to_string_lossy().to_string();
        let kept = found.as_ref().is_some_and(|(_, file)| *file == name);
        if name.starts_with(&prefix) && !kept {
            let _ = std::fs::remove_file(entry.path());
        }
    }
    let Some((data, file)) = found else {
        return Ok(None);
    };
    let out = library.art_dir().join(file);
    if !out.try_exists()? {
        std::fs::write(&out, &data)?;
    }
    Ok(Some(cover_art(&out, &data)))
}

/// The copy in the art cache whose name starts with `prefix`, if there is one.
fn cached_cover(art_dir: &Path, prefix: &str) -> Result<Option<CoverArt>> {
    let copy = std::fs::read_dir(art_dir)?
        .filter_map(|entry| entry.ok())
        .find(|entry| entry.file_name().to_string_lossy().starts_with(prefix));
    let Some(copy) = copy else {
        return Ok(None);
    };
    let path = copy.path();
    Ok(Some(cover_art(&path, &std::fs::read(&path)?)))
}

/// The cover at `path`, whose bytes are `data`.
fn cover_art(path: &Path, data: &[u8]) -> CoverArt {
    let (width, height) = image_dimensions(data).unwrap_or((0, 0));
    CoverArt {
        path: path.to_string_lossy().to_string(),
        width,
        height,
    }
}

/// The best-named cover image directly in `dir`, if any, with its extension
/// in lower case.
fn cover_in(dir: &Path) -> std::io::Result<Option<(PathBuf, String)>> {
    let best = std::fs::read_dir(dir)?
        .filter_map(|entry| entry.ok())
        .filter_map(|entry| {
            let path = entry.path();
            let stem = path.file_stem()?.to_str()?.to_ascii_lowercase();
            let extension = path.extension()?.to_str()?.to_ascii_lowercase();
            if !COVER_EXTENSIONS.contains(&extension.as_str()) || !path.is_file() {
                return None;
            }
            let rank = COVER_NAMES.iter().position(|name| *name == stem)?;
            Some((rank, path, extension))
        })
        .min();
    Ok(best.map(|(_, path, extension)| (path, extension)))
}

/// Read from the header, for the formats a cover comes in.
fn image_dimensions(data: &[u8]) -> Option<(u32, u32)> {
    let size = imagesize::blob_size(data).ok()?;
    Some((size.width.try_into().ok()?, size.height.try_into().ok()?))
}

fn codec_of(file_type: FileType) -> AudioCodec {
    match file_type {
        FileType::Mpeg => AudioCodec::Mp3,
        FileType::Flac => AudioCodec::Flac,
        // Could also be ALAC; lofty does not expose the codec through the
        // generic handle, and the distinction does not change playback.
        FileType::Mp4 => AudioCodec::Aac,
        FileType::Opus => AudioCodec::Opus,
        FileType::Vorbis => AudioCodec::Vorbis,
        FileType::Wav | FileType::Aiff => AudioCodec::Pcm,
        _ => AudioCodec::Unknown,
    }
}

fn to_io(err: lofty::error::FileParseError) -> std::io::Error {
    std::io::Error::new(std::io::ErrorKind::InvalidData, err.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cover_in_prefers_cover_over_folder_and_ignores_other_images() {
        let dir = std::env::temp_dir().join(format!("ymusic-cover-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        for name in ["scan.jpg", "Folder.JPG", "notes.txt"] {
            std::fs::write(dir.join(name), b"x").unwrap();
        }
        assert_eq!(
            cover_in(&dir).unwrap(),
            Some((dir.join("Folder.JPG"), "jpg".to_string()))
        );
        std::fs::write(dir.join("cover.png"), b"x").unwrap();
        assert_eq!(
            cover_in(&dir).unwrap(),
            Some((dir.join("cover.png"), "png".to_string()))
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn reads_the_size_of_a_webp_cover() {
        // A black 30 by 20 image.
        let webp = [
            0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50,
            0x38, 0x4c, 0x0e, 0x00, 0x00, 0x00, 0x2f, 0x1d, 0xc0, 0x04, 0x00, 0x07, 0x10, 0x11,
            0xfd, 0x0f, 0x44, 0x44, 0xff, 0x03,
        ];
        assert_eq!(image_dimensions(&webp), Some((30, 20)));
        assert_eq!(image_dimensions(b"not an image"), None);
    }

    #[test]
    fn a_replaced_folder_cover_gets_a_new_copy_and_the_old_one_goes() {
        let root = std::env::temp_dir().join(format!("ymusic-folder-cover-{}", std::process::id()));
        let (folder, art) = (root.join("music"), root.join("art"));
        std::fs::create_dir_all(&folder).unwrap();
        let library = Library::open_in_memory(art.clone()).unwrap();
        let copy = || folder_cover(&library, &folder).unwrap().map(|art| art.path);

        std::fs::write(folder.join("cover.jpg"), b"first").unwrap();
        let first = copy().expect("a copy of the cover");
        assert_eq!(
            copy().as_ref(),
            Some(&first),
            "unchanged bytes keep the copy"
        );

        std::fs::write(folder.join("cover.jpg"), b"second").unwrap();
        let second = copy().expect("a copy of the new cover");
        assert_ne!(second, first, "a new image gets a new URL");
        assert!(!Path::new(&first).exists(), "the old copy is removed");

        let away = root.join("unplugged");
        std::fs::rename(&folder, &away).unwrap();
        assert_eq!(copy().as_ref(), Some(&second), "kept while it is away");
        std::fs::rename(&away, &folder).unwrap();

        std::fs::remove_file(folder.join("cover.jpg")).unwrap();
        assert_eq!(copy(), None);
        assert!(!Path::new(&second).exists());
        std::fs::remove_dir_all(&root).unwrap();
    }
}

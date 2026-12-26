//! Parses Google Takeout YouTube Music watch history exports (`.json` or
//! `.zip`) into normalised plays ready to preview or import.
//!
//! Only fields needed for listening history are kept: video id, title, channel
//! name/id and timestamp. Plain YouTube videos, ads and removed entries are
//! filtered out while streaming the JSON array, and file reads are strictly
//! size-bounded to protect against ZIP bombs or oversized inputs.

use std::fmt;
use std::fs::File;
use std::io::{BufReader, Read, Seek, SeekFrom};
use std::path::Path;

use chrono::{DateTime, Local, Offset, TimeZone};
use serde::de::{DeserializeSeed, IgnoredAny, SeqAccess, Visitor};
use serde::{Deserialize, Deserializer};
use unicode_normalization::UnicodeNormalization;
use zip::read::{Config, ZipFileEntry};
use zip::result::ZipError;
use zip::unstable::read::ZipIterable;
use zip::ZipReadOptions;

use super::title::clip;
use super::{HeardArtist, HistoryError, Result};

/// Maximum uncompressed JSON bytes read from one Takeout file, over every ZIP
/// entry tried.
const MAX_TAKEOUT_BYTES: u64 = 256 * 1024 * 1024;

/// Maximum plays kept from one file.
const MAX_TAKEOUT_PLAYS: usize = 2_000_000;

/// How many ZIP entries are read to find the watch history when none has its
/// English name. A Takeout history folder only holds two or three files.
const MAX_ZIP_FALLBACKS: usize = 8;

/// Maximum entries in a ZIP, which bounds the time spent going over them.
const MAX_ZIP_ENTRIES: usize = 50_000;

/// Maximum bytes read of a ZIP's index: over 300 for each of `MAX_ZIP_ENTRIES`. The
/// index also holds names and comments, and its entry count is only a claim.
const MAX_ZIP_INDEX_BYTES: u64 = 16 * 1024 * 1024;

/// 2005-01-01 UTC, the year YouTube opened. Nothing was played before it.
const EARLIEST_PLAY: i64 = 1_104_537_600;

/// How far ahead of this computer's clock a play may be, in seconds.
const CLOCK_SLACK: i64 = 24 * 60 * 60;

/// Prefixes Google Takeout puts in front of the watched video title across
/// common export locales.
const WATCHED_PREFIXES: &[&str] = &[
    "Watched ",
    "Vous avez regardé ",
    "Regardé ",
    "Angesehen: ",
    "Has visto ",
    "Visto ",
    "Hai guardato ",
    "Assistiu a ",
    "Bekeken: ",
    "Obejrzano: ",
    "視聴しました: ",
    "시청함: ",
    "観た動画: ",
];

/// Suffixes used in locales where the watched verb follows the title.
const WATCHED_SUFFIXES: &[&str] = &[
    " を視聴しました",
    "을(를) 시청했습니다",
    "을 시청했습니다",
    "를 시청했습니다",
];

/// Placeholder titles Google Takeout emits for deleted or private videos.
const REMOVED_TITLES: &[&str] = &[
    "a video that has been removed",
    "une vidéo qui a été supprimée",
    "ein video, das entfernt wurde",
    "un video que se quitó",
    "un vídeo que se ha eliminado",
    "un video che è stato rimosso",
    "um vídeo que foi removido",
    "削除された動画",
    "삭제된 동영상",
];

/// Suffixes YouTube adds to auto-generated music topic channels.
const TOPIC_SUFFIXES: &[&str] = &[
    " - Topic",
    " - Thème",
    " - Thema",
    " - Tema",
    " - トピック",
    " - 주제",
];

/// What the watch history export is called in the languages it is known in.
const HISTORY_MARKERS: &[&str] = &[
    "history",
    "historique",
    "verlauf",
    "historial",
    "cronologia",
    "geschiedenis",
    "histórico",
    "historia",
    "履歴",
    "기록",
];

/// Path segments that indicate non-watch YouTube history exports inside a ZIP.
const EXCLUDED_HISTORY_MARKERS: &[&str] = &[
    "search",
    "recherche",
    "suche",
    "suchverlauf",
    "busqueda",
    "búsqueda",
    "ricerche",
    "pesquisa",
    "zoek",
    "wyszukiwa",
    "検索",
    "검색",
    "comment",
    "playlist",
    "subscription",
];

#[derive(Debug, Deserialize)]
struct RawEntry {
    header: Option<String>,
    title: Option<String>,
    #[serde(rename = "titleUrl")]
    title_url: Option<String>,
    subtitles: Option<FirstSubtitle>,
    time: Option<String>,
    details: Option<AdDetails>,
}

#[derive(Debug, Deserialize)]
struct RawSubtitle {
    name: Option<String>,
    url: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RawDetail {
    name: Option<String>,
}

/// The first of an entry's `subtitles`, which names the channel. The rest are
/// read past, never kept.
#[derive(Debug)]
struct FirstSubtitle(Option<RawSubtitle>);

impl<'de> Deserialize<'de> for FirstSubtitle {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> std::result::Result<Self, D::Error> {
        struct First;
        impl<'de> Visitor<'de> for First {
            type Value = FirstSubtitle;

            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("an array of subtitles")
            }

            fn visit_seq<A: SeqAccess<'de>>(
                self,
                mut seq: A,
            ) -> std::result::Result<Self::Value, A::Error> {
                let first = seq.next_element()?;
                while seq.next_element::<IgnoredAny>()?.is_some() {}
                Ok(FirstSubtitle(first))
            }
        }
        deserializer.deserialize_seq(First)
    }
}

/// Whether an entry's `details` say it was an ad.
#[derive(Debug)]
struct AdDetails(bool);

impl<'de> Deserialize<'de> for AdDetails {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> std::result::Result<Self, D::Error> {
        struct AnyAd;
        impl<'de> Visitor<'de> for AnyAd {
            type Value = AdDetails;

            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("an array of details")
            }

            fn visit_seq<A: SeqAccess<'de>>(
                self,
                mut seq: A,
            ) -> std::result::Result<Self::Value, A::Error> {
                while let Some(detail) = seq.next_element::<RawDetail>()? {
                    if detail.name.as_deref().is_some_and(names_ads) {
                        while seq.next_element::<IgnoredAny>()?.is_some() {}
                        return Ok(AdDetails(true));
                    }
                }
                Ok(AdDetails(false))
            }
        }
        deserializer.deserialize_seq(AnyAd)
    }
}

#[derive(Debug, Clone)]
pub struct TakeoutPlay {
    pub track_id: String,
    pub title: String,
    pub artist: Option<HeardArtist>,
    /// True when the Takeout channel ended with " - Topic" (an official YouTube
    /// Music audio track rather than a music video or user upload).
    pub is_topic: bool,
    /// Unix timestamp in seconds (UTC).
    pub started_at: i64,
    /// The same moment in milliseconds, which orders plays within one second.
    pub started_at_ms: i64,
    /// Local timezone offset at `started_at`, in minutes east of UTC.
    pub utc_offset_minutes: i32,
}

#[derive(Debug, Clone)]
pub struct ParsedTakeout {
    pub file_name: String,
    pub total_entries: u32,
    pub skipped_non_music: u32,
    pub skipped_ads: u32,
    pub skipped_removed: u32,
    /// Chronologically sorted (oldest first) YouTube Music plays.
    pub plays: Vec<TakeoutPlay>,
}

/// Reads a Google Takeout `.json` file or `.zip` archive containing the
/// YouTube watch history JSON.
pub fn parse_file(path: &Path) -> Result<ParsedTakeout> {
    let file_name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "takeout".to_string());
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase);

    match ext.as_deref() {
        Some("zip") => parse_watch_history_from_zip(path, file_name, MAX_TAKEOUT_BYTES),
        _ => {
            let file = File::open(path)?;
            parse_json_reader(
                BufReader::new(file),
                file_name,
                &mut ReadBudget::new(MAX_TAKEOUT_BYTES),
            )
        }
    }
}

fn parse_watch_history_from_zip(
    path: &Path,
    file_name: String,
    max_bytes: u64,
) -> Result<ParsedTakeout> {
    let mut file = BufReader::new(File::open(path)?);
    let mut budget = ReadBudget::new(max_bytes);

    let mut exact: Option<ZipFileEntry> = None;
    let mut fallbacks: Vec<ZipFileEntry> = Vec::new();
    scan_zip(&mut file, MAX_ZIP_ENTRIES, MAX_ZIP_INDEX_BYTES, |entry| {
        // A name that can't be decoded is not one of these.
        let Ok(name) = entry.name() else {
            return true;
        };
        // An archive made on a Mac spells accents as separate marks.
        let lower: String = name.to_lowercase().nfc().collect();
        if !lower.ends_with(".json") {
            return true;
        }
        if lower.ends_with("/watch-history.json") || lower == "watch-history.json" {
            exact = Some(entry);
            return false;
        }
        let in_youtube = lower.contains("youtube");
        let looks_history = HISTORY_MARKERS.iter().any(|marker| lower.contains(marker));
        let is_excluded = EXCLUDED_HISTORY_MARKERS
            .iter()
            .any(|marker| lower.contains(marker));
        if in_youtube && looks_history && !is_excluded && fallbacks.len() < MAX_ZIP_FALLBACKS {
            fallbacks.push(entry);
        }
        true
    })?;

    if let Some(entry) = exact {
        let entry = entry
            .with_reader(&mut file, ZipReadOptions::new())
            .map_err(|_| HistoryError::Import("could not extract watch-history.json".into()))?;
        return parse_json_reader(BufReader::new(entry), file_name, &mut budget);
    }

    // Entries can share the same data, so all of them read from one budget.
    let mut best: Option<ParsedTakeout> = None;
    for entry in fallbacks {
        let Ok(entry) = entry.with_reader(&mut file, ZipReadOptions::new()) else {
            continue;
        };
        let parsed = match parse_json_reader(BufReader::new(entry), file_name.clone(), &mut budget)
        {
            Ok(parsed) => parsed,
            Err(err @ (HistoryError::ImportTooLarge(_) | HistoryError::TooManyPlays(_))) => {
                return Err(err)
            }
            Err(_) => continue,
        };
        let size = |p: &ParsedTakeout| (p.plays.len(), p.total_entries);
        if parsed.total_entries > 0 && best.as_ref().is_none_or(|b| size(&parsed) > size(b)) {
            best = Some(parsed);
        }
    }

    best.ok_or_else(|| {
        HistoryError::Import(
            "no YouTube watch-history.json found in this ZIP archive (choose JSON format in Google Takeout)"
                .into(),
        )
    })
}

/// Goes over the entries of a ZIP whose index is no larger than given, until
/// `visit` returns false.
///
/// `ZipArchive` would hold the whole index in memory, and makes room for as many
/// entries as the archive claims. `ZipIterable` reads one at a time. It is outside
/// the crate's semver promise, so an update may move it.
fn scan_zip<R: Read + Seek>(
    reader: R,
    max_entries: usize,
    max_index_bytes: u64,
    mut visit: impl FnMut(ZipFileEntry<'static>) -> bool,
) -> Result<()> {
    let mut reader = IndexLimit {
        inner: reader,
        left: max_index_bytes,
    };
    let mut scan = || {
        let mut archive = ZipIterable::try_new(&mut reader, Config::default())?;
        if archive.len() > max_entries {
            return Ok(false);
        }
        for entry in archive.files()? {
            if !visit(entry?) {
                break;
            }
        }
        Ok::<_, ZipError>(true)
    };
    let scanned = scan();
    // Nothing is left once a read was refused for going over.
    if reader.left == 0 || matches!(scanned, Ok(false)) {
        return Err(HistoryError::Import(
            "this ZIP archive holds too many files; export only YouTube history and try again"
                .into(),
        ));
    }
    scanned
        .map(|_| ())
        .map_err(|_| HistoryError::Import("could not read ZIP archive".into()))
}

/// Limits how much is read from a ZIP's index.
struct IndexLimit<R> {
    inner: R,
    left: u64,
}

impl<R: Read> Read for IndexLimit<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let n = self.inner.read(buf)?;
        self.left = self.left.saturating_sub(n as u64);
        if self.left == 0 {
            return Err(over_limit());
        }
        Ok(n)
    }
}

impl<R: Seek> Seek for IndexLimit<R> {
    fn seek(&mut self, to: SeekFrom) -> std::io::Result<u64> {
        self.inner.seek(to)
    }
}

fn over_limit() -> std::io::Error {
    std::io::Error::new(std::io::ErrorKind::InvalidData, "size limit exceeded")
}

/// How many more bytes may be read, across every reader that shares it.
struct ReadBudget {
    limit: u64,
    left: u64,
    exceeded: bool,
}

impl ReadBudget {
    fn new(limit: u64) -> Self {
        Self {
            limit,
            left: limit,
            exceeded: false,
        }
    }
}

/// Reader wrapper that fails with `ErrorKind::InvalidData` as soon as `budget`
/// runs out, preventing unbounded reads from ZIP bombs or oversized JSON files.
struct BoundedReader<'a, R> {
    inner: R,
    budget: &'a mut ReadBudget,
}

impl<R: Read> Read for BoundedReader<'_, R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.budget.left == 0 {
            let mut probe = [0u8; 1];
            if self.inner.read(&mut probe)? > 0 {
                self.budget.exceeded = true;
                return Err(over_limit());
            }
            return Ok(0);
        }
        let max = buf
            .len()
            .min(usize::try_from(self.budget.left).unwrap_or(usize::MAX));
        let n = self.inner.read(&mut buf[..max])?;
        self.budget.left -= n as u64;
        Ok(n)
    }
}

struct TakeoutAcc {
    total_entries: u32,
    skipped_non_music: u32,
    skipped_ads: u32,
    skipped_removed: u32,
    plays: Vec<TakeoutPlay>,
    max_plays: usize,
    /// Set when the file has more than `max_plays`.
    full: bool,
    /// Plays after this moment have not happened yet.
    latest: i64,
}

impl TakeoutAcc {
    fn new(max_plays: usize) -> Self {
        Self {
            total_entries: 0,
            skipped_non_music: 0,
            skipped_ads: 0,
            skipped_removed: 0,
            plays: Vec::new(),
            max_plays,
            full: false,
            latest: chrono::Utc::now().timestamp() + CLOCK_SLACK,
        }
    }

    fn push(&mut self, entry: RawEntry) {
        self.total_entries = self.total_entries.saturating_add(1);
        if entry.header.as_deref() != Some("YouTube Music") {
            self.skipped_non_music = self.skipped_non_music.saturating_add(1);
            return;
        }
        if entry.details.is_some_and(|details| details.0) {
            self.skipped_ads = self.skipped_ads.saturating_add(1);
            return;
        }
        let Some(video_id) = entry.title_url.as_deref().and_then(extract_video_id) else {
            self.skipped_removed = self.skipped_removed.saturating_add(1);
            return;
        };
        let Some(title) = entry.title.as_deref().and_then(clean_title) else {
            self.skipped_removed = self.skipped_removed.saturating_add(1);
            return;
        };
        let Some(time_str) = entry.time.as_deref() else {
            self.skipped_removed = self.skipped_removed.saturating_add(1);
            return;
        };
        let Ok(dt) = DateTime::parse_from_rfc3339(time_str) else {
            self.skipped_removed = self.skipped_removed.saturating_add(1);
            return;
        };
        let utc = dt.to_utc();
        let started_at = utc.timestamp();
        if !(EARLIEST_PLAY..=self.latest).contains(&started_at) {
            self.skipped_removed = self.skipped_removed.saturating_add(1);
            return;
        }
        if self.plays.len() >= self.max_plays {
            self.full = true;
            return;
        }
        let utc_offset_minutes = Local
            .from_utc_datetime(&utc.naive_utc())
            .offset()
            .fix()
            .local_minus_utc()
            / 60;

        let mut is_topic = false;
        let artist = entry
            .subtitles
            .and_then(|subtitles| subtitles.0)
            .and_then(|sub| {
                let raw_name = sub.name.as_deref()?.trim();
                if raw_name.is_empty() {
                    return None;
                }
                let (name, topic) = strip_topic_suffix(raw_name);
                is_topic = topic;
                let channel_id = sub.url.as_deref().and_then(extract_channel_id);
                Some(HeardArtist {
                    name: clip(name).to_string(),
                    channel_id,
                })
            });

        self.plays.push(TakeoutPlay {
            track_id: format!("yt:{video_id}"),
            title,
            artist,
            is_topic,
            started_at,
            started_at_ms: utc.timestamp_millis(),
            utc_offset_minutes,
        });
    }
}

/// Reads the array of entries into the accumulator one at a time.
struct EntriesInto<'a>(&'a mut TakeoutAcc);

impl<'de> DeserializeSeed<'de> for EntriesInto<'_> {
    type Value = ();

    fn deserialize<D: Deserializer<'de>>(
        self,
        deserializer: D,
    ) -> std::result::Result<(), D::Error> {
        deserializer.deserialize_seq(self)
    }
}

impl<'de> Visitor<'de> for EntriesInto<'_> {
    type Value = ();

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a JSON array of Google Takeout watch history entries")
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> std::result::Result<(), A::Error> {
        while let Some(entry) = seq.next_element::<RawEntry>()? {
            self.0.push(entry);
            if self.0.full {
                return Err(serde::de::Error::custom("too many plays"));
            }
        }
        Ok(())
    }
}

fn parse_json_reader<R: Read>(
    reader: R,
    file_name: String,
    budget: &mut ReadBudget,
) -> Result<ParsedTakeout> {
    parse_entries(
        reader,
        file_name,
        budget,
        TakeoutAcc::new(MAX_TAKEOUT_PLAYS),
    )
}

fn parse_entries<R: Read>(
    reader: R,
    file_name: String,
    budget: &mut ReadBudget,
    mut acc: TakeoutAcc,
) -> Result<ParsedTakeout> {
    let (parsed, end_ok) = {
        let mut de = serde_json::Deserializer::from_reader(BoundedReader {
            inner: reader,
            budget,
        });
        let parsed = EntriesInto(&mut acc).deserialize(&mut de);
        let end_ok = parsed.is_ok() && de.end().is_ok();
        (parsed, end_ok)
    };
    if budget.exceeded {
        return Err(HistoryError::ImportTooLarge(budget.limit / (1024 * 1024)));
    }
    if acc.full {
        return Err(HistoryError::TooManyPlays(acc.max_plays));
    }
    if let Err(err) = parsed {
        // Do not echo raw file contents in error strings.
        return Err(HistoryError::Import(format!(
            "not a valid Google Takeout watch-history.json file (line {}, column {})",
            err.line(),
            err.column()
        )));
    }
    if !end_ok {
        return Err(HistoryError::Import(
            "not a valid Google Takeout watch-history.json file (trailing data)".into(),
        ));
    }

    // Oldest first so consecutive gaps can estimate skips. Takeout lists the
    // newest first, so two plays at the very same moment are turned round too.
    acc.plays.reverse();
    acc.plays.sort_by_key(|p| p.started_at_ms);

    Ok(ParsedTakeout {
        file_name,
        total_entries: acc.total_entries,
        skipped_non_music: acc.skipped_non_music,
        skipped_ads: acc.skipped_ads,
        skipped_removed: acc.skipped_removed,
        plays: acc.plays,
    })
}

#[cfg(test)]
pub fn parse_json_bytes(bytes: &[u8], file_name: String) -> Result<ParsedTakeout> {
    parse_json_reader(bytes, file_name, &mut ReadBudget::new(MAX_TAKEOUT_BYTES))
}

fn names_ads(detail: &str) -> bool {
    let lower = detail.to_lowercase();
    lower.contains("google ads") || lower.contains("from ads")
}

fn clean_title(raw: &str) -> Option<String> {
    let mut rest = raw.trim();
    for prefix in WATCHED_PREFIXES {
        if let Some(after) = rest.strip_prefix(prefix) {
            rest = after;
            break;
        }
    }
    for suffix in WATCHED_SUFFIXES {
        if let Some(before) = rest.strip_suffix(suffix) {
            rest = before;
            break;
        }
    }
    let rest = clip(rest.trim());
    let lower = rest.to_lowercase();
    if rest.is_empty()
        || rest.starts_with("http://")
        || rest.starts_with("https://")
        || REMOVED_TITLES.iter().any(|r| lower == *r)
    {
        return None;
    }
    Some(rest.to_string())
}

fn strip_topic_suffix(name: &str) -> (&str, bool) {
    for suffix in TOPIC_SUFFIXES {
        if let Some(stripped) = name.strip_suffix(suffix) {
            let trimmed = stripped.trim();
            if !trimmed.is_empty() {
                return (trimmed, true);
            }
        }
    }
    (name, false)
}

fn extract_video_id(url: &str) -> Option<String> {
    if let Some((_, tail)) = url.split_once("v=") {
        let id = tail.split(['&', '#', '/']).next()?;
        if is_valid_id(id) {
            return Some(id.to_string());
        }
    }
    if let Some((_, tail)) = url.split_once("youtu.be/") {
        let id = tail.split(['?', '&', '#', '/']).next()?;
        if is_valid_id(id) {
            return Some(id.to_string());
        }
    }
    None
}

fn extract_channel_id(url: &str) -> Option<String> {
    let (_, tail) = url.split_once("/channel/")?;
    let id = tail.split(['?', '&', '#', '/']).next()?;
    let valid = id.len() == 24 && id.starts_with("UC") && has_id_chars(id);
    valid.then(|| id.to_string())
}

fn is_valid_id(id: &str) -> bool {
    id.len() == 11 && has_id_chars(id)
}

fn has_id_chars(id: &str) -> bool {
    id.bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn filters_youtube_music_plays_and_strips_prefixes_and_suffixes() {
        let sample = br#"[
            {
                "header": "YouTube Music",
                "title": "Watched Crescendolls",
                "titleUrl": "https://www.youtube.com/watch?v=6S3JP3OTimA",
                "subtitles": [{"name": "Daft Punk - Topic", "url": "https://www.youtube.com/channel/UC_kRDKYrUlrbtrSiyu5Tflg"}],
                "time": "2026-11-15T14:22:10.123Z"
            },
            {
                "header": "YouTube Music",
                "title": "Vous avez regard\u00e9 Daft Punk - Crescendolls (Official Video)",
                "titleUrl": "https://music.youtube.com/watch?v=6S3JP3OTimB",
                "subtitles": [{"name": "Daft Punk", "url": "https://www.youtube.com/channel/UC_kRDKYrUlrbtrSiyu5Tflg"}],
                "time": "2026-11-15T14:15:00Z"
            },
            {
                "header": "YouTube Music",
                "title": "Gunj\u014d \u3092\u8996\u8074\u3057\u307e\u3057\u305f",
                "titleUrl": "https://music.youtube.com/watch?v=6S3JP3OTimC",
                "subtitles": [{"name": "YOASOBI - \u30c8\u30d4\u30c3\u30af", "url": "https://www.youtube.com/channel/UCvpredjG93ifbCP1Y77JyFA"}],
                "time": "2026-11-15T14:12:00Z"
            },
            {
                "header": "YouTube",
                "title": "Watched Random Vlog",
                "titleUrl": "https://www.youtube.com/watch?v=abcdefghijk",
                "time": "2026-11-15T14:10:00Z"
            },
            {
                "header": "YouTube Music",
                "title": "Watched Promo Ad",
                "titleUrl": "https://www.youtube.com/watch?v=12345678901",
                "details": [{"name": "From Google Ads"}],
                "time": "2026-11-15T14:05:00Z"
            },
            {
                "header": "YouTube Music",
                "title": "Vous avez regard\u00e9 une vid\u00e9o qui a \u00e9t\u00e9 supprim\u00e9e",
                "titleUrl": "https://www.youtube.com/watch?v=88888888888",
                "time": "2026-11-15T14:02:00Z"
            },
            {
                "header": "YouTube Music",
                "title": "Watched https://www.youtube.com/watch?v=99999999999",
                "titleUrl": "https://www.youtube.com/watch?v=99999999999",
                "time": "2026-11-15T14:00:00Z"
            }
        ]"#;

        let parsed = parse_json_bytes(sample, "watch-history.json".into()).unwrap();
        assert_eq!(parsed.total_entries, 7);
        assert_eq!(parsed.skipped_non_music, 1);
        assert_eq!(parsed.skipped_ads, 1);
        assert_eq!(parsed.skipped_removed, 2);
        assert_eq!(parsed.plays.len(), 3);
        // Sorted oldest first.
        assert_eq!(parsed.plays[0].track_id, "yt:6S3JP3OTimC");
        assert_eq!(parsed.plays[0].title, "Gunjō");
        assert!(parsed.plays[0].is_topic);
        assert_eq!(parsed.plays[1].track_id, "yt:6S3JP3OTimB");
        assert!(!parsed.plays[1].is_topic);
        assert_eq!(parsed.plays[2].track_id, "yt:6S3JP3OTimA");
        assert!(parsed.plays[2].is_topic);
    }

    #[test]
    fn enforces_byte_limit_and_sanitizes_errors() {
        let oversized =
            b"[{\"header\":\"YouTube Music\",\"title\":\"Watched secret_token_12345\"}]";
        let err = parse_json_reader(&oversized[..], "big.json".into(), &mut ReadBudget::new(16))
            .unwrap_err();
        assert!(err.to_string().contains("size limit"));

        let bad = b"{\"secret_field\": \"do_not_echo_this_secret\"}";
        let err = parse_json_bytes(bad, "bad.json".into()).unwrap_err();
        let msg = err.to_string();
        assert!(!msg.contains("do_not_echo_this_secret"));
        assert!(msg.contains("not a valid Google Takeout"));
    }

    #[test]
    fn plays_within_one_second_keep_their_order() {
        // Takeout lists the newest first.
        let sample = br#"[
            {"header": "YouTube Music", "title": "Watched Third", "titleUrl": "https://www.youtube.com/watch?v=third000001", "time": "2026-11-15T14:00:00.900Z"},
            {"header": "YouTube Music", "title": "Watched Second", "titleUrl": "https://www.youtube.com/watch?v=second00001", "time": "2026-11-15T14:00:00.100Z"},
            {"header": "YouTube Music", "title": "Watched First", "titleUrl": "https://www.youtube.com/watch?v=first000001", "time": "2026-11-15T14:00:00.100Z"}
        ]"#;
        let parsed = parse_json_bytes(sample, "watch-history.json".into()).unwrap();
        let titles: Vec<&str> = parsed.plays.iter().map(|p| p.title.as_str()).collect();
        assert_eq!(titles, ["First", "Second", "Third"]);
        assert_eq!(parsed.plays[0].started_at, parsed.plays[2].started_at);
    }

    /// Writes a Takeout ZIP of `entries` and parses it.
    fn parse_zip(name: &str, entries: &[(&str, &[u8])], max_bytes: u64) -> Result<ParsedTakeout> {
        let dir = std::env::temp_dir().join(format!("ymusic-zip-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("takeout.zip");
        let mut zip = zip::ZipWriter::new(File::create(&path).unwrap());
        for (entry, bytes) in entries {
            zip.start_file(*entry, zip::write::SimpleFileOptions::default())
                .unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap();
        let parsed = parse_watch_history_from_zip(&path, "takeout.zip".into(), max_bytes);
        let _ = std::fs::remove_dir_all(&dir);
        parsed
    }

    const ONE_VIDEO: &[u8] =
        br#"[{"header": "YouTube", "title": "Watched A Vlog", "time": "2026-11-15T14:00:00Z"}]"#;
    const ONE_SONG: &[u8] = br#"[{"header": "YouTube Music", "title": "Watched Tune",
        "titleUrl": "https://www.youtube.com/watch?v=tune0000001", "time": "2026-11-15T14:00:00Z"}]"#;

    #[test]
    fn zip_fallback_ignores_search_history() {
        for name in [
            "Takeout/YouTube and YouTube Music/history/search-history.json",
            "Takeout/YouTube und YouTube Music/Verlauf/Suchverlauf.json",
            "Takeout/YouTube en YouTube Music/geschiedenis/zoekgeschiedenis.json",
            // The accents spelled as separate marks.
            "Takeout/YouTube y YouTube Music/historial/historial de bu\u{301}squeda.json",
        ] {
            let err = parse_zip("search", &[(name, ONE_VIDEO)], MAX_TAKEOUT_BYTES).unwrap_err();
            assert!(
                err.to_string().contains("choose JSON format"),
                "{name}: {err}"
            );
        }
    }

    #[test]
    fn zip_fallback_takes_the_file_with_the_most_music() {
        for (other, watched) in [
            (
                "Takeout/YouTube/Verlauf/Chatverlauf.json",
                "Takeout/YouTube/Verlauf/Wiedergabeverlauf.json",
            ),
            (
                "Takeout/YouTube/geschiedenis/chatgeschiedenis.json",
                "Takeout/YouTube/geschiedenis/kijkgeschiedenis.json",
            ),
            (
                "Takeout/YouTube/histo\u{301}rico/chat.json",
                "Takeout/YouTube/histórico/visualizações.json",
            ),
        ] {
            let entries = [(other, ONE_VIDEO), (watched, ONE_SONG)];
            let parsed = parse_zip("most", &entries, MAX_TAKEOUT_BYTES).unwrap();
            assert_eq!(parsed.plays.len(), 1, "{watched}");
        }
    }

    #[test]
    fn zip_reports_a_file_over_the_size_limit() {
        for name in [
            "Takeout/YouTube/history/watch-history.json",
            "Takeout/YouTube/Verlauf/Wiedergabeverlauf.json",
        ] {
            let err = parse_zip("limit", &[(name, ONE_SONG)], 16).unwrap_err();
            assert!(err.to_string().contains("size limit"), "{name}: {err}");
        }
    }

    fn entry(fields: &str) -> String {
        format!(
            r#"[{{"header": "YouTube Music", "title": "Watched Tune",
                "titleUrl": "https://www.youtube.com/watch?v=tune0000001", {fields}}}]"#
        )
    }

    #[test]
    fn only_the_first_subtitle_is_kept() {
        // Anything but a subtitle would fail to parse if it were read as one.
        let rest = r#", 7, "not a subtitle", {"name": 9}"#.repeat(50_000);
        let json = entry(&format!(
            r#""time": "2026-11-15T14:00:00Z",
               "subtitles": [{{"name": "Band - Topic"}}{rest}],
               "details": [{{"name": "Kept"}}, {{"name": "From Ads"}}{rest}]"#
        ));
        let raw: Vec<RawEntry> = serde_json::from_str(&json).unwrap();
        let first = raw[0].subtitles.as_ref().unwrap().0.as_ref().unwrap();
        assert_eq!(first.name.as_deref(), Some("Band - Topic"));
        assert!(raw[0].details.as_ref().unwrap().0);
        let parsed = parse_json_bytes(json.as_bytes(), "a.json".into()).unwrap();
        assert_eq!((parsed.skipped_ads, parsed.plays.len()), (1, 0));

        // None at all, or nothing in them.
        for fields in [
            r#""subtitles": null, "details": null"#,
            r#""subtitles": []"#,
        ] {
            let json = entry(&format!(r#""time": "2026-11-15T14:00:00Z", {fields}"#));
            let parsed = parse_json_bytes(json.as_bytes(), "a.json".into()).unwrap();
            assert!(parsed.plays[0].artist.is_none(), "{fields}");
        }
    }

    #[test]
    fn refuses_a_file_with_too_many_plays() {
        let play = String::from_utf8(ONE_SONG.to_vec()).unwrap();
        let play = play.trim_matches(['[', ']']);
        let json = format!("[{play}, {play}, {play}]");
        let parse = |max_plays| {
            parse_entries(
                json.as_bytes(),
                "a.json".into(),
                &mut ReadBudget::new(MAX_TAKEOUT_BYTES),
                TakeoutAcc::new(max_plays),
            )
        };
        assert_eq!(parse(3).unwrap().plays.len(), 3);
        let err = parse(2).unwrap_err();
        assert!(matches!(err, HistoryError::TooManyPlays(2)));
        assert!(err.to_string().contains("more than 2 plays"), "{err}");
    }

    #[test]
    fn plays_at_impossible_times_are_skipped() {
        let ahead = |hours| (chrono::Utc::now() + chrono::Duration::hours(hours)).to_rfc3339();
        for (time, kept) in [
            ("0001-01-01T00:00:00Z".to_string(), false),
            ("2004-12-31T23:59:59Z".to_string(), false),
            ("2005-01-01T00:00:00Z".to_string(), true),
            (ahead(23), true),
            (ahead(25), false),
            ("9999-01-01T00:00:00Z".to_string(), false),
        ] {
            let json = entry(&format!(r#""time": "{time}""#));
            let parsed = parse_json_bytes(json.as_bytes(), "a.json".into()).unwrap();
            assert_eq!(parsed.plays.len(), usize::from(kept), "{time}");
            assert_eq!(parsed.skipped_removed, u32::from(!kept), "{time}");
        }
    }

    #[test]
    fn only_real_channel_ids_are_kept() {
        let id = "UC_kRDKYrUlrbtrSiyu5Tflg";
        let from = |id: &str| extract_channel_id(&format!("https://www.youtube.com/channel/{id}"));
        assert_eq!(from(id).as_deref(), Some(id));
        assert_eq!(from(&format!("{id}?feature=x")).as_deref(), Some(id));
        for bad in [
            "",
            "UCband",
            "XX_kRDKYrUlrbtrSiyu5Tflg",
            "UC_kRDKYrUlrbtrSiyu5Tflgg",
            "UC_kRDKYrUlrbtr'iyu5Tflg",
            "UC_kRDKYrUlrbtr\u{e9}yu5Tflg",
        ] {
            assert_eq!(from(bad), None, "{bad}");
        }
    }

    #[test]
    fn long_titles_and_artists_are_cut_short() {
        let long = "\u{e9}".repeat(100_000);
        let json = format!(
            r#"[{{"header": "YouTube Music", "title": "Watched {long}",
                "titleUrl": "https://www.youtube.com/watch?v=tune0000001",
                "subtitles": [{{"name": "{long} - Topic"}}],
                "time": "2026-11-15T14:00:00Z"}}]"#
        );
        let parsed = parse_json_bytes(json.as_bytes(), "a.json".into()).unwrap();
        let play = &parsed.plays[0];
        assert_eq!(play.title.chars().count(), 512);
        assert_eq!(play.artist.as_ref().unwrap().name.chars().count(), 512);
        assert!(play.is_topic);
    }

    #[test]
    fn zip_fallbacks_share_one_read_budget() {
        let entries = [
            ("Takeout/YouTube/Verlauf/a.json", ONE_SONG),
            ("Takeout/YouTube/Verlauf/b.json", ONE_SONG),
        ];
        let once = ONE_SONG.len() as u64;
        assert!(parse_zip("budget", &entries[..1], once).is_ok());
        assert!(parse_zip("budget", &entries, once * 2).is_ok());
        let err = parse_zip("budget", &entries, once * 2 - 1).unwrap_err();
        assert!(matches!(err, HistoryError::ImportTooLarge(_)), "{err}");
    }

    #[test]
    fn zip_reads_a_limited_number_of_fallbacks() {
        let names: Vec<String> = (0..=MAX_ZIP_FALLBACKS)
            .map(|n| format!("Takeout/YouTube/Verlauf/{n}.json"))
            .collect();
        // The music is in the last one, past the limit.
        let mut entries: Vec<(&str, &[u8])> = names
            .iter()
            .map(|name| (name.as_str(), ONE_VIDEO))
            .collect();
        entries[MAX_ZIP_FALLBACKS].1 = ONE_SONG;
        let parsed = parse_zip("fallbacks", &entries, MAX_TAKEOUT_BYTES).unwrap();
        assert_eq!(parsed.plays.len(), 0);
        let parsed = parse_zip("fallbacks", &entries[1..], MAX_TAKEOUT_BYTES).unwrap();
        assert_eq!(parsed.plays.len(), 1);
    }

    #[test]
    fn refuses_a_zip_with_too_many_entries() {
        let dir = std::env::temp_dir().join(format!("ymusic-zip-count-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("many.zip");
        let mut zip = zip::ZipWriter::new(File::create(&path).unwrap());
        for n in 0..10 {
            zip.start_file(n.to_string(), zip::write::SimpleFileOptions::default())
                .unwrap();
        }
        zip.finish().unwrap();
        let open = |max_entries, max_bytes| {
            let mut seen = 0;
            let file = BufReader::new(File::open(&path).unwrap());
            scan_zip(file, max_entries, max_bytes, |_| {
                seen += 1;
                true
            })
            .map(|()| seen)
            .map_err(|err| err.to_string())
        };
        assert_eq!(open(10, MAX_ZIP_INDEX_BYTES), Ok(10));
        assert!(open(9, MAX_ZIP_INDEX_BYTES)
            .unwrap_err()
            .contains("too many files"));
        // An index that is larger than its entry count says.
        assert!(open(10, 100).unwrap_err().contains("too many files"));

        // `entries` claimed by a ZIP64 end record that starts far from the end of
        // the file, after `index` bytes of room for them.
        let zip64 = |entries: u64, index: usize| {
            const EXTRA: usize = 100_000;
            let mut zip = vec![0; index];
            zip.extend(b"PK\x06\x06");
            zip.extend((44 + EXTRA as u64).to_le_bytes());
            zip.extend([45, 0, 45, 0]);
            zip.extend([0; 8]);
            zip.extend(entries.to_le_bytes());
            zip.extend(entries.to_le_bytes());
            zip.extend((index as u64).to_le_bytes());
            zip.extend(0u64.to_le_bytes());
            zip.extend([0; EXTRA]);
            zip.extend(b"PK\x06\x07\0\0\0\0");
            zip.extend((index as u64).to_le_bytes());
            zip.extend(1u32.to_le_bytes());
            zip.extend(b"PK\x05\x06\0\0\0\0");
            zip.extend([0xff; 12]);
            zip.extend([0; 2]);
            zip
        };
        std::fs::write(&path, zip64(1_000, 46_000)).unwrap();
        assert!(open(999, MAX_ZIP_INDEX_BYTES)
            .unwrap_err()
            .contains("too many files"));
        // A count the file has no room for.
        std::fs::write(&path, zip64(1_000_000, 46)).unwrap();
        assert!(open(MAX_ZIP_ENTRIES, MAX_ZIP_INDEX_BYTES)
            .unwrap_err()
            .contains("could not read"));

        // One cut short has no end record at all.
        std::fs::write(&path, b"PK\x03\x04 and then nothing").unwrap();
        assert!(open(MAX_ZIP_ENTRIES, MAX_ZIP_INDEX_BYTES)
            .unwrap_err()
            .contains("could not read"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}

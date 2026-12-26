//! Optional on-device System One decision model (`laya-multilingual` ONNX) for
//! suggesting song matches from YouTube Music search results.
//!
//! Never bundled in the core app: the user opts in to downloading the pinned,
//! SHA-256 verified weights into the app cache directory, and every pick goes
//! through a review UI before anything links. They are verified again before
//! the first load of each run of the app. All inference runs locally on CPU
//! through ONNX Runtime and unloads when Match Songs closes or after idle time.

mod download;
mod idle;
mod model;
mod rules;

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio_util::sync::CancellationToken;

pub use download::MODEL_ID;
use download::{BASE_URL, TOTAL_MODEL_BYTES};
use idle::IdleSlot;
pub use idle::Ticket;
use model::LoadedModel;
use rules::deterministic_pick;

use crate::history::title::clip;

/// Maximum candidates scored by the local neural model per search.
/// Deterministic rules check every supplied candidate; unscored candidates past
/// this limit return `None` in `MatcherPick::scores`.
pub const MAX_MODEL_CANDIDATES: usize = 6;

/// Maximum candidates looked at in one pick, and artists of each. The rest are
/// left unscored.
const MAX_CANDIDATES: usize = 50;
const MAX_ARTISTS: usize = 16;

/// Unload the ~1.4 GB ONNX session automatically after this much idle time.
const IDLE_UNLOAD: Duration = Duration::from_secs(5 * 60);

#[derive(Debug, thiserror::Error)]
pub enum MatcherError {
    #[error("local matcher model is not downloaded")]
    NotInstalled,
    #[error("model download already in progress")]
    AlreadyDownloading,
    #[error("model download cancelled")]
    Cancelled,
    #[error("the model in YMUSIC_MATCHER_MODEL_DIR is not the app's to download or remove")]
    CustomDir,
    #[error("there is no private cache folder to keep the matcher model in")]
    NoCacheDir,
    #[error("the model download is too slow, please try again later")]
    TooSlow,
    #[error("model verification failed: {0}")]
    Verification(String),
    #[error("failed to load tokenizer: {0}")]
    Tokenizer(String),
    #[error("ONNX runtime error: {0}")]
    Ort(String),
    #[error("network error: {0}")]
    Http(#[source] reqwest::Error),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("invalid model config: {0}")]
    Config(#[from] serde_json::Error),
}

impl From<reqwest::Error> for MatcherError {
    /// Drops the URL: these errors are shown, and a redirect to the CDN is signed.
    fn from(err: reqwest::Error) -> Self {
        Self::Http(err.without_url())
    }
}

pub type Result<T> = std::result::Result<T, MatcherError>;

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum CandidateKind {
    #[default]
    Songs,
    Videos,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum LibraryStatus {
    Liked,
    Library,
    #[default]
    None,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum MatchReason {
    Youtube,
    Rule,
    Typo,
    Model,
    None,
}

#[derive(Debug, Clone, Serialize, PartialEq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct MatcherStatus {
    pub installed: bool,
    pub downloading: bool,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub model_id: String,
    pub size_bytes: u64,
    pub custom_dir: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct MatcherQuery {
    pub title: String,
    pub artist: String,
    pub duration_ms: Option<u32>,
    #[serde(default)]
    pub candidate_kind: CandidateKind,
    /// Official counterpart track id from YouTube Music's `/next`, when known.
    #[serde(default)]
    pub counterpart: Option<String>,
}

#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct MatcherCandidate {
    pub id: String,
    pub title: String,
    pub artists: Vec<String>,
    pub duration_ms: Option<u32>,
    pub album: Option<String>,
    /// Tie-breaker only (never shown to Laya).
    #[serde(default)]
    pub library_status: LibraryStatus,
}

#[derive(Debug, Clone, Serialize, PartialEq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct MatcherPick {
    /// Selected candidate track id, or `None` when no candidate matched.
    pub choice_id: Option<String>,
    /// 0-based index into `candidates`, or `None` when no candidate matched.
    pub choice_index: Option<u32>,
    pub reason: MatchReason,
    /// Confidence of the winning option (`1.0` for exact rules, `0.85` for typos).
    pub confidence: f64,
    /// Probability assigned to "none of the candidates match".
    pub none_score: f64,
    /// Score per candidate, in the order supplied. `None` for candidates that
    /// were not scored (past `MAX_MODEL_CANDIDATES`).
    pub scores: Vec<Option<f64>>,
    pub elapsed_ms: u32,
}

/// Manages the optional on-device matcher model: verified download,
/// cancellation, safe removal, lazy load, idle unload, and inference.
#[derive(Clone)]
pub struct Matcher {
    /// None when there is nowhere private to keep the model.
    dir: Option<PathBuf>,
    pub(super) custom_dir: bool,
    pub(super) base_url: String,
    session: IdleSlot<LoadedModel>,
    /// Held while the model's files change, so a removal waits for the download
    /// it cancelled to stop writing.
    pub(super) files: Arc<tokio::sync::Mutex<()>>,
    /// Cancels the download underway. None when there is none.
    pub(super) downloading: Arc<Mutex<Option<CancellationToken>>>,
    /// Whether the files on disk were checked against their digests since the
    /// app started. Only their sizes are looked at otherwise.
    pub(super) verified: Arc<AtomicBool>,
    pub(super) downloaded_bytes: Arc<AtomicU64>,
    pub(super) total_bytes: Arc<AtomicU64>,
    pub(super) last_error: Arc<Mutex<Option<String>>>,
}

impl Matcher {
    /// `default_dir` has to be somewhere other users of the computer cannot
    /// write. Without one the model can be neither downloaded nor loaded.
    pub fn new(default_dir: Option<PathBuf>) -> Self {
        match std::env::var_os("YMUSIC_MATCHER_MODEL_DIR") {
            Some(override_dir) => Self::with_dir(Some(PathBuf::from(override_dir)), true),
            None => Self::with_dir(default_dir, false),
        }
    }

    fn with_dir(dir: Option<PathBuf>, custom_dir: bool) -> Self {
        let error = dir.is_none().then(|| MatcherError::NoCacheDir.to_string());
        Self {
            dir,
            custom_dir,
            base_url: BASE_URL.to_string(),
            session: IdleSlot::new(IDLE_UNLOAD),
            files: Arc::new(tokio::sync::Mutex::new(())),
            downloading: Arc::new(Mutex::new(None)),
            verified: Arc::new(AtomicBool::new(false)),
            downloaded_bytes: Arc::new(AtomicU64::new(0)),
            total_bytes: Arc::new(AtomicU64::new(TOTAL_MODEL_BYTES)),
            last_error: Arc::new(Mutex::new(error)),
        }
    }

    fn dir(&self) -> Result<&Path> {
        self.dir.as_deref().ok_or(MatcherError::NoCacheDir)
    }

    pub(super) fn set_error(&self, error: Option<String>) {
        *self.last_error.lock().unwrap_or_else(|e| e.into_inner()) = error;
    }

    pub fn status(&self) -> MatcherStatus {
        let installed = self.is_installed();
        let downloading = self.current_download().is_some();
        let size_bytes = if installed {
            self.disk_size()
        } else {
            TOTAL_MODEL_BYTES
        };
        MatcherStatus {
            installed,
            downloading,
            downloaded_bytes: self.downloaded_bytes.load(Ordering::Relaxed),
            total_bytes: self.total_bytes.load(Ordering::Relaxed),
            model_id: MODEL_ID.to_string(),
            size_bytes,
            custom_dir: self.custom_dir,
            error: self
                .last_error
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone(),
        }
    }

    /// Drops the loaded ONNX session from memory immediately (e.g. when the
    /// Match Songs dialog closes). Picks already queued behind it are refused,
    /// so a late one cannot load the session again with nobody left to unload it.
    pub fn unload(&self) {
        self.session.unload_and(|| ());
    }

    /// Marks when a pick was asked for. Take it before queueing `pick`.
    pub fn ticket(&self) -> Ticket {
        self.session.ticket()
    }

    /// Suggests the best match among `candidates`:
    /// 1. YouTube Music's own signed-in `/next` counterpart id, when present.
    /// 2. Deterministic title, artist, and duration rules (`history::title`).
    /// 3. The optional local Laya ONNX model when installed and rules did not
    ///    match, unless `unload` ran since `ticket` was taken.
    pub fn pick(
        &self,
        ticket: Ticket,
        query: &MatcherQuery,
        candidates: &[MatcherCandidate],
    ) -> Result<MatcherPick> {
        let (bounded_query, bounded) = bounded(query, candidates);
        let mut pick = self.pick_bounded(ticket, &bounded_query, &bounded)?;
        pick.scores.resize(candidates.len(), None);
        Ok(pick)
    }

    fn pick_bounded(
        &self,
        ticket: Ticket,
        query: &MatcherQuery,
        candidates: &[MatcherCandidate],
    ) -> Result<MatcherPick> {
        if let Some(found) = deterministic_pick(query, candidates) {
            return Ok(found);
        }
        // Checked with the session locked, so a removal cannot get in between.
        let load = || {
            if !self.is_installed() {
                return Ok(None);
            }
            self.verify_once()?;
            LoadedModel::load(self.dir()?).map(Some)
        };
        let picked = self
            .session
            .with(ticket, load, |model| model.pick(query, candidates))?;
        Ok(picked.unwrap_or_else(|| MatcherPick {
            choice_id: None,
            choice_index: None,
            reason: MatchReason::None,
            confidence: 0.0,
            none_score: 0.0,
            scores: vec![None; candidates.len()],
            elapsed_ms: 0,
        }))
    }
}

/// Copies what a pick reads, cut down to a size it can be quick about.
fn bounded(
    query: &MatcherQuery,
    candidates: &[MatcherCandidate],
) -> (MatcherQuery, Vec<MatcherCandidate>) {
    let query = MatcherQuery {
        title: clip(&query.title).to_string(),
        artist: clip(&query.artist).to_string(),
        ..query.clone()
    };
    let candidates = candidates
        .iter()
        .take(MAX_CANDIDATES)
        .map(|cand| MatcherCandidate {
            id: cand.id.clone(),
            title: clip(&cand.title).to_string(),
            artists: cand
                .artists
                .iter()
                .take(MAX_ARTISTS)
                .map(|artist| clip(artist).to_string())
                .collect(),
            duration_ms: cand.duration_ms,
            album: cand.album.as_deref().map(|album| clip(album).to_string()),
            library_status: cand.library_status,
        })
        .collect();
    (query, candidates)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cand(
        id: &str,
        title: &str,
        artist: &str,
        duration_ms: Option<u32>,
        album: Option<&str>,
    ) -> MatcherCandidate {
        MatcherCandidate {
            id: id.into(),
            title: title.into(),
            artists: vec![artist.into()],
            duration_ms,
            album: album.map(str::to_string),
            library_status: LibraryStatus::None,
        }
    }

    fn query(title: &str, artist: &str) -> MatcherQuery {
        MatcherQuery {
            title: title.into(),
            artist: artist.into(),
            duration_ms: None,
            candidate_kind: CandidateKind::Songs,
            counterpart: None,
        }
    }

    #[test]
    fn looks_at_a_limited_number_of_candidates() {
        let matcher = Matcher::with_dir(None, false);
        let mut candidates = vec![cand("yt:other", "Other", "Band", None, None); 60];
        candidates[MAX_CANDIDATES] = cand("yt:late", "Tune", "Band", None, None);
        let pick = |candidates: &[MatcherCandidate]| {
            matcher
                .pick(matcher.ticket(), &query("Tune", "Band"), candidates)
                .unwrap()
        };
        let late = pick(&candidates);
        assert_eq!(late.choice_id, None);
        assert_eq!(late.scores.len(), 60);

        candidates[MAX_CANDIDATES - 1] = cand("yt:in", "Tune", "Band", None, None);
        let found = pick(&candidates);
        assert_eq!(found.choice_id.as_deref(), Some("yt:in"));
        assert_eq!(found.scores.len(), 60);
        assert_eq!(found.scores[MAX_CANDIDATES], None);
    }

    #[test]
    fn oversized_input_is_cut_down_and_picked_from_quickly() {
        let long = format!("x{}", " - hd".repeat(1_000));
        let mut cand = cand("yt:a", &long, &long, None, Some(&long));
        cand.artists = vec![long.clone(); MAX_ARTISTS * 2];
        let candidates = vec![cand; 60];

        let (small, few) = bounded(&query(&long, &long), &candidates);
        assert_eq!(few.len(), MAX_CANDIDATES);
        assert_eq!(few[0].artists.len(), MAX_ARTISTS);
        let strings = [
            &small.title,
            &small.artist,
            &few[0].title,
            &few[0].artists[0],
        ];
        assert!(strings.iter().all(|text| text.chars().count() <= 512));
        assert!(few[0].album.as_ref().unwrap().chars().count() <= 512);

        let matcher = Matcher::with_dir(None, false);
        let started = std::time::Instant::now();
        matcher
            .pick(matcher.ticket(), &query(&long, "Fan"), &candidates)
            .unwrap();
        assert!(started.elapsed() < Duration::from_secs(20));
    }

    #[test]
    fn without_a_private_folder_nothing_is_downloaded_or_loaded() {
        let matcher = Matcher::with_dir(None, false);
        let status = matcher.status();
        assert!(!status.installed && !status.downloading);
        assert!(status.error.unwrap().contains("no private cache folder"));
        for result in [
            tauri::async_runtime::block_on(matcher.download()),
            tauri::async_runtime::block_on(matcher.remove()),
        ] {
            assert!(matches!(result, Err(MatcherError::NoCacheDir)));
        }
        // The rules need no model.
        let candidates = [cand("yt:a", "Tune", "Band", None, None)];
        let pick = matcher
            .pick(matcher.ticket(), &query("Tune", "Band"), &candidates)
            .unwrap();
        assert_eq!(pick.reason, MatchReason::Rule);
    }

    #[cfg(unix)]
    #[test]
    #[ignore = "requires local laya-multilingual ONNX weights in YMUSIC_MATCHER_MODEL_DIR"]
    fn a_downloaded_model_is_verified_and_loads_again_after_an_unload() {
        let source = PathBuf::from(
            std::env::var("YMUSIC_MATCHER_MODEL_DIR")
                .expect("set YMUSIC_MATCHER_MODEL_DIR to test inference"),
        );
        let dir = std::env::temp_dir().join(format!("ymusic-matcher-real-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        download::link_as_downloaded(&source, &dir);

        let matcher = Matcher::with_dir(Some(dir.clone()), false);
        let query = query(
            "Splitting The Atom (Edouard Salier Version)",
            "Massive Attack",
        );
        let candidates = [cand("yt:a", "Angel", "Massive Attack", None, None)];
        for _ in 0..2 {
            let pick = matcher.pick(matcher.ticket(), &query, &candidates).unwrap();
            assert!(pick.scores[0].is_some());
            assert!(matcher.session.is_loaded());
            assert!(matcher.verified.load(Ordering::SeqCst));
            matcher.unload();
            assert!(!matcher.session.is_loaded());
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    #[ignore = "requires local laya-multilingual ONNX weights in YMUSIC_MATCHER_MODEL_DIR"]
    fn picks_matching_recording_and_rejects_different_artist_cover_with_local_model() {
        let dir = PathBuf::from(
            std::env::var("YMUSIC_MATCHER_MODEL_DIR")
                .expect("set YMUSIC_MATCHER_MODEL_DIR to test inference"),
        );
        let matcher = Matcher::with_dir(Some(dir), true);
        assert!(matcher.is_installed());

        // 1. Positive case: same recording by Massive Attack with extra subtitle.
        let query = MatcherQuery {
            title: "Splitting The Atom (Edouard Salier Version)".into(),
            artist: "Massive Attack".into(),
            duration_ms: Some(321_000),
            candidate_kind: CandidateKind::Songs,
            counterpart: None,
        };
        let candidates = vec![
            cand(
                "yt:match",
                "Splitting The Atom (feat. Horace Andy)",
                "Massive Attack",
                Some(317_000),
                Some("Heligoland"),
            ),
            cand(
                "yt:cover",
                "Splitting The Atom",
                "Some Acoustic Cover Band",
                Some(317_000),
                Some("Covers Vol. 1"),
            ),
            cand(
                "yt:other",
                "Angel",
                "Massive Attack",
                Some(379_000),
                Some("Mezzanine"),
            ),
            cand(
                "yt:too_long",
                "Splitting The Atom (Extended 10m Mix)",
                "Massive Attack",
                Some(600_000),
                Some("Heligoland"),
            ),
        ];
        let pick = matcher
            .pick(matcher.ticket(), &query, &candidates)
            .expect("pick");
        println!("Massive Attack pick: {pick:?}");
        assert_eq!(pick.scores.len(), 4);
        // Different-artist cover and overly long mix are both rejected before Laya.
        assert_eq!(pick.scores[1], Some(0.0));
        assert_eq!(pick.scores[3], Some(0.0));
        assert!(
            pick.scores[0].unwrap() > pick.scores[2].unwrap(),
            "matching title should outscore unrelated song: {:?}",
            pick.scores
        );

        // 2. Multilingual cross-script match (Laya bridges Japanese <-> Latin).
        let jp_query = MatcherQuery {
            title: "YOASOBI「群青」Official Music Video".into(),
            artist: "Ayase / YOASOBI".into(),
            duration_ms: Some(248_000),
            candidate_kind: CandidateKind::Songs,
            counterpart: None,
        };
        let jp_cands = vec![
            cand(
                "yt:gunjo",
                "Gunjō",
                "YOASOBI",
                Some(248_000),
                Some("THE BOOK 2"),
            ),
            cand(
                "yt:live",
                "Gunjō (Live at Budokan)",
                "YOASOBI",
                Some(252_000),
                None,
            ),
        ];
        let jp_pick = matcher
            .pick(matcher.ticket(), &jp_query, &jp_cands)
            .expect("jp pick");
        println!("YOASOBI pick: {jp_pick:?}");
        assert!(
            jp_pick.scores[0].unwrap() > jp_pick.scores[1].unwrap(),
            "studio should outscore live: {:?}",
            jp_pick.scores
        );

        // Unload drops session cleanly.
        matcher.unload();
        assert!(!matcher.session.is_loaded());

        // It loads again, and says the same.
        let again = matcher
            .pick(matcher.ticket(), &query, &candidates)
            .expect("pick after an unload");
        assert!(matcher.session.is_loaded());
        assert_eq!(again.scores, pick.scores);
        matcher.unload();
    }
}

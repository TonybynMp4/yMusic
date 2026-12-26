//! Verified download, cancellation, and safe removal of the optional local
//! Laya ONNX model weights.

use std::future::Future;
use std::path::Path;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use reqwest::{redirect, Url};
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;
use tokio_util::sync::CancellationToken;

use super::{Matcher, MatcherError, Result};

pub const MODEL_ID: &str = "mizchi/laya-multilingual-onnx";
/// Pinned Hugging Face commit SHA so upstream changes cannot alter weights silently.
pub const MODEL_REVISION: &str = "d9d003d543e63d6d3375c21d44624136bd1e0bad";
pub(super) const BASE_URL: &str =
    "https://huggingface.co/mizchi/laya-multilingual-onnx/resolve/d9d003d543e63d6d3375c21d44624136bd1e0bad";
const INSTALL_MARKER: &str = ".installed";

/// Hugging Face and the CDNs it redirects downloads to, with their subdomains.
const TRUSTED_HOSTS: &[&str] = &["huggingface.co", "hf.co"];
const MAX_REDIRECTS: usize = 5;

/// A download slower than this is given up on: a server sending a byte now and
/// then never trips the read timeout.
const MIN_PROGRESS_BYTES: u64 = 1024 * 1024;
const PROGRESS_WINDOW: Duration = Duration::from_secs(60);

/// How long a removal waits for the download it cancelled before it looks for
/// another that started in the meantime.
const CANCEL_AGAIN: Duration = Duration::from_millis(100);

pub struct ManifestEntry {
    pub path: &'static str,
    pub size: u64,
    pub sha256: &'static str,
}

pub const MANIFEST: &[ManifestEntry] = &[
    ManifestEntry {
        path: "rl_agent_config.json",
        size: 473,
        sha256: "9a669a70961064c3c6cc76d2afb8bc5fb10dcd8349bb66e5f7b9b1afb74440d5",
    },
    ManifestEntry {
        path: "tokenizer/tokenizer_config.json",
        size: 524,
        sha256: "6c6b2d8e3c84ce0e671c129cd6b374b235d6f9863042a5836358d00a89bbb5a1",
    },
    ManifestEntry {
        path: "tokenizer/tokenizer.json",
        size: 34_363_188,
        sha256: "609d8f4c067cd3950f88594c5a802616cea245823836ef5848ee4fc40aab5b6f",
    },
    ManifestEntry {
        path: "model.onnx",
        size: 646_870_871,
        sha256: "0b095e005a4c295cae74d47b7eb6931c369d48f5b720b45278d774165798310c",
    },
];

pub const TOTAL_MODEL_BYTES: u64 = 473 + 524 + 34_363_188 + 646_870_871;

fn hex_digest(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

fn part_path(dest: &Path) -> std::path::PathBuf {
    let mut os = dest.as_os_str().to_os_string();
    os.push(".part");
    std::path::PathBuf::from(os)
}

/// Whether `path` already holds `entry`. Reads the whole file, so it belongs off
/// the async threads, and gives up as soon as `cancelled` is set.
fn verify_file_hash(
    path: &Path,
    entry: &ManifestEntry,
    cancelled: &CancellationToken,
) -> Result<bool> {
    let meta = match std::fs::metadata(path) {
        Ok(m) if m.is_file() => m,
        _ => return Ok(false),
    };
    if meta.len() != entry.size {
        return Ok(false);
    }
    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        use std::io::Read;
        if cancelled.is_cancelled() {
            return Err(MatcherError::Cancelled);
        }
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex_digest(&hasher.finalize()) == entry.sha256)
}

/// Deletes a file that may not be there. Any other failure is worth telling:
/// the model takes up most of a gigabyte.
fn delete_file(path: &Path) -> std::io::Result<()> {
    match std::fs::remove_file(path) {
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        done => done,
    }
}

fn is_trusted(url: &Url) -> bool {
    let on = |host: &str, trusted: &str| {
        host.strip_suffix(trusted)
            .is_some_and(|sub| sub.is_empty() || sub.ends_with('.'))
    };
    url.scheme() == "https"
        && url
            .host_str()
            .is_some_and(|host| TRUSTED_HOSTS.iter().any(|trusted| on(host, trusted)))
}

/// Connect and per-read timeouts catch stalls without imposing a total timeout
/// that would abort slow residential links.
fn http_client(https_only: bool) -> reqwest::Result<reqwest::Client> {
    reqwest::Client::builder()
        .user_agent(concat!("yMusic/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(30))
        .https_only(https_only)
        .redirect(redirect::Policy::custom(|attempt| {
            if attempt.previous().len() > MAX_REDIRECTS {
                attempt.error("too many redirects")
            } else if is_trusted(attempt.url()) {
                attempt.follow()
            } else {
                attempt.error("redirected away from Hugging Face")
            }
        }))
        .build()
}

/// Watches that a file keeps arriving at `MIN_PROGRESS_BYTES` a `PROGRESS_WINDOW`.
struct Progress {
    since: Instant,
    bytes: u64,
}

impl Progress {
    fn new(now: Instant) -> Self {
        Self {
            since: now,
            bytes: 0,
        }
    }

    fn add(&mut self, bytes: usize, now: Instant) -> Result<()> {
        self.bytes = self.bytes.saturating_add(bytes as u64);
        if now.duration_since(self.since) >= PROGRESS_WINDOW {
            if self.bytes < MIN_PROGRESS_BYTES {
                return Err(MatcherError::TooSlow);
            }
            *self = Self::new(now);
        }
        Ok(())
    }
}

/// Marks the download as over however it ends.
struct Downloading<'a>(&'a Mutex<Option<CancellationToken>>);

impl Drop for Downloading<'_> {
    fn drop(&mut self) {
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
}

fn check(cancelled: &CancellationToken) -> Result<()> {
    if cancelled.is_cancelled() {
        return Err(MatcherError::Cancelled);
    }
    Ok(())
}

/// Waits for `work`, or gives up on it the moment the download is cancelled, so
/// a stalled connection doesn't have to time out first.
async fn unless_cancelled<T, E>(
    cancelled: &CancellationToken,
    work: impl Future<Output = std::result::Result<T, E>>,
) -> Result<T>
where
    MatcherError: From<E>,
{
    tokio::select! {
        biased;
        () = cancelled.cancelled() => Err(MatcherError::Cancelled),
        done = work => Ok(done?),
    }
}

impl Matcher {
    pub fn is_installed(&self) -> bool {
        let Ok(dir) = self.dir() else {
            return false;
        };
        if self.custom_dir {
            return MANIFEST.iter().all(|e| dir.join(e.path).is_file());
        }
        let marker = dir.join(INSTALL_MARKER);
        let marker_ok = std::fs::read_to_string(&marker)
            .map(|s| s.trim() == MODEL_REVISION)
            .unwrap_or(false);
        marker_ok
            && MANIFEST.iter().all(|e| {
                std::fs::metadata(dir.join(e.path))
                    .map(|m| m.is_file() && m.len() == e.size)
                    .unwrap_or(false)
            })
    }

    pub fn disk_size(&self) -> u64 {
        let Ok(dir) = self.dir() else {
            return 0;
        };
        MANIFEST
            .iter()
            .filter_map(|e| std::fs::metadata(dir.join(e.path)).ok().map(|m| m.len()))
            .sum()
    }

    /// Checks the downloaded files against their digests, unless that was done
    /// since the app started. Whatever could have changed them on disk would keep
    /// their sizes. A model that fails is no longer installed, so it can be
    /// downloaded again. Takes a second or two, with the session locked.
    pub(super) fn verify_once(&self) -> Result<()> {
        if self.custom_dir || self.verified.load(Ordering::SeqCst) {
            return Ok(());
        }
        let dir = self.dir()?;
        for entry in MANIFEST {
            if !verify_file_hash(&dir.join(entry.path), entry, &CancellationToken::new())? {
                delete_file(&dir.join(INSTALL_MARKER))?;
                let err = MatcherError::Verification(format!(
                    "{} has changed since it was downloaded; please download the model again",
                    entry.path
                ));
                self.set_error(Some(err.to_string()));
                return Err(err);
            }
        }
        self.verified.store(true, Ordering::SeqCst);
        Ok(())
    }

    pub(super) fn current_download(&self) -> MutexGuard<'_, Option<CancellationToken>> {
        self.downloading.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Cancels the model download underway, if there is one.
    pub fn cancel_download(&self) {
        if let Some(download) = self.current_download().as_ref() {
            download.cancel();
        }
    }

    /// Downloads the pinned ONNX model and tokenizer into the app cache
    /// directory, verifying exact byte counts and SHA-256 digests while
    /// streaming. Writes `.installed` last after `sync_all` on every file.
    pub async fn download(&self) -> Result<()> {
        if self.custom_dir {
            return Err(MatcherError::CustomDir);
        }
        let dir = self.dir()?;
        if self.is_installed() {
            return Ok(());
        }
        // Its own token, so a cancel can only ever mean this download.
        let cancelled = CancellationToken::new();
        {
            let mut current = self.current_download();
            if current.is_some() {
                return Err(MatcherError::AlreadyDownloading);
            }
            *current = Some(cancelled.clone());
        }
        let downloading = Downloading(&self.downloading);
        self.set_error(None);
        self.downloaded_bytes.store(0, Ordering::Relaxed);
        self.total_bytes.store(TOTAL_MODEL_BYTES, Ordering::Relaxed);

        let result = {
            // A removal still deleting files finishes first.
            let _files = self.files.lock().await;
            self.download_inner(dir, &cancelled).await
        };
        drop(downloading);
        if let Err(ref err) = result {
            // Cancelled downloads clear the error instead of showing a failure.
            if !matches!(err, MatcherError::Cancelled) {
                self.set_error(Some(err.to_string()));
            }
            self.downloaded_bytes.store(0, Ordering::Relaxed);
        }
        result
    }

    async fn download_inner(&self, dir: &Path, cancelled: &CancellationToken) -> Result<()> {
        check(cancelled)?;
        // The tests' own servers have no certificate.
        let client = http_client(!cfg!(test) || self.base_url.starts_with("https:"))?;

        // Clean any leftover `.part` files from an earlier interrupted run.
        cleanup_part_files(dir);

        let mut carried: u64 = 0;

        for entry in MANIFEST {
            check(cancelled)?;
            let dest = dir.join(entry.path);
            let present = {
                let (dest, cancelled) = (dest.clone(), cancelled.clone());
                tokio::task::spawn_blocking(move || verify_file_hash(&dest, entry, &cancelled))
                    .await
                    .map_err(std::io::Error::other)??
            };
            if present {
                carried = carried.saturating_add(entry.size);
                self.downloaded_bytes.store(carried, Ordering::Relaxed);
                continue;
            }
            if let Some(parent) = dest.parent() {
                tokio::fs::create_dir_all(parent).await?;
            }
            let url = format!("{}/{}", self.base_url, entry.path);
            let mut resp = unless_cancelled(cancelled, client.get(&url).send())
                .await?
                .error_for_status()?;
            if let Some(len) = resp.content_length() {
                if len != entry.size {
                    return Err(MatcherError::Verification(format!(
                        "{}: unexpected size {len} (expected {})",
                        entry.path, entry.size
                    )));
                }
            }

            let part = part_path(&dest);
            let mut file = tokio::fs::File::create(&part).await?;
            let mut hasher = Sha256::new();
            let mut written: u64 = 0;
            let mut progress = Progress::new(Instant::now());

            let write_res: Result<()> = async {
                while let Some(chunk) = unless_cancelled(cancelled, resp.chunk()).await? {
                    written = written.saturating_add(chunk.len() as u64);
                    if written > entry.size {
                        return Err(MatcherError::Verification(format!(
                            "{}: download exceeded expected size ({} bytes)",
                            entry.path, entry.size
                        )));
                    }
                    hasher.update(&chunk);
                    file.write_all(&chunk).await?;
                    self.downloaded_bytes
                        .store(carried.saturating_add(written), Ordering::Relaxed);
                    progress.add(chunk.len(), Instant::now())?;
                }
                if written != entry.size {
                    return Err(MatcherError::Verification(format!(
                        "{}: truncated download ({written} of {} bytes)",
                        entry.path, entry.size
                    )));
                }
                let digest = hex_digest(&hasher.finalize());
                if digest != entry.sha256 {
                    return Err(MatcherError::Verification(format!(
                        "{}: checksum mismatch",
                        entry.path
                    )));
                }
                file.flush().await?;
                file.sync_all().await?;
                check(cancelled)
            }
            .await;

            // Nothing may still be writing once this returns: a removal could be
            // waiting for its turn.
            let _ = file.flush().await;
            drop(file);
            if let Err(err) = write_res {
                let _ = tokio::fs::remove_file(&part).await;
                return Err(err);
            }
            std::fs::rename(&part, &dest)?;
            carried = carried.saturating_add(written);
            self.downloaded_bytes.store(carried, Ordering::Relaxed);
        }

        // Write the install marker last so partial installs never appear ready.
        check(cancelled)?;
        let marker = dir.join(INSTALL_MARKER);
        let marker_part = part_path(&marker);
        let mut mfile = tokio::fs::File::create(&marker_part).await?;
        mfile.write_all(MODEL_REVISION.as_bytes()).await?;
        mfile.flush().await?;
        mfile.sync_all().await?;
        drop(mfile);
        if let Err(err) = check(cancelled) {
            let _ = std::fs::remove_file(&marker_part);
            return Err(err);
        }
        std::fs::rename(&marker_part, &marker)?;
        self.verified.store(true, Ordering::SeqCst);

        self.total_bytes.store(TOTAL_MODEL_BYTES, Ordering::Relaxed);
        Ok(())
    }

    /// Unloads the session from memory and deletes only the known model files
    /// and empty directories. A download underway is cancelled and waited for,
    /// so it cannot put anything back afterwards. Refuses to delete files when
    /// `YMUSIC_MATCHER_MODEL_DIR` is set.
    pub async fn remove(&self) -> Result<()> {
        if self.custom_dir {
            return Err(MatcherError::CustomDir);
        }
        self.dir()?;
        // Cancelling once is not enough: another download could start before the
        // files are free, and would be waited for in full.
        let files = loop {
            self.cancel_download();
            let files = Arc::clone(&self.files).lock_owned();
            if let Ok(files) = tokio::time::timeout(CANCEL_AGAIN, files).await {
                break files;
            }
        };
        let matcher = self.clone();
        tokio::task::spawn_blocking(move || {
            let _files = files;
            matcher.delete_files()
        })
        .await
        .map_err(std::io::Error::other)?
    }

    fn delete_files(&self) -> Result<()> {
        // The marker goes first and with the session locked, so nothing loads a
        // model that is about to disappear.
        let dir = self.dir()?;
        let marker = dir.join(INSTALL_MARKER);
        self.session.unload_and(|| {
            self.verified.store(false, Ordering::SeqCst);
            delete_file(&marker)
        })?;

        let mut failed = delete_file(&part_path(&marker)).err();
        for entry in MANIFEST {
            let dest = dir.join(entry.path);
            for path in [&dest, &part_path(&dest)] {
                if let Err(err) = delete_file(path) {
                    failed.get_or_insert(err);
                }
            }
        }
        // Only remove directories if empty so unrelated user files are safe.
        let _ = std::fs::remove_dir(dir.join("tokenizer"));
        let _ = std::fs::remove_dir(dir);

        self.downloaded_bytes.store(0, Ordering::Relaxed);
        self.set_error(None);
        failed.map_or(Ok(()), |err| Err(err.into()))
    }
}

fn cleanup_part_files(dir: &Path) {
    for entry in MANIFEST {
        let _ = std::fs::remove_file(part_path(&dir.join(entry.path)));
    }
    let _ = std::fs::remove_file(part_path(&dir.join(INSTALL_MARKER)));
}

/// Makes `dir` look like the model in `source` was downloaded to it.
#[cfg(all(test, unix))]
pub(super) fn link_as_downloaded(source: &Path, dir: &Path) {
    std::fs::create_dir_all(dir.join("tokenizer")).unwrap();
    for entry in MANIFEST {
        std::os::unix::fs::symlink(source.join(entry.path), dir.join(entry.path)).unwrap();
    }
    std::fs::write(dir.join(INSTALL_MARKER), MODEL_REVISION).unwrap();
}

#[cfg(test)]
mod tests {
    use std::io::Read;
    use std::net::TcpListener;
    use std::path::PathBuf;
    use tauri::async_runtime::block_on;

    use super::*;

    fn test_dir(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("ymusic-matcher-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    /// A matcher that downloads from a server which takes the request and never
    /// answers, or answers with `start` and stops there. The receiver hears
    /// about each request.
    fn stalled(dir: &Path, start: &'static [u8]) -> (Matcher, std::sync::mpsc::Receiver<()>) {
        use std::io::Write;
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let mut matcher = Matcher::with_dir(Some(dir.to_path_buf()), false);
        matcher.base_url = format!("http://{}", listener.local_addr().unwrap());
        let (heard, requests) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut open = Vec::new();
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { break };
                let _ = stream.read(&mut [0; 1024]);
                let _ = stream.write_all(start);
                open.push(stream);
                if heard.send(()).is_err() {
                    break;
                }
            }
        });
        (matcher, requests)
    }

    #[test]
    fn remove_deletes_only_manifest_files_and_refuses_custom_dir() {
        let dir = test_dir("remove");
        std::fs::create_dir_all(dir.join("tokenizer")).unwrap();
        std::fs::write(dir.join("model.onnx"), b"fake").unwrap();
        std::fs::write(dir.join("model.onnx.part"), b"part").unwrap();
        std::fs::write(dir.join(INSTALL_MARKER), MODEL_REVISION).unwrap();
        std::fs::write(dir.join("unrelated.txt"), b"keep me").unwrap();

        let custom = Matcher::with_dir(Some(dir.clone()), true);
        assert!(matches!(
            block_on(custom.remove()),
            Err(MatcherError::CustomDir)
        ));
        assert!(dir.join("model.onnx").exists());

        let normal = Matcher::with_dir(Some(dir.clone()), false);
        block_on(normal.remove()).unwrap();
        assert!(!dir.join("model.onnx").exists());
        assert!(!dir.join("model.onnx.part").exists());
        assert!(!dir.join(INSTALL_MARKER).exists());
        assert!(dir.join("unrelated.txt").exists());
        // Nothing left to delete is not a failure.
        block_on(normal.remove()).unwrap();

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn remove_reports_a_file_it_could_not_delete() {
        let dir = test_dir("undeletable");
        // A directory where a file should be fails with something other than
        // `NotFound`.
        std::fs::create_dir_all(dir.join("model.onnx/inside")).unwrap();
        std::fs::write(dir.join("rl_agent_config.json"), b"{}").unwrap();
        let matcher = Matcher::with_dir(Some(dir.clone()), false);
        assert!(matches!(
            block_on(matcher.remove()),
            Err(MatcherError::Io(_))
        ));
        // The rest is deleted all the same.
        assert!(!dir.join("rl_agent_config.json").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn download_refuses_a_custom_dir() {
        let dir = test_dir("custom");
        let matcher = Matcher::with_dir(Some(dir.clone()), true);
        assert!(matches!(
            block_on(matcher.download()),
            Err(MatcherError::CustomDir)
        ));
        assert!(!dir.exists());
        assert!(!matcher.status().downloading);
    }

    #[test]
    fn cancelling_interrupts_a_stalled_download_at_once() {
        for (name, start) in [
            ("stall-request", &b""[..]),
            (
                "stall-body",
                b"HTTP/1.1 200 OK\r\ncontent-length: 473\r\n\r\n{",
            ),
        ] {
            let dir = test_dir(name);
            let (matcher, requests) = stalled(&dir, start);
            let running = tauri::async_runtime::spawn({
                let matcher = matcher.clone();
                async move { matcher.download().await }
            });
            requests.recv_timeout(Duration::from_secs(10)).unwrap();
            assert!(matcher.status().downloading);
            assert!(matches!(
                block_on(matcher.download()),
                Err(MatcherError::AlreadyDownloading)
            ));

            let asked = Instant::now();
            matcher.cancel_download();
            assert!(matches!(
                block_on(running).unwrap(),
                Err(MatcherError::Cancelled)
            ));
            assert!(asked.elapsed() < Duration::from_secs(5));
            let status = matcher.status();
            assert!(!status.downloading && !status.installed);
            assert_eq!(status.error, None);
            assert!(!part_path(&dir.join(MANIFEST[0].path)).exists());
            let _ = std::fs::remove_dir_all(&dir);
        }
    }

    #[test]
    fn removing_waits_for_the_download_it_cancels() {
        let dir = test_dir("remove-running");
        let (matcher, requests) = stalled(&dir, b"");
        let running = tauri::async_runtime::spawn({
            let matcher = matcher.clone();
            async move { matcher.download().await }
        });
        requests.recv_timeout(Duration::from_secs(10)).unwrap();
        block_on(matcher.remove()).unwrap();
        // Its files are gone and it will not write another.
        assert!(!dir.exists());
        assert!(matches!(
            block_on(running).unwrap(),
            Err(MatcherError::Cancelled)
        ));
        assert!(!dir.exists());
    }

    #[test]
    fn a_cancelled_download_checks_no_more_files() {
        let dir = test_dir("verify");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.json");
        std::fs::write(&path, vec![0; 473]).unwrap();
        let cancelled = CancellationToken::new();
        assert!(!verify_file_hash(&path, &MANIFEST[0], &cancelled).unwrap());
        cancelled.cancel();
        assert!(matches!(
            verify_file_hash(&path, &MANIFEST[0], &cancelled),
            Err(MatcherError::Cancelled)
        ));
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn start(matcher: &Matcher) -> tauri::async_runtime::JoinHandle<Result<()>> {
        let matcher = matcher.clone();
        tauri::async_runtime::spawn(async move { matcher.download().await })
    }

    fn wait_until(what: impl Fn() -> bool) {
        let started = Instant::now();
        while !what() {
            assert!(started.elapsed() < Duration::from_secs(10));
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    #[test]
    fn a_download_cancelled_as_it_starts_never_asks_for_a_file() {
        let dir = test_dir("cancel-start");
        let (matcher, requests) = stalled(&dir, b"");
        // Held up before it does anything, as by a removal.
        let files = block_on(matcher.files.lock());
        let running = start(&matcher);
        wait_until(|| matcher.status().downloading);
        matcher.cancel_download();
        drop(files);
        assert!(matches!(
            block_on(running).unwrap(),
            Err(MatcherError::Cancelled)
        ));
        assert!(requests.try_recv().is_err());

        // The cancel was for that one only.
        let next = start(&matcher);
        requests.recv_timeout(Duration::from_secs(10)).unwrap();
        matcher.cancel_download();
        assert!(block_on(next).unwrap().is_err());
        // With nothing underway it does nothing at all.
        matcher.cancel_download();
        assert!(!matcher.status().downloading);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn removing_cancels_a_download_that_starts_after_it() {
        let dir = test_dir("remove-first");
        let (matcher, _requests) = stalled(&dir, b"");
        let files = block_on(matcher.files.lock());
        let removing = tauri::async_runtime::spawn({
            let matcher = matcher.clone();
            async move { matcher.remove().await }
        });
        std::thread::sleep(CANCEL_AGAIN / 2);
        let running = start(&matcher);
        wait_until(|| matcher.status().downloading);
        // Long enough for the removal to come round again.
        std::thread::sleep(CANCEL_AGAIN * 3);
        drop(files);
        let asked = Instant::now();
        block_on(removing).unwrap().unwrap();
        assert!(asked.elapsed() < Duration::from_secs(5));
        assert!(matches!(
            block_on(running).unwrap(),
            Err(MatcherError::Cancelled)
        ));
        assert!(!dir.exists());
    }

    #[test]
    fn only_hugging_face_over_https_is_trusted() {
        let trusted = |url: &str| is_trusted(&Url::parse(url).unwrap());
        for url in [
            BASE_URL,
            "https://us.aws.cdn.hf.co/xet-bridge-us/a",
            "https://cas-bridge.xethub.hf.co/a",
            "https://cdn-lfs-us-1.hf.co/a",
            "https://cdn-lfs.huggingface.co/a",
        ] {
            assert!(trusted(url), "{url}");
        }
        for url in [
            "http://huggingface.co/a",
            "https://evilhuggingface.co/a",
            "https://huggingface.co.example.com/a",
            "https://hf.co@example.com/a",
            "https://127.0.0.1/a",
            "file:///huggingface.co/a",
        ] {
            assert!(!trusted(url), "{url}");
        }
    }

    #[test]
    fn a_redirect_elsewhere_is_refused_without_showing_its_url() {
        let dir = test_dir("redirect");
        let (elsewhere, elsewhere_asked) = stalled(&dir, b"");
        let answer = format!(
            "HTTP/1.1 302 Found\r\nlocation: {}/x?Signature=secret\r\ncontent-length: 0\r\n\r\n",
            elsewhere.base_url
        );
        let (matcher, _requests) = stalled(&dir, answer.leak().as_bytes());
        let err = block_on(matcher.download()).unwrap_err();
        assert!(matches!(err, MatcherError::Http(_)), "{err}");
        for text in [err.to_string(), matcher.status().error.unwrap()] {
            assert!(
                !text.contains("secret") && !text.contains("127.0.0.1"),
                "{text}"
            );
        }
        assert!(elsewhere_asked.try_recv().is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn plain_http_is_refused_outside_the_tests() {
        let dir = test_dir("https");
        let (matcher, requests) = stalled(&dir, b"");
        let client = http_client(true).unwrap();
        let err: MatcherError = block_on(client.get(&matcher.base_url).send())
            .unwrap_err()
            .into();
        assert!(!err.to_string().contains("127.0.0.1"), "{err}");
        assert!(requests.try_recv().is_err());
    }

    #[test]
    fn gives_up_on_a_trickle() {
        let start = Instant::now();
        let at = |seconds| start + Duration::from_secs(seconds);

        let mut progress = Progress::new(start);
        progress.add(1, at(29)).unwrap();
        progress.add(1, at(58)).unwrap();
        assert!(matches!(
            progress.add(1, at(87)),
            Err(MatcherError::TooSlow)
        ));

        // Fast at first does not make up for a trickle later.
        let mut progress = Progress::new(start);
        progress.add(50 * 1024 * 1024, at(1)).unwrap();
        progress.add(1, at(60)).unwrap();
        assert!(progress.add(1, at(121)).is_err());

        // Slow, but getting there.
        let mut progress = Progress::new(start);
        for minute in 1..60 {
            progress.add(1024 * 1024, at(minute * 60)).unwrap();
        }
    }

    #[test]
    fn a_model_changed_on_disk_is_never_loaded() {
        let dir = test_dir("tampered");
        std::fs::create_dir_all(dir.join("tokenizer")).unwrap();
        // The right sizes with nothing in them.
        for entry in MANIFEST {
            let file = std::fs::File::create(dir.join(entry.path)).unwrap();
            file.set_len(entry.size).unwrap();
        }
        std::fs::write(dir.join(INSTALL_MARKER), MODEL_REVISION).unwrap();
        let matcher = Matcher::with_dir(Some(dir.clone()), false);
        assert!(matcher.is_installed());

        let query: super::super::MatcherQuery =
            serde_json::from_str(r#"{"title": "Tune", "artist": "Band", "durationMs": null}"#)
                .unwrap();
        let err = matcher.pick(matcher.ticket(), &query, &[]).unwrap_err();
        assert!(matches!(err, MatcherError::Verification(_)), "{err}");
        assert!(!matcher.verified.load(Ordering::SeqCst));
        // It has to be downloaded again.
        assert!(!matcher.is_installed());
        assert!(matcher.status().error.unwrap().contains("download"));

        // Removing forgets that a model was verified.
        matcher.verified.store(true, Ordering::SeqCst);
        block_on(matcher.remove()).unwrap();
        assert!(!matcher.verified.load(Ordering::SeqCst));
        assert!(!dir.exists());
    }
}

//! Finds a newer release and, for a `.deb` install, installs it: download the
//! package, check its minisign signature against the key built into the app,
//! hand those same bytes to `pkexec dpkg -i` in a sealed memfd, and start again once this process has exited.
//! Everywhere else the user gets a link to the release.
//!
//! GitHub's API gets its own client rather than going through `Http`, whose
//! allowlist stays closed to everything but YouTube.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use base64::Engine;
use semver::Version;
use serde::{Deserialize, Serialize};

use crate::platform::{which_pkexec, InstallFlavor};

const RELEASES: &str = "https://api.github.com/repos/TonybynMp4/yMusic/releases?per_page=20";

/// Where release assets download from. A package URL anywhere else is refused.
const DOWNLOADS: &str = "https://github.com/TonybynMp4/yMusic/releases/download/";

/// The updater's public key, as `tauri signer generate` prints it. The Release
/// workflow signs each `.deb` with the private half (`TAURI_SIGNING_PRIVATE_KEY`).
const PUBLIC_KEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDM3MjQ2NjZFNzg5MUVDQTYKUldTbTdKRjRibVlrTjVEbDhQZGJtVGw0SkNFMytsTkZNVHNXRDFMVkVIdHBidVY1TUNLYUhsbDIK";

/// The packaged binary, which `dpkg -i` has just replaced.
const INSTALLED_BINARY: &str = "/usr/bin/ymusic";

/// Far above the real package (about 5 MB), so a wrong asset can't fill memory.
const MAX_PACKAGE_BYTES: usize = 256 * 1024 * 1024;

/// A release newer than the running build.
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct Update {
    pub version: String,
    /// The release page.
    pub url: String,
    pub prerelease: bool,
    pub install: Install,
}

/// What the app can do with an update.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "kebab-case")]
pub enum Install {
    /// Download and install it here, then restart.
    InApp,
    /// A `.deb` install on a desktop without `pkexec`: the user installs the
    /// new package by hand.
    NoPkexec,
    /// Only a link: not a `.deb` install, or the release has no signed package
    /// for this machine.
    Manual,
}

/// How this build could install a package, decided once per check.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Installer {
    Dpkg,
    NoPkexec,
    None,
}

impl Installer {
    pub fn current() -> Self {
        let flavor = InstallFlavor::current();
        if flavor != InstallFlavor::Deb {
            Self::None
        } else if flavor.supports_in_app_update() {
            Self::Dpkg
        } else {
            Self::NoPkexec
        }
    }
}

/// The signed `.deb` an in-app install fetches.
#[derive(Debug, Clone, PartialEq)]
pub struct Package {
    pub version: String,
    pub name: String,
    pub url: String,
    pub signature_url: String,
}

/// The package found by the last check, so installing never takes a URL from
/// the page.
#[derive(Default)]
pub struct Pending {
    package: Mutex<Option<Package>>,
    installing: AtomicBool,
}

impl Pending {
    pub fn set(&self, package: Option<Package>) {
        *self.package.lock().unwrap_or_else(|e| e.into_inner()) = package;
    }

    fn get(&self) -> Option<Package> {
        self.package
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }
}

#[derive(Debug, Deserialize)]
pub struct GitHubRelease {
    tag_name: String,
    html_url: String,
    draft: bool,
    prerelease: bool,
    #[serde(default)]
    assets: Vec<GitHubAsset>,
}

#[derive(Debug, Deserialize)]
pub struct GitHubAsset {
    name: String,
    browser_download_url: String,
}

/// A newer release, and the package to install it from when this build can.
#[derive(Debug, PartialEq, Serialize)]
pub struct Found {
    pub update: Update,
    #[serde(skip)]
    pub package: Option<Package>,
}

fn client(current: &Version) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(format!("yMusic/{current}"))
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|error| error.to_string())
}

#[tracing::instrument(name = "update_check", skip(current), fields(%current), err(level = "debug"))]
pub async fn check(
    current: &Version,
    include_prereleases: bool,
    installer: Installer,
) -> Result<Option<Found>, String> {
    let body = client(current)?
        .get(RELEASES)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|error| format!("could not check for updates: {error}"))?
        .bytes()
        .await
        .map_err(|error| format!("could not check for updates: {error}"))?;
    let releases: Vec<GitHubRelease> = serde_json::from_slice(&body)
        .map_err(|error| format!("unexpected answer from GitHub: {error}"))?;
    let found = newest(releases, current, include_prereleases, installer);
    tracing::debug!(
        newest = found.as_ref().map(|f| f.update.version.as_str()),
        install = ?found.as_ref().map(|f| f.update.install),
        "checked for updates"
    );
    Ok(found)
}

/// The newest release above `current`, skipping drafts, tags that are not
/// versions, and prereleases unless asked for.
pub fn newest(
    releases: Vec<GitHubRelease>,
    current: &Version,
    include_prereleases: bool,
    installer: Installer,
) -> Option<Found> {
    let (version, release) = releases
        .into_iter()
        .filter(|release| !release.draft && (include_prereleases || !release.prerelease))
        .filter_map(|release| {
            let version = Version::parse(release.tag_name.trim_start_matches('v')).ok()?;
            Some((version, release))
        })
        .filter(|(version, _)| version > current)
        .max_by(|(a, _), (b, _)| a.cmp(b))?;
    let package = deb_package(&release, &version, deb_arch());
    let install = match (installer, &package) {
        (Installer::Dpkg, Some(_)) => Install::InApp,
        (Installer::NoPkexec, Some(_)) => Install::NoPkexec,
        _ => Install::Manual,
    };
    Some(Found {
        update: Update {
            version: version.to_string(),
            url: release.html_url,
            prerelease: release.prerelease,
            install,
        },
        package: (install == Install::InApp).then_some(package).flatten(),
    })
}

/// Debian's name for this machine's architecture.
fn deb_arch() -> &'static str {
    match std::env::consts::ARCH {
        "x86_64" => "amd64",
        "aarch64" => "arm64",
        other => other,
    }
}

/// The release's `.deb` for `arch` and its signature, when it has both and
/// they download from this repository's releases.
fn deb_package(release: &GitHubRelease, version: &Version, arch: &str) -> Option<Package> {
    let name = format!("ymusic_{version}_{arch}.deb");
    let signature = format!("{name}.sig");
    let url_of = |wanted: &str| {
        release
            .assets
            .iter()
            .find(|asset| asset.name == wanted)
            .map(|asset| asset.browser_download_url.clone())
            .filter(|url| url.starts_with(DOWNLOADS))
    };
    Some(Package {
        version: version.to_string(),
        url: url_of(&name)?,
        signature_url: url_of(&signature)?,
        name,
    })
}

/// Downloads, verifies and installs the package from the last check. On
/// success the caller exits, and the new version starts once it has.
#[tracing::instrument(name = "update_install", skip_all, err(level = "error"))]
pub async fn install(current: &Version, pending: &Pending) -> Result<(), String> {
    let package = pending
        .get()
        .ok_or("There is no update to install. Check for updates again.")?;
    if pending.installing.swap(true, Ordering::SeqCst) {
        return Err("The update is already being installed.".into());
    }
    let result = install_package(current, &package).await;
    pending.installing.store(false, Ordering::SeqCst);
    result
}

async fn install_package(current: &Version, package: &Package) -> Result<(), String> {
    tracing::info!(version = %package.version, "downloading the update");
    let client = client(current)?;
    // The small signature first, so a missing one fails before the package.
    let signature = download(&client, &package.signature_url, 64 * 1024).await?;
    let deb = download(&client, &package.url, MAX_PACKAGE_BYTES).await?;
    let signature = std::str::from_utf8(&signature)
        .map_err(|_| "The update's signature is not text.".to_string())?;
    verify(&deb, &package.name, signature, PUBLIC_KEY)?;

    let sealed = sealed(&deb).map_err(|error| format!("Could not hold the update: {error}"))?;
    drop(deb);
    tauri::async_runtime::spawn_blocking(move || apply(sealed))
        .await
        .map_err(|error| format!("The installer stopped unexpectedly: {error}"))??;
    relaunch_after_exit()
        .map_err(|error| format!("Updated, but could not restart yMusic: {error}. Open it again."))
}

async fn download(client: &reqwest::Client, url: &str, limit: usize) -> Result<Vec<u8>, String> {
    let mut response = client
        .get(url)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|error| format!("Could not download the update: {error}"))?;
    let expected = response.content_length().unwrap_or(0);
    let mut body = Vec::with_capacity(usize::try_from(expected).unwrap_or(limit).min(limit));
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| format!("Could not download the update: {error}"))?
    {
        body.extend_from_slice(&chunk);
        if body.len() > limit {
            return Err(format!("The update is larger than expected ({url})."));
        }
    }
    Ok(body)
}

/// Checks `data` against a minisign `signature` from `public_key`, both
/// base64-wrapped the way `tauri signer` writes them. The signature must have
/// been made for a file called `name`: every release is signed with the same
/// key, so the bytes alone would let an old package pass for a new one.
pub fn verify(data: &[u8], name: &str, signature: &str, public_key: &str) -> Result<(), String> {
    let unwrap = |text: &str, what: &str| {
        base64::engine::general_purpose::STANDARD
            .decode(text.trim())
            .ok()
            .and_then(|bytes| String::from_utf8(bytes).ok())
            .ok_or_else(|| format!("The {what} is not valid."))
    };
    let key = minisign_verify::PublicKey::decode(&unwrap(public_key, "update key")?)
        .map_err(|error| format!("The update key is not valid: {error}"))?;
    let signature = minisign_verify::Signature::decode(&unwrap(signature, "update's signature")?)
        .map_err(|error| format!("The update's signature is not valid: {error}"))?;
    key.verify(data, &signature, false)
        .map_err(|_| "The update's signature does not match. It was not installed.".to_string())?;
    // The trusted comment, `timestamp:<seconds>\tfile:<name>`, is signed too.
    let signed = signature
        .trusted_comment()
        .split('\t')
        .find_map(|field| field.strip_prefix("file:"));
    if signed != Some(name) {
        return Err(format!(
            "The update is signed as {}, not {name}. It was not installed.",
            signed.unwrap_or("an unnamed file")
        ));
    }
    Ok(())
}

/// The verified package in a memfd that nothing can change any more, not even
/// this process. A file on disk could be swapped between the check and the
/// install by anything running as the user, and root would install that.
#[cfg(target_os = "linux")]
fn sealed(data: &[u8]) -> std::io::Result<std::fs::File> {
    use std::io::{Seek, Write};
    use std::os::fd::{AsRawFd, FromRawFd};

    // SAFETY: memfd_create takes a NUL-terminated name and returns a new fd we own.
    let fd = unsafe {
        libc::memfd_create(
            c"ymusic-update".as_ptr(),
            libc::MFD_CLOEXEC | libc::MFD_ALLOW_SEALING,
        )
    };
    if fd < 0 {
        return Err(std::io::Error::last_os_error());
    }
    // SAFETY: fd is valid and owned by nothing else.
    let mut file = unsafe { std::fs::File::from_raw_fd(fd) };
    file.write_all(data)?;
    file.rewind()?;
    let seals = libc::F_SEAL_SEAL | libc::F_SEAL_SHRINK | libc::F_SEAL_GROW | libc::F_SEAL_WRITE;
    // SAFETY: plain fcntl on an fd we own.
    if unsafe { libc::fcntl(file.as_raw_fd(), libc::F_ADD_SEALS, seals) } < 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(file)
}

#[cfg(not(target_os = "linux"))]
fn sealed(_data: &[u8]) -> std::io::Result<std::fs::File> {
    Err(std::io::Error::other(
        "only the Linux package installs in place",
    ))
}

/// `pkexec dpkg -i`, which asks for the user's password through polkit. dpkg
/// reads the package from stdin, the sealed memfd: it refuses a pipe, but a
/// memfd is a regular file it can reopen through `/dev/stdin`.
fn apply(package: std::fs::File) -> Result<(), String> {
    let pkexec: PathBuf =
        which_pkexec().ok_or("pkexec is missing, so the update cannot be installed here.")?;
    let output = std::process::Command::new(pkexec)
        .arg("/usr/bin/dpkg")
        .arg("-i")
        .arg("/dev/stdin")
        .stdin(package)
        .output()
        .map_err(|error| format!("Could not run pkexec: {error}"))?;
    let stderr = String::from_utf8_lossy(&output.stderr);
    match output.status.code() {
        Some(0) => {
            tracing::info!("installed the update");
            Ok(())
        }
        // pkexec's own codes: the password prompt was dismissed, or the
        // user is not allowed to install.
        Some(126) => Err("The update was cancelled.".into()),
        Some(127) => Err("You are not allowed to install software on this computer.".into()),
        code => {
            tracing::error!(?code, %stderr, "dpkg could not install the update");
            Err(format!(
                "dpkg could not install the update: {}",
                stderr.lines().last().unwrap_or("no details")
            ))
        }
    }
}

/// Starts the new binary once this process has exited. Starting it straight
/// away would hand over to this instance through the single-instance plugin,
/// which is about to quit.
#[cfg(unix)]
fn relaunch_after_exit() -> std::io::Result<()> {
    use std::os::unix::process::CommandExt;
    std::process::Command::new("/bin/sh")
        .arg("-c")
        .arg(r#"while kill -0 "$1" 2>/dev/null; do sleep 0.2; done; exec "$2""#)
        .arg("sh")
        .arg(std::process::id().to_string())
        .arg(INSTALLED_BINARY)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .process_group(0)
        .spawn()
        .map(drop)
}

#[cfg(not(unix))]
fn relaunch_after_exit() -> std::io::Result<()> {
    Err(std::io::Error::other("not supported here"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn release(tag: &str, prerelease: bool) -> GitHubRelease {
        let version = tag.trim_start_matches('v');
        let asset = |name: String| GitHubAsset {
            browser_download_url: format!("{DOWNLOADS}{tag}/{name}"),
            name,
        };
        GitHubRelease {
            tag_name: tag.into(),
            html_url: format!("https://github.com/TonybynMp4/yMusic/releases/tag/{tag}"),
            draft: false,
            prerelease,
            assets: vec![
                asset(format!("ymusic_{version}_amd64.deb")),
                asset(format!("ymusic_{version}_amd64.deb.sig")),
                asset("SHA256SUMS".into()),
            ],
        }
    }

    fn releases() -> Vec<GitHubRelease> {
        vec![
            release("v0.4.0-beta.1", true),
            release("v0.3.0", false),
            release("v0.2.0", false),
            release("nightly", true),
        ]
    }

    #[test]
    fn finds_the_newest_stable_release() {
        let current = Version::new(0, 2, 0);
        insta::assert_json_snapshot!(newest(releases(), &current, false, Installer::None));
    }

    #[test]
    fn prereleases_only_when_asked() {
        let current = Version::new(0, 3, 0);
        assert_eq!(newest(releases(), &current, false, Installer::None), None);
        insta::assert_json_snapshot!(newest(releases(), &current, true, Installer::None));
    }

    #[test]
    fn nothing_when_up_to_date() {
        assert_eq!(
            newest(releases(), &Version::new(0, 4, 0), true, Installer::Dpkg),
            None
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn the_sealed_package_reads_back_and_refuses_changes() {
        use std::io::{Read, Write};
        let mut file = sealed(b"package").unwrap();
        assert!(file.write_all(b"swapped").is_err());
        assert!(file.set_len(0).is_err());
        let mut back = Vec::new();
        file.read_to_end(&mut back).unwrap();
        assert_eq!(back, b"package");
        // dpkg reopens it through /dev/stdin, which a pipe would not allow.
        let path = format!("/proc/self/fd/{}", std::os::fd::AsRawFd::as_raw_fd(&file));
        assert_eq!(std::fs::read(&path).unwrap(), b"package");
        let mut reopened = std::fs::OpenOptions::new().write(true).open(&path).unwrap();
        assert!(reopened.write_all(b"swapped").is_err());
    }

    #[test]
    fn installs_in_app_only_with_dpkg_and_a_signed_package() {
        let current = Version::new(0, 2, 0);
        let install = |installer| {
            newest(releases(), &current, false, installer)
                .map(|found| (found.update.install, found.package.is_some()))
        };
        if deb_arch() == "amd64" {
            assert_eq!(install(Installer::Dpkg), Some((Install::InApp, true)));
            assert_eq!(
                install(Installer::NoPkexec),
                Some((Install::NoPkexec, false))
            );
        }
        assert_eq!(install(Installer::None), Some((Install::Manual, false)));
    }

    #[test]
    fn a_package_needs_its_signature_and_this_repository() {
        let version = Version::new(0, 3, 0);
        let mut unsigned = release("v0.3.0", false);
        unsigned
            .assets
            .retain(|asset| !asset.name.ends_with(".sig"));
        assert_eq!(deb_package(&unsigned, &version, "amd64"), None);

        let mut elsewhere = release("v0.3.0", false);
        for asset in &mut elsewhere.assets {
            asset.browser_download_url = format!("https://example.com/{}", asset.name);
        }
        assert_eq!(deb_package(&elsewhere, &version, "amd64"), None);

        let package = deb_package(&release("v0.3.0", false), &version, "amd64").unwrap();
        assert_eq!(package.name, "ymusic_0.3.0_amd64.deb");
        assert_eq!(
            deb_package(&release("v0.3.0", false), &version, "arm64"),
            None
        );
    }

    // A throwaway key pair from `tauri signer generate`, and its signature of
    // PAYLOAD from `tauri signer sign`.
    const TEST_KEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDUwMUE5MUIwMzkzQUY2RjYKUldUMjlqbzVzSkVhVVBodVpRSzBxQm8vYTBSR0NZQmlPSDVFSCtiRlUyY0VQQkhNNTdnM2pDeGsK";
    const TEST_SIGNATURE: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVUMjlqbzVzSkVhVUF4d0V2eXk3dHVRSVVWWDhRanJhVUJVT1B3azFicTg4NGxYTEhKbFdLUEgwVmgraVFOVGNheGZjOXlmK3ZmK1RhekVzUnVVWllhK1VuSHFLbDNoZVFNPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk2NzIwMDM5CWZpbGU6cGF5bG9hZAp0dWc1cUxPVktjMUFuR1orTnUvR255enJTeVNvc21UTXpoajA5U3JkWFVLd0c0Zkx4S3pkQnJjZjBqYW1seWw2UDluN1ZpUG1MaUMzV0NxQ1NROU1EUT09Cg==";
    const PAYLOAD: &[u8] = b"yMusic update";

    #[test]
    fn accepts_a_signature_from_the_key() {
        assert_eq!(verify(PAYLOAD, "payload", TEST_SIGNATURE, TEST_KEY), Ok(()));
    }

    #[test]
    fn rejects_a_changed_package_or_another_key() {
        assert!(verify(b"yMusic update!", "payload", TEST_SIGNATURE, TEST_KEY).is_err());
        assert!(verify(PAYLOAD, "payload", TEST_SIGNATURE, PUBLIC_KEY).is_err());
        assert!(verify(PAYLOAD, "payload", "not base64", TEST_KEY).is_err());
    }

    #[test]
    fn rejects_a_signed_package_under_another_name() {
        assert_eq!(
            verify(PAYLOAD, "ymusic_0.5.0_amd64.deb", TEST_SIGNATURE, TEST_KEY),
            Err("The update is signed as payload, not ymusic_0.5.0_amd64.deb. It was not installed.".into())
        );
    }

    #[test]
    fn rejects_a_signature_whose_file_name_was_edited() {
        let engine = &base64::engine::general_purpose::STANDARD;
        let text = String::from_utf8(engine.decode(TEST_SIGNATURE).unwrap()).unwrap();
        let edited = engine.encode(text.replace("file:payload", "file:renamed"));
        assert_eq!(
            verify(PAYLOAD, "renamed", &edited, TEST_KEY),
            Err("The update's signature does not match. It was not installed.".into())
        );
    }

    #[test]
    fn the_built_in_key_is_valid() {
        let text = base64::engine::general_purpose::STANDARD
            .decode(PUBLIC_KEY)
            .unwrap();
        minisign_verify::PublicKey::decode(std::str::from_utf8(&text).unwrap()).unwrap();
    }
}

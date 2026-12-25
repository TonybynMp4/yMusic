//! Chromium and its forks, which encrypt their cookies. Linux only: the key is
//! in the Secret Service there, and Windows ties it to the browser itself.

use aes::cipher::{block_padding::Pkcs7, BlockModeDecrypt, KeyIvInit};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
};
use tauri::webview::Cookie;

use super::{applies_to_music, config_dir, now_secs, open_copy, Store};

/// Chromium-family browsers, the name their key most likely goes by in
/// the keyring, and where they keep their profiles. Any folder with a
/// Chromium profile list counts, so forks nobody listed here (Helium,
/// Thorium, ungoogled builds) turn up too. Electron apps keep the same
/// files but no profile list, which leaves them out.
pub fn roots(home: &Path) -> Vec<(String, String, Vec<PathBuf>)> {
    let mut bases = vec![config_dir(home)];
    for (dir, sub) in [(".var/app", "config"), ("snap", "common")] {
        if let Ok(apps) = fs::read_dir(home.join(dir)) {
            bases.extend(apps.flatten().map(|app| app.path().join(sub)));
        }
    }
    // Brave nests its profiles a folder deeper than the rest.
    let children = |dir: &Path| -> Vec<PathBuf> {
        fs::read_dir(dir)
            .map(|entries| entries.flatten().map(|e| e.path()).collect())
            .unwrap_or_default()
    };
    let mut found: Vec<(String, String, Vec<PathBuf>)> = Vec::new();
    for folder in bases
        .iter()
        .flat_map(|base| children(base))
        .flat_map(|dir| {
            let nested = children(&dir);
            std::iter::once(dir).chain(nested)
        })
        .filter(|dir| !profile_names(dir).is_empty())
    {
        let (name, keyring) = identify(&folder);
        match found.iter_mut().find(|(known, ..)| *known == name) {
            Some((.., roots)) => roots.push(folder),
            None => found.push((name, keyring, vec![folder])),
        }
    }
    found.sort_by(|a, b| a.0.cmp(&b.0));
    found
}

/// A browser's display name and the name its keyring entry most likely
/// uses, from the folder it keeps its profiles in.
fn identify(folder: &Path) -> (String, String) {
    let dir = folder
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let known = match dir.to_lowercase().as_str() {
        "google-chrome" => Some(("Chrome", "Chrome")),
        "google-chrome-beta" => Some(("Chrome Beta", "Chrome")),
        "google-chrome-unstable" => Some(("Chrome Dev", "Chrome")),
        "chromium" => Some(("Chromium", "Chromium")),
        "brave-browser" => Some(("Brave", "Brave")),
        "microsoft-edge" => Some(("Edge", "Microsoft Edge")),
        // Vivaldi and Opera reuse Chrome's and Chromium's keyring entries.
        "vivaldi" => Some(("Vivaldi", "Chrome")),
        "opera" => Some(("Opera", "Chromium")),
        _ => None,
    };
    if let Some((name, keyring)) = known {
        return (name.into(), keyring.into());
    }
    // "net.imput.helium" is Helium, "thorium" is Thorium.
    let name: String = dir
        .rsplit('.')
        .next()
        .unwrap_or(&dir)
        .split(['-', '_'])
        .filter(|word| !word.is_empty())
        .map(|word| {
            let mut chars = word.chars();
            chars
                .next()
                .map(|first| first.to_uppercase().chain(chars).collect::<String>())
                .unwrap_or_default()
        })
        .collect::<Vec<_>>()
        .join(" ");
    (name.clone(), name)
}

/// The profile folders `Local State` lists, with the names the browser
/// shows for them.
fn profile_names(root: &Path) -> HashMap<String, String> {
    fs::read_to_string(root.join("Local State"))
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|state| {
            let cache = state
                .get("profile")?
                .get("info_cache")?
                .as_object()?
                .clone();
            Some(
                cache
                    .into_iter()
                    .filter_map(|(dir, info)| Some((dir, info.get("name")?.as_str()?.to_string())))
                    .collect(),
            )
        })
        .unwrap_or_default()
}

/// The profiles in a browser's folder that have a cookie database, named
/// as the browser names them.
pub fn profiles(root: &Path, keyring: &str) -> Vec<(String, Store)> {
    let names = profile_names(root);
    let mut dirs: Vec<&String> = names.keys().collect();
    dirs.sort();
    dirs.into_iter()
        .filter_map(|dir| {
            let profile = root.join(dir);
            // Chromium moved the database into `Network` in version 96.
            let cookies = [profile.join("Network/Cookies"), profile.join("Cookies")]
                .into_iter()
                .find(|path| path.is_file())?;
            let store = Store::Chromium {
                cookies,
                keyring: keyring.to_string(),
            };
            Some((names[dir].clone(), store))
        })
        .collect()
}

pub fn read(db: &Path, keyring: &str) -> Result<Vec<Cookie<'static>>, String> {
    let (_dir, connection) = open_copy(db)?;
    // From schema version 24, each value starts with a hash of its domain.
    let version: i64 = connection
        .query_row("SELECT value FROM meta WHERE key = 'version'", [], |row| {
            row.get::<_, String>(0)
        })
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    let hashed = version >= 24;
    let mut statement = connection
        .prepare("SELECT name, value, encrypted_value, host_key, path, expires_utc FROM cookies")
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Vec<u8>>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, i64>(5)?,
            ))
        })
        .map_err(|error| error.to_string())?;
    let now = now_secs();
    let mut wanted = Vec::new();
    for row in rows {
        let (name, value, encrypted, host, path, expires) =
            row.map_err(|error| error.to_string())?;
        // Microseconds since 1601; zero is a session cookie.
        let expires = expires / 1_000_000 - 11_644_473_600;
        if applies_to_music(&host, &path) && (expires <= 0 || expires > now) {
            wanted.push((name, value, encrypted, host));
        }
    }

    // `v10` is Chromium's fixed fallback password, used without a keyring;
    // `v11` one kept in the keyring. Either may also be the empty
    // password, which some builds use when the keyring fails.
    let mut keys = Vec::new();
    for (prefix, passwords) in [
        (b"v10", vec![b"peanuts".to_vec(), Vec::new()]),
        (b"v11", Vec::new()),
    ] {
        let values: Vec<_> = wanted
            .iter()
            .filter(|(_, _, encrypted, _)| encrypted.starts_with(prefix))
            .map(|(_, _, encrypted, host)| (&encrypted[3..], host.as_str()))
            .collect();
        if values.is_empty() {
            continue;
        }
        let passwords = if prefix == b"v11" {
            let mut stored = keyring_passwords(keyring)?;
            stored.push(Vec::new());
            stored
        } else {
            passwords
        };
        // Several apps can file a key under the same label, so the right
        // one is the key that opens every value.
        let key = passwords
            .iter()
            .map(|password| derive(password))
            .find(|key| {
                values
                    .iter()
                    .all(|(data, host)| decrypt_with(key, data, hashed.then_some(*host)).is_some())
            })
            .ok_or("none of the keyring's keys opens the cookies")?;
        keys.push((prefix, key));
    }

    wanted
        .into_iter()
        .map(|(name, value, encrypted, host)| {
            if encrypted.is_empty() {
                return Ok(Cookie::new(name, value));
            }
            let (_, key) = keys
                .iter()
                .find(|(prefix, _)| encrypted.starts_with(*prefix))
                .ok_or("a cookie is encrypted in an unknown way")?;
            decrypt_with(key, &encrypted[3..], hashed.then_some(host.as_str()))
                .map(|value| Cookie::new(name, value))
                .ok_or_else(|| "could not decrypt the cookies".to_string())
        })
        .collect()
}

fn derive(password: &[u8]) -> [u8; 16] {
    pbkdf2::pbkdf2_hmac_array::<sha1::Sha1, 16>(password, b"saltysalt", 1)
}

/// Decrypts one value. When the database hashes domains, `host` is the
/// cookie's, and the hash must match it: a wrong key passes the padding
/// check one time in 256, but never this.
fn decrypt_with(key: &[u8; 16], data: &[u8], host: Option<&str>) -> Option<String> {
    use sha2::{Digest, Sha256};
    let mut buffer = data.to_vec();
    let plain = cbc::Decryptor::<aes::Aes128>::new(key.into(), &[b' '; 16].into())
        .decrypt_padded::<Pkcs7>(&mut buffer)
        .ok()?;
    let plain = match host {
        Some(host) => {
            let (hash, rest) = plain.split_at_checked(32)?;
            (hash == Sha256::digest(host.as_bytes()).as_slice()).then_some(rest)?
        }
        None => plain,
    };
    String::from_utf8(plain.to_vec()).ok()
}

/// Every Chromium key in the keyring, the likeliest first: the one
/// labelled for this browser, then those an app filed under its name,
/// then the rest. Chromium, Helium and Electron apps all use the label
/// "Chromium Safe Storage", so the label alone cannot tell them apart.
fn keyring_passwords(keyring: &str) -> Result<Vec<Vec<u8>>, String> {
    use secret_service::{blocking::SecretService, EncryptionType};
    let unavailable = |error: secret_service::Error| format!("the keyring is unavailable: {error}");
    let service = SecretService::connect(EncryptionType::Dh).map_err(unavailable)?;
    let label = format!("{keyring} Safe Storage");
    let application = keyring.to_lowercase();
    let mut found = Vec::new();
    for collection in service.get_all_collections().map_err(unavailable)? {
        for item in collection.get_all_items().map_err(unavailable)? {
            let Ok(attributes) = item.get_attributes() else {
                continue;
            };
            let item_label = item.get_label().unwrap_or_default();
            let chromium = attributes
                .get("xdg:schema")
                .is_some_and(|schema| schema.starts_with("chrome_libsecret_os_crypt_password"))
                || item_label.ends_with(" Safe Storage");
            if !chromium {
                continue;
            }
            let rank = if item_label == label {
                0
            } else if attributes.get("application") == Some(&application) {
                1
            } else {
                2
            };
            if item.is_locked().unwrap_or(true) {
                item.unlock().map_err(unavailable)?;
            }
            if let Ok(secret) = item.get_secret() {
                found.push((rank, secret));
            }
        }
    }
    found.sort_by_key(|(rank, _)| *rank);
    let mut passwords: Vec<Vec<u8>> = Vec::new();
    for (_, secret) in found {
        if !passwords.contains(&secret) {
            passwords.push(secret);
        }
    }
    if passwords.is_empty() {
        return Err(format!("\"{label}\" is not in the keyring"));
    }
    Ok(passwords)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decrypts_chromium_values() {
        use aes::cipher::BlockModeEncrypt;
        let key = derive(b"peanuts");
        let encrypt = |plain: &[u8]| {
            let mut buffer = vec![0u8; plain.len() + 16];
            buffer[..plain.len()].copy_from_slice(plain);
            cbc::Encryptor::<aes::Aes128>::new(&key.into(), &[b' '; 16].into())
                .encrypt_padded::<Pkcs7>(&mut buffer, plain.len())
                .unwrap()
                .to_vec()
        };
        assert_eq!(
            decrypt_with(&key, &encrypt(b"abc/def"), None).as_deref(),
            Some("abc/def")
        );
        use sha2::{Digest, Sha256};
        let hash = Sha256::digest(b".youtube.com");
        let hashed = encrypt(&[hash.as_slice(), b"abc/def"].concat());
        assert_eq!(
            decrypt_with(&key, &hashed, Some(".youtube.com")).as_deref(),
            Some("abc/def")
        );
        // The hash belongs to another domain, as it would after decrypting
        // with a key that only happens to pass the padding check.
        assert_eq!(decrypt_with(&key, &hashed, Some("music.youtube.com")), None);
        assert_eq!(decrypt_with(&derive(b"x"), &encrypt(b"abc"), None), None);
    }

    #[test]
    fn names_chromium_browsers_by_their_folder() {
        let table: Vec<_> = [
            "/c/google-chrome",
            "/c/BraveSoftware/Brave-Browser",
            "/c/net.imput.helium",
            "/c/ungoogled-chromium",
        ]
        .iter()
        .map(|dir| format!("{dir} -> {:?}", identify(Path::new(dir))))
        .collect();
        insta::assert_snapshot!(table.join("\n"));
    }
}

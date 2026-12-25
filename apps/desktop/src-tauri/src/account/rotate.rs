//! Keeping a sign-in window session alive.
//!
//! Google rotates `__Secure-1PSIDTS` in a signed-in browser every few minutes,
//! and after a while stops accepting a copy that was never rotated. A session
//! from the sign-in window has no browser left to do that, so the app does it:
//! the same request a browser's accounts frame sends, whose answer sets the
//! new cookies. Never for an imported session: the browser rotates that one,
//! and two holders rotating one session invalidate each other's copy.
//!
//! The endpoint is undocumented: it is what youtube.com's accounts frame
//! posts. It answers 429 when asked again too soon, and a session just signed
//! in counts. Each answer is logged by status and cookie names, never values.
//! (`accounts.google.com/RotateCookies`, which clients of Google's other web
//! apps use, answers a youtube.com session with 401.)

use std::{sync::OnceLock, time::Duration};

use reqwest::header::{CONTENT_TYPE, COOKIE, ORIGIN, SET_COOKIE};
use tauri::webview::{cookie::time::OffsetDateTime, Cookie};

const URL: &str = "https://accounts.youtube.com/RotateCookies";
const BODY: &str = r#"[000,"-0000000000000000000"]"#;
const ROTATED: &str = "__Secure-1PSIDTS";

/// The cookie header with the rotated cookies in, or None if Google did not
/// rotate it.
#[tracing::instrument(skip_all)]
pub async fn rotate(cookie: &str) -> Result<Option<String>, String> {
    let response = client()
        .post(URL)
        .header(CONTENT_TYPE, "application/json")
        .header(ORIGIN, "https://accounts.youtube.com")
        .header(COOKIE, cookie)
        .body(BODY)
        .send()
        .await
        .map_err(|error| format!("could not rotate the session: {error}"))?;
    let set: Vec<Cookie> = response
        .headers()
        .get_all(SET_COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .filter_map(|header| Cookie::parse(header).ok())
        .collect();
    // Names and domains only: `describe` never includes a value.
    tracing::info!(
        status = response.status().as_u16(),
        "rotating the session: set {}",
        set.iter().map(describe).collect::<Vec<_>>().join(" ")
    );
    if !set.iter().any(|c| c.name() == ROTATED && !deletes(c)) {
        return Ok(None);
    }
    Ok(Some(merge(cookie, &set)))
}

/// Its own client, not the engine's: that one keeps a cookie jar, which must
/// not pick up the signed-in cookies this answer sets.
#[expect(clippy::disallowed_methods, reason = "the answer is only headers")]
fn client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("a client with a timeout and no redirects")
    })
}

/// Whether a `Set-Cookie` header deletes the cookie: no value, or a lifetime
/// already over. `Max-Age` wins over `Expires` when a header has both.
fn deletes(cookie: &Cookie) -> bool {
    if cookie.value().is_empty() {
        return true;
    }
    if let Some(age) = cookie.max_age() {
        return !age.is_positive();
    }
    cookie
        .expires_datetime()
        .is_some_and(|expires| expires <= OffsetDateTime::now_utc())
}

fn describe(cookie: &Cookie) -> String {
    let domain = cookie.domain().unwrap_or("host");
    let deleted = if deletes(cookie) { " (deleted)" } else { "" };
    format!("{}@{domain}{deleted}", cookie.name())
}

/// Replaces the cookies the answer set and appends new ones. Deletions are
/// left alone: dropping a cookie from the session is not worth the risk.
fn merge(cookie: &str, set: &[Cookie]) -> String {
    let mut jar: Vec<(String, String)> = cookie
        .split(';')
        .filter_map(|pair| pair.trim().split_once('='))
        .map(|(name, value)| (name.to_string(), value.to_string()))
        .collect();
    for fresh in set.iter().filter(|cookie| !deletes(cookie)) {
        let value = fresh.value().to_string();
        match jar.iter_mut().find(|(name, _)| name == fresh.name()) {
            Some(entry) => entry.1 = value,
            None => jar.push((fresh.name().to_string(), value)),
        }
    }
    jar.iter()
        .map(|(name, value)| format!("{name}={value}"))
        .collect::<Vec<_>>()
        .join("; ")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn set(header: &str) -> Cookie<'_> {
        Cookie::parse(header).unwrap()
    }

    #[test]
    fn describes_a_cookie_by_name_and_domain() {
        let cookie = set(
            "__Secure-1PSIDTS=new; Domain=.youtube.com; Path=/; Secure; HttpOnly; Max-Age=31536000",
        );
        assert_eq!(describe(&cookie), "__Secure-1PSIDTS@youtube.com");
        assert_eq!(describe(&set("SIDCC=x; Max-Age=0")), "SIDCC@host (deleted)");
    }

    #[test]
    fn a_lifetime_already_over_is_a_deletion() {
        let table: Vec<_> = [
            "SIDCC=",
            "SIDCC=x",
            "SIDCC=1970; Path=/",
            "SIDCC=x; Max-Age=60",
            "SIDCC=x; Max-Age=0",
            "SIDCC=x; Max-Age=-1",
            "SIDCC=x; Expires=Thu, 01 Jan 1970 00:00:00 GMT",
            "SIDCC=x; Expires=Wed, 01 Jan 2025 00:00:00 GMT",
            "SIDCC=x; Expires=Fri, 31 Dec 9999 23:59:59 GMT",
            // How Google expires a session's cookies.
            "SID=EXPIRED; Expires=Mon, 01-Jan-1990 00:00:00 GMT",
            "SIDCC=x; Max-Age=0; Expires=Fri, 31 Dec 9999 23:59:59 GMT",
            "SIDCC=x; Max-Age=60; Expires=Thu, 01 Jan 1970 00:00:00 GMT",
        ]
        .iter()
        .map(|header| {
            let fate = if deletes(&set(header)) {
                "deleted"
            } else {
                "kept"
            };
            format!("{header} -> {fate}")
        })
        .collect();
        insta::assert_snapshot!(table.join("\n"));
    }

    #[test]
    fn merging_replaces_and_appends_but_never_deletes() {
        let set = [
            set("__Secure-1PSIDTS=new"),
            set("SIDCC=fresh"),
            set("SID=EXPIRED; Expires=Mon, 01-Jan-1990 00:00:00 GMT"),
        ];
        assert_eq!(
            merge("SID=a; __Secure-1PSIDTS=old", &set),
            "SID=a; __Secure-1PSIDTS=new; SIDCC=fresh"
        );
    }
}

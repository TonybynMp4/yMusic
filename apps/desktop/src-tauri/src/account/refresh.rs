//! Getting a fresher copy of a session YouTube has stopped accepting, or is
//! about to. See `docs/sign-in.md`.

use super::{import, rotate, Account, Session};

impl Account {
    /// A fresher copy of the session, once YouTube has stopped accepting
    /// `stale`, the cookie the engine had. A rotation can land while a request
    /// with the old copy is out, so a session saved since is the answer.
    /// Otherwise an imported session is read again from its browser, which
    /// rotates the session it shares with us, so its copy is the live one, and
    /// a sign-in window session is rotated here. None when nothing gives
    /// anything newer.
    pub async fn refresh(&self, stale: &str) -> Result<Option<String>, String> {
        let Some(session) = self.session() else {
            return Ok(None);
        };
        if session.cookie != stale {
            return Ok(Some(session.cookie));
        }
        let Some(id) = session.browser.clone() else {
            return self.rotated(session).await;
        };
        let fresh = import::import(id).await?;
        if fresh == stale {
            return Ok(None);
        }
        Ok(self.renew(session, fresh))
    }

    /// Rotates a sign-in window session, which the app has to keep alive
    /// itself. None for an imported session, which its browser keeps alive, or
    /// when the rotation did not take.
    pub async fn rotate(&self) -> Result<Option<String>, String> {
        match self.session() {
            Some(session) if session.browser.is_none() => self.rotated(session).await,
            _ => Ok(None),
        }
    }

    async fn rotated(&self, session: Session) -> Result<Option<String>, String> {
        let fresh = rotate::rotate(&session.cookie).await?;
        Ok(fresh.and_then(|fresh| self.renew(session, fresh)))
    }

    /// Saves `session` with the cookie `fresh`, and returns it. None when the
    /// user signed out or in again while it was being fetched: a rotation is a
    /// request, and reading a browser can wait on a keyring prompt.
    fn renew(&self, session: Session, fresh: String) -> Option<String> {
        let stale = session.cookie.clone();
        let renewed = Session {
            cookie: fresh.clone(),
            ..session
        };
        self.replace(&stale, renewed).then_some(fresh)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::account::MemoryKeys;
    use tauri::async_runtime::block_on;

    fn account(name: &str) -> Account {
        let dir =
            std::env::temp_dir().join(format!("ymusic-refresh-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        Account::open(dir.join("account.bin"), MemoryKeys::default())
    }

    fn session(cookie: &str, browser: Option<&str>) -> Session {
        Session {
            cookie: cookie.into(),
            browser: browser.map(Into::into),
            device: Vec::new(),
        }
    }

    #[test]
    fn a_session_saved_since_the_stale_one_is_the_answer() {
        let account = account("moved-on");
        account.save(session("SAPISID=new", None));
        assert_eq!(
            block_on(account.refresh("SAPISID=old")),
            Ok(Some("SAPISID=new".into()))
        );
    }

    #[test]
    fn nothing_to_refresh_or_rotate_when_signed_out() {
        let account = account("signed-out");
        assert_eq!(block_on(account.refresh("SAPISID=old")), Ok(None));
        assert_eq!(block_on(account.rotate()), Ok(None));
    }

    #[test]
    fn an_imported_session_is_left_to_its_browser_to_rotate() {
        let account = account("imported");
        account.save(session("SAPISID=x", Some("/gone/cookies.sqlite")));
        assert_eq!(block_on(account.rotate()), Ok(None));
        assert_eq!(account.cookie().as_deref(), Some("SAPISID=x"));
    }

    #[test]
    fn renewing_keeps_the_browser_and_gives_up_after_a_sign_out() {
        let account = account("renew");
        let imported = session("SAPISID=x", Some("/b/cookies.sqlite"));
        account.save(imported.clone());
        assert_eq!(
            account.renew(imported.clone(), "SAPISID=y".into()),
            Some("SAPISID=y".into())
        );
        assert_eq!(
            account.session(),
            Some(session("SAPISID=y", Some("/b/cookies.sqlite")))
        );

        account.clear().unwrap();
        let current = session("SAPISID=y", Some("/b/cookies.sqlite"));
        assert_eq!(account.renew(current, "SAPISID=z".into()), None);
        assert_eq!(account.cookie(), None);
    }
}

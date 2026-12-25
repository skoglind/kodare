//! The Jira token store, with a mock credential store and a canary token.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use kodare_lib::secrets::{Secret, Secrets, Store, TokenStatus};

const H: &str = "acme.atlassian.net";
const CANARY: &str = "CANARY-7f3a9c1e-token-must-never-appear";

#[derive(Default, Clone)]
struct Mock {
    /// By host.
    tokens: Arc<Mutex<HashMap<String, String>>>,
    broken: bool,
}

impl Mock {
    fn token(&self, host: &str) -> Option<String> {
        self.tokens.lock().unwrap().get(host).cloned()
    }
}

impl Store for Mock {
    fn get(&self, host: &str) -> Result<Option<Secret>, String> {
        if self.broken {
            return Err("the system's credential store (Secret Service) is not available".into());
        }
        Ok(self.token(host).map(Secret::new))
    }
    fn set(&self, host: &str, token: &str) -> Result<(), String> {
        if self.broken {
            return Err("the system's credential store (Secret Service) is not available".into());
        }
        let mut tokens = self.tokens.lock().unwrap();
        tokens.insert(host.to_owned(), token.to_owned());
        Ok(())
    }
    fn delete(&self, host: &str) -> Result<(), String> {
        self.tokens.lock().unwrap().remove(host);
        Ok(())
    }
}

fn secrets(mock: &Mock, env: Option<&'static str>) -> Secrets {
    Secrets::new(
        Box::new(mock.clone()),
        Box::new(move || env.map(str::to_owned)),
    )
}

#[test]
fn set_status_delete_and_the_token_never_shows() {
    let mock = Mock::default();
    let s = secrets(&mock, None);
    assert_eq!(s.status(Some(H)), TokenStatus::None);
    s.set(H, &format!("  {CANARY}\n")).unwrap();
    assert_eq!(s.status(Some(H)), TokenStatus::Keyring);
    assert_eq!(mock.token(H).as_deref(), Some(CANARY)); // trimmed
    let token = s.token(H).unwrap().unwrap();
    assert_eq!(token.expose(), CANARY);
    // Never in a debug print or a serialized status.
    assert!(!format!("{token:?}").contains(CANARY));
    assert!(!serde_json::to_string(&s.status(Some(H)))
        .unwrap()
        .contains(CANARY));
    s.delete(H).unwrap();
    assert_eq!(s.status(Some(H)), TokenStatus::None);
    s.delete(H).unwrap(); // twice is fine
}

#[test]
fn the_environment_is_the_fallback_and_never_stored() {
    let mock = Mock::default();
    let s = secrets(&mock, Some(CANARY));
    assert_eq!(s.status(Some(H)), TokenStatus::Env);
    assert_eq!(s.token(H).unwrap().unwrap().expose(), CANARY);
    assert_eq!(mock.token(H), None);
    // The credential store wins when it has one.
    s.set(H, "stored-token").unwrap();
    assert_eq!(s.status(Some(H)), TokenStatus::Keyring);
    assert_eq!(s.token(H).unwrap().unwrap().expose(), "stored-token");
}

#[test]
fn an_unavailable_store_says_so_and_never_echoes_the_token() {
    let broken = Mock {
        broken: true,
        ..Mock::default()
    };
    let s = secrets(&broken, None);
    match s.status(Some(H)) {
        TokenStatus::Unavailable { reason } => assert!(reason.contains("Secret Service")),
        other => panic!("{other:?}"),
    }
    let err = s.set(H, CANARY).unwrap_err();
    assert!(!err.contains(CANARY));
    // With an environment token the store's absence is no problem.
    let s = secrets(&broken, Some("from-env"));
    assert_eq!(s.status(Some(H)), TokenStatus::Env);
    assert_eq!(s.token(H).unwrap().unwrap().expose(), "from-env");
}

#[test]
fn the_environment_token_goes_only_where_allowed() {
    // Only to the global file's site, never to one a project's file names.
    let mock = Mock::default();
    let s = secrets(&mock, Some("from-env"));
    assert!(s.token_for(H, false).unwrap().is_none());
    assert_eq!(s.status_for(Some(H), false), TokenStatus::None);
    assert_eq!(s.token_for(H, true).unwrap().unwrap().expose(), "from-env");
    s.set(H, "stored-token").unwrap();
    assert_eq!(
        s.token_for(H, false).unwrap().unwrap().expose(),
        "stored-token"
    );
}

#[test]
fn the_token_is_kept_for_its_host() {
    // Another site never gets it; without a site only the environment counts.
    let mock = Mock::default();
    let s = secrets(&mock, None);
    s.set(H, "tok").unwrap();
    assert_eq!(s.token(H).unwrap().unwrap().expose(), "tok");
    assert!(s.token("other.atlassian.net").unwrap().is_none());
    assert_eq!(s.status(Some("other.atlassian.net")), TokenStatus::None);
    assert_eq!(s.status(None), TokenStatus::None);
}

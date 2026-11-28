//! T-M11-01 — the Jira token store with a mock credential store and a canary token (AC-M11-01..03).

use std::sync::{Arc, Mutex};

use kodare_lib::secrets::{Secret, Secrets, Store, TokenStatus};

const H: &str = "acme.atlassian.net";
const CANARY: &str = "CANARY-7f3a9c1e-token-must-never-appear";

#[derive(Default, Clone)]
struct Mock {
    value: Arc<Mutex<Option<String>>>,
    hosts: Arc<Mutex<Vec<String>>>,
    broken: bool,
}

impl Store for Mock {
    fn get(&self, host: &str) -> Result<Option<Secret>, String> {
        let _ = host;
        if self.broken {
            return Err("the system's credential store (Secret Service) is not available".into());
        }
        Ok(self.value.lock().unwrap().clone().map(Secret::new))
    }
    fn set(&self, host: &str, token: &str) -> Result<(), String> {
        self.hosts.lock().unwrap().push(host.to_owned());
        if self.broken {
            return Err("the system's credential store (Secret Service) is not available".into());
        }
        *self.value.lock().unwrap() = Some(token.to_owned());
        Ok(())
    }
    fn delete(&self, _host: &str) -> Result<(), String> {
        *self.value.lock().unwrap() = None;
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
    assert_eq!(mock.value.lock().unwrap().as_deref(), Some(CANARY)); // trimmed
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
    assert!(mock.value.lock().unwrap().is_none());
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
    // D-111: only to the global file's site, never to one a project's file names.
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
fn only_plausible_tokens_are_stored() {
    let mock = Mock::default();
    let s = secrets(&mock, None);
    for bad in ["", "   ", "a\nb", &"x".repeat(5000)] {
        let err = s.set(H, bad).unwrap_err();
        assert!(!err.contains(bad.trim()) || bad.trim().is_empty(), "{err}");
    }
    assert!(mock.value.lock().unwrap().is_none());
}

#[test]
fn the_token_is_kept_for_its_host() {
    // F-M11-S-02: another site never gets it; without a site only the environment counts.
    let mock = Mock::default();
    let s = secrets(&mock, None);
    s.set(H, "tok").unwrap();
    assert_eq!(mock.hosts.lock().unwrap().as_slice(), [H]);
    assert_eq!(s.status(None), TokenStatus::None);
}

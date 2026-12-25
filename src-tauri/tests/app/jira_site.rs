//! A Jira site named only by a project's own files is used only after the user confirmed it for
//! that project (UUID and canonical root): before that no request leaves, and no token is stored,
//! read or deleted for it.

use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use kodare_core::platform::os::Canonical;
use kodare_lib::error::AppError;
use kodare_lib::jira::JiraAnswer;
use kodare_lib::jira_site::{self, status_of, token_delete_at, token_set_at, Site};
use kodare_lib::secrets::{Secret, Secrets, Store, TokenStatus};

/// A credential store that records every call.
#[derive(Default, Clone)]
struct Mock {
    tokens: Arc<Mutex<Vec<(String, String)>>>,
    calls: Arc<Mutex<Vec<String>>>,
}

impl Store for Mock {
    fn get(&self, host: &str) -> Result<Option<Secret>, String> {
        self.calls.lock().unwrap().push(format!("get {host}"));
        Ok(self
            .tokens
            .lock()
            .unwrap()
            .iter()
            .find(|(h, _)| h == host)
            .map(|(_, t)| Secret::new(t.clone())))
    }
    fn set(&self, host: &str, token: &str) -> Result<(), String> {
        self.calls.lock().unwrap().push(format!("set {host}"));
        self.tokens
            .lock()
            .unwrap()
            .push((host.to_owned(), token.to_owned()));
        Ok(())
    }
    fn delete(&self, host: &str) -> Result<(), String> {
        self.calls.lock().unwrap().push(format!("delete {host}"));
        self.tokens.lock().unwrap().retain(|(h, _)| h != host);
        Ok(())
    }
}

/// A TCP listener on 127.0.0.1 that counts connections and drops each at once (a TLS handshake then fails fast).
fn listener() -> (u16, Arc<AtomicUsize>) {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = l.local_addr().unwrap().port();
    let count = Arc::new(AtomicUsize::new(0));
    let c = Arc::clone(&count);
    std::thread::spawn(move || {
        for s in l.incoming() {
            c.fetch_add(1, Ordering::SeqCst);
            drop(s);
        }
    });
    (port, count)
}

fn write_settings(path: &Path, url: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(
        path,
        serde_json::json!({ "jira": { "url": url, "email": "me@example.com" } }).to_string(),
    )
    .unwrap();
}

struct World {
    _dirs: Vec<tempfile::TempDir>,
    config: PathBuf,
    root: PathBuf,
    other_root: PathBuf,
    id: uuid::Uuid,
}

/// A global file naming `global.example`, and two project roots whose files name `project_url`.
fn world(project_url: &str) -> World {
    let config = tempfile::tempdir().unwrap();
    let a = tempfile::tempdir().unwrap();
    let b = tempfile::tempdir().unwrap();
    write_settings(
        &config.path().join("settings.json"),
        "https://global.example",
    );
    for d in [&a, &b] {
        write_settings(&d.path().join(".kodare/settings.json"), project_url);
    }
    World {
        config: config.path().to_owned(),
        root: a.path().canonical().unwrap(),
        other_root: b.path().canonical().unwrap(),
        id: uuid::Uuid::new_v4(),
        _dirs: vec![config, a, b],
    }
}

impl World {
    fn site(&self) -> Site {
        jira_site::site_at(Some(&self.config), Some((&self.id, &self.root)))
    }
}

fn block<T>(f: impl std::future::Future<Output = T>) -> T {
    tauri::async_runtime::block_on(f)
}

fn secrets_with(mock: &Mock, env: Option<&'static str>) -> Secrets {
    Secrets::new(
        Box::new(mock.clone()),
        Box::new(move || env.map(str::to_owned)),
    )
}

#[test]
fn an_unconfirmed_project_site_sends_nothing_and_stores_no_token() {
    let (port, connections) = listener();
    let w = world(&format!("https://127.0.0.1:{port}"));
    let mock = Mock::default();
    // Even with an environment token and a stored token for the host: nothing is read or sent.
    mock.tokens
        .lock()
        .unwrap()
        .push(("127.0.0.1".into(), "stored".into()));
    let s = secrets_with(&mock, Some("from-env"));
    let site = w.site();
    assert!(site.unconfirmed);
    assert_eq!(
        site.unconfirmed_host(),
        Some(format!("https://127.0.0.1:{port}").as_str())
    );
    let host = || format!("https://127.0.0.1:{port}");

    assert_eq!(
        block(kodare_lib::jira::search_with(&site, &s)),
        JiraAnswer::Unconfirmed { host: host() }
    );
    assert_eq!(
        block(kodare_lib::jira::test_with(&site, &s)),
        JiraAnswer::Unconfirmed { host: host() }
    );
    assert_eq!(
        block(kodare_lib::jira::comment_with(&site, &s, "ABC-1", "Hi")),
        JiraAnswer::Unconfirmed { host: host() }
    );
    assert_eq!(
        status_of(&s, &site),
        TokenStatus::Unconfirmed { host: host() }
    );
    assert!(matches!(
        token_set_at(&s, &site, "127.0.0.1", "tok"),
        Err(AppError::Invalid(_))
    ));
    assert!(matches!(
        token_delete_at(&s, &site),
        Err(AppError::Invalid(_))
    ));
    assert_eq!(connections.load(Ordering::SeqCst), 0, "no request left");
    assert!(
        mock.calls.lock().unwrap().is_empty(),
        "the credential store was not asked: {:?}",
        mock.calls.lock().unwrap()
    );
}

#[test]
fn a_confirmed_site_is_used_and_the_confirmation_is_per_project_root_and_host() {
    let (port, connections) = listener();
    let w = world(&format!("https://127.0.0.1:{port}"));
    let mock = Mock::default();
    let s = secrets_with(&mock, Some("from-env"));

    // A host other than the one resolved now is not confirmed (the file changed since it was shown).
    assert!(matches!(
        jira_site::confirm_at(Some(&w.config), (&w.id, &w.root), "https://evil.example"),
        Err(AppError::Changed(_))
    ));
    assert!(w.site().unconfirmed);

    let site = jira_site::confirm_at(
        Some(&w.config),
        (&w.id, &w.root),
        &format!("https://127.0.0.1:{port}"),
    )
    .unwrap();
    assert!(!site.unconfirmed);
    assert_eq!(w.site(), site, "kept in Kodare's file");
    assert!(w.config.join(jira_site::TRUST_FILE).is_file());
    // The environment's token is still only for the global file's site.
    assert!(!site.env_ok);
    assert_eq!(status_of(&s, &site), TokenStatus::None);

    // A token for another host than the one resolved now is refused.
    assert!(matches!(
        token_set_at(&s, &site, "global.example", "tok"),
        Err(AppError::Changed(_))
    ));
    assert!(mock.tokens.lock().unwrap().is_empty());
    assert_eq!(
        token_set_at(&s, &site, "127.0.0.1", "tok").unwrap(),
        TokenStatus::Keyring
    );
    // Now a request goes to the site (the listener drops it: the TLS handshake fails, Jira is "offline").
    let r = block(kodare_lib::jira::search_with(&site, &s));
    assert!(matches!(r, JiraAnswer::Failed { .. }), "{r:?}");
    assert!(connections.load(Ordering::SeqCst) >= 1, "the request left");

    // Another project (UUID) at the same root, the same UUID at another root: not confirmed.
    let other_id = uuid::Uuid::new_v4();
    assert!(jira_site::site_at(Some(&w.config), Some((&other_id, &w.root))).unconfirmed);
    assert!(jira_site::site_at(Some(&w.config), Some((&w.id, &w.other_root))).unconfirmed);
    // Another host in the same project's file: not confirmed.
    write_settings(
        &w.root.join(".kodare/settings.json"),
        "https://other.example",
    );
    let site = w.site();
    assert_eq!(site.unconfirmed_host(), Some("https://other.example"));
    // The site the user saw is no longer the one resolved: the token is not stored.
    assert!(matches!(
        token_set_at(&s, &site, "127.0.0.1", "tok2"),
        Err(AppError::Changed(_))
    ));
}

/// The global host on another port or under another path is another site: asked about, without the
/// environment token. A confirmation stored as a host alone, by an earlier version, means
/// `https://host`.
#[test]
fn the_port_and_the_path_are_part_of_the_site() {
    let w = world("https://global.example:8443/x");
    let site = w.site();
    assert!(
        site.unconfirmed,
        "another port and path is not the global site"
    );
    assert!(!site.env_ok);
    assert_eq!(site.host.as_deref(), Some("global.example"));
    assert_eq!(
        site.unconfirmed_host(),
        Some("https://global.example:8443/x")
    );
    for same in ["https://global.example:443/", "https://GLOBAL.example"] {
        write_settings(&w.root.join(".kodare/settings.json"), same);
        assert!(!w.site().unconfirmed && w.site().env_ok, "{same}");
    }
    // Written as a host alone: https, port 443, no path.
    std::fs::write(
        w.config.join(jira_site::TRUST_FILE),
        serde_json::json!({"version": 1, "sites": [{
            "projectId": w.id, "root": w.root, "host": "old.example"
        }]})
        .to_string(),
    )
    .unwrap();
    for (url, asked) in [
        ("https://old.example", false),
        ("https://old.example:8443", true),
        ("https://old.example/x", true),
    ] {
        write_settings(&w.root.join(".kodare/settings.json"), url);
        assert_eq!(w.site().unconfirmed, asked, "{url}");
    }
}

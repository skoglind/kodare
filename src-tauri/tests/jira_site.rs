//! T-SAFE-06 (J4, RV-01) — a Jira site named only by a project's `.kodare/settings.json` is used after the user
//! confirmed it for that project (UUID and canonical root) only: before that no request leaves, no token is stored,
//! read or deleted for it, and a token is stored only for the host the user saw.

use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use kodare_core::platform::os::Canonical;
use kodare_lib::error::AppError;
use kodare_lib::jira::{CommentResult, SearchResult, TestResult};
use kodare_lib::jira_site::{self, Site};
use kodare_lib::secrets::{self, Secret, Secrets, Store, TokenStatus};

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
    assert_eq!(site.unconfirmed_host(), Some("127.0.0.1"));
    let host = || "127.0.0.1".to_owned();

    assert_eq!(
        block(kodare_lib::jira::search_with(&site, &s)),
        SearchResult::Unconfirmed { host: host() }
    );
    assert_eq!(
        block(kodare_lib::jira::test_with(&site, &s)),
        TestResult::Unconfirmed { host: host() }
    );
    assert_eq!(
        block(kodare_lib::jira::comment_with(&site, &s, "ABC-1", "Hi")),
        CommentResult::Unconfirmed { host: host() }
    );
    assert_eq!(
        secrets::status_of(&s, &site),
        TokenStatus::Unconfirmed { host: host() }
    );
    assert!(matches!(
        secrets::token_set_at(&s, &site, "127.0.0.1", "tok"),
        Err(AppError::Invalid(_))
    ));
    assert!(matches!(
        secrets::token_delete_at(&s, &site),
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
        jira_site::confirm_at(Some(&w.config), (&w.id, &w.root), "evil.example"),
        Err(AppError::Changed(_))
    ));
    assert!(w.site().unconfirmed);

    let site = jira_site::confirm_at(Some(&w.config), (&w.id, &w.root), "127.0.0.1").unwrap();
    assert!(!site.unconfirmed);
    assert_eq!(w.site(), site, "kept in Kodare's file");
    assert!(w.config.join(jira_site::TRUST_FILE).is_file());
    // The environment's token is still only for the global file's site (D-111).
    assert!(!site.env_ok);
    assert_eq!(secrets::status_of(&s, &site), TokenStatus::None);

    // A token for another host than the one resolved now is refused (TOCTOU).
    assert!(matches!(
        secrets::token_set_at(&s, &site, "global.example", "tok"),
        Err(AppError::Changed(_))
    ));
    assert!(mock.tokens.lock().unwrap().is_empty());
    assert_eq!(
        secrets::token_set_at(&s, &site, "127.0.0.1", "tok").unwrap(),
        TokenStatus::Keyring
    );
    // Now a request goes to the site (the listener drops it: the TLS handshake fails, Jira is "offline").
    let r = block(kodare_lib::jira::search_with(&site, &s));
    assert!(matches!(r, SearchResult::Failed { .. }), "{r:?}");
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
    assert_eq!(site.unconfirmed_host(), Some("other.example"));
    // The site the user saw is no longer the one resolved: the token is not stored.
    assert!(matches!(
        secrets::token_set_at(&s, &site, "127.0.0.1", "tok2"),
        Err(AppError::Changed(_))
    ));
}

#[test]
fn the_global_site_and_the_same_host_in_a_project_need_no_confirmation() {
    let w = world("https://global.example/");
    let site = w.site();
    assert!(!site.unconfirmed);
    assert!(site.env_ok);
    // No project file: the global site.
    let none = tempfile::tempdir().unwrap();
    let root = none.path().canonical().unwrap();
    let site = jira_site::site_at(Some(&w.config), Some((&w.id, &root)));
    assert_eq!(site.host.as_deref(), Some("global.example"));
    assert!(!site.unconfirmed);
    // Without a project.
    assert!(!jira_site::site_at(Some(&w.config), None).unconfirmed);
}

#[test]
fn a_site_typed_in_settings_counts_as_confirmed() {
    let w = world("https://brought.example");
    let key = (&w.id, w.root.as_path());
    let before = jira_site::project_host(&w.root);
    assert_eq!(before.as_deref(), Some("brought.example"));
    // Saving the form with the site the file brought confirms nothing.
    let same = vec![(
        "jira.url".to_owned(),
        serde_json::json!("https://brought.example"),
    )];
    jira_site::confirm_typed(Some(&w.config), key, before.as_deref(), &same).unwrap();
    assert!(w.site().unconfirmed);
    // A site the user typed is confirmed in the same step.
    write_settings(
        &w.root.join(".kodare/settings.json"),
        "https://typed.example",
    );
    let typed = vec![(
        "jira.url".to_owned(),
        serde_json::json!("https://typed.example"),
    )];
    jira_site::confirm_typed(Some(&w.config), key, before.as_deref(), &typed).unwrap();
    let site = w.site();
    assert_eq!(site.host.as_deref(), Some("typed.example"));
    assert!(!site.unconfirmed);
}

/// D-135 (T-TRUST-01): a trusted project's file site is accepted without its own confirmation; bound to the UUID and
/// the root; revoking brings the question back unless the host was confirmed for the project before.
#[test]
fn a_trusted_project_needs_no_site_confirmation_and_old_confirmations_still_count() {
    use kodare_lib::project_trust;
    let w = world("https://brought.example");
    assert!(w.site().unconfirmed);
    project_trust::set(&w.config, &w.id, &w.root, true).unwrap();
    let site = w.site();
    assert!(!site.unconfirmed);
    assert_eq!(site.host.as_deref(), Some("brought.example"));
    // The environment's token is still only for the global file's site (D-111).
    assert!(!site.env_ok);
    // Not for the same UUID at another root, nor another UUID at this root.
    assert!(jira_site::site_at(Some(&w.config), Some((&w.id, &w.other_root))).unconfirmed);
    let other = uuid::Uuid::new_v4();
    assert!(jira_site::site_at(Some(&w.config), Some((&other, &w.root))).unconfirmed);
    // Trust does not write a site confirmation of its own.
    assert!(!w.config.join(jira_site::TRUST_FILE).exists());
    project_trust::set(&w.config, &w.id, &w.root, false).unwrap();
    assert!(w.site().unconfirmed);
    // A host confirmed before keeps counting for the untrusted project.
    jira_site::confirm(&w.config, &w.id, &w.root, "brought.example").unwrap();
    assert!(!w.site().unconfirmed);
    assert!(!project_trust::is_trusted(Some(&w.config), &w.id, &w.root));
}

/// F-M11-R-08 (TASK-000060): a `jira.url` or `jira.email` the settings reader refused is named as refused, with the
/// reader's notice, not as missing, in the widget's search and in Test connection; a project file's refused site with
/// the global file's site in effect is not reported (the global one is used).
#[test]
fn a_refused_site_or_email_is_named_as_refused_not_missing() {
    let config = tempfile::tempdir().unwrap();
    let project = tempfile::tempdir().unwrap();
    std::fs::write(
        config.path().join("settings.json"),
        serde_json::json!({ "jira": { "url": "http://jira.example", "email": "nobody" } })
            .to_string(),
    )
    .unwrap();
    let mock = Mock::default();
    let s = secrets_with(&mock, None);
    let site = jira_site::site_at(Some(config.path()), None);
    assert_eq!(site.settings.url, None);
    let keys: Vec<&str> = site.refused.iter().map(|r| r.key.as_str()).collect();
    assert_eq!(keys, ["jira.url", "jira.email"]);
    assert!(
        site.refused[0]
            .reason
            .contains("jira.url must be an https:// address"),
        "{:?}",
        site.refused
    );
    assert!(site.refused[1]
        .reason
        .contains("jira.email must be an e-mail address"));
    // Named as refused; only the token (no site to look it up for) is missing.
    let want_missing = vec!["the API token".to_owned()];
    match block(kodare_lib::jira::test_with(&site, &s)) {
        TestResult::NotConfigured { missing, refused } => {
            assert_eq!(missing, want_missing);
            assert_eq!(refused, site.refused);
        }
        other => panic!("{other:?}"),
    }
    match block(kodare_lib::jira::search_with(&site, &s)) {
        SearchResult::NotConfigured { missing, refused } => {
            assert_eq!(missing, want_missing);
            assert_eq!(refused, site.refused);
        }
        other => panic!("{other:?}"),
    }
    // A valid global site, a refused one in the project's file: the global one is in effect, nothing refused.
    write_settings(
        &config.path().join("settings.json"),
        "https://global.example",
    );
    write_settings(
        &project.path().join(".kodare/settings.json"),
        "ftp://project.example",
    );
    let id = uuid::Uuid::new_v4();
    let root = project.path().canonical().unwrap();
    let site = jira_site::site_at(Some(config.path()), Some((&id, &root)));
    assert_eq!(site.host.as_deref(), Some("global.example"));
    assert!(site.refused.is_empty(), "{:?}", site.refused);
    // A file without any Jira site: missing, not refused.
    std::fs::write(config.path().join("settings.json"), "{}").unwrap();
    let site = jira_site::site_at(Some(config.path()), None);
    assert!(site.refused.is_empty());
    match block(kodare_lib::jira::test_with(&site, &s)) {
        TestResult::NotConfigured { missing, refused } => {
            assert_eq!(missing, ["jira.url", "jira.email", "the API token"]);
            assert!(refused.is_empty());
        }
        other => panic!("{other:?}"),
    }
}

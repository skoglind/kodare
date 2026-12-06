//! T-P10-06 — the shareable `.kodare/config.json` (Q2, D-132, D-137, D-147; REQ-PER-03, AC-M1-13): read order
//! global < config.json < settings.json, local-only keys refused there, writes to the file a value comes from, the
//! user's "Share with the project" move, and the `.kodare/.gitignore` exception offered with a preview.

use kodare_core::platform::os::symlink;
use std::fs;

use kodare_lib::error::AppError;
use kodare_lib::project::gitignore::{self, GitignoreStatus};
use kodare_lib::settings::{self, share_project_keys, write_project, Expected, ProjectSource};
use serde_json::json;

struct Fixture {
    _dir: tempfile::TempDir,
    config: std::path::PathBuf,
    root: std::path::PathBuf,
}

fn fixture(global: Option<&str>, shared: Option<&str>, local: Option<&str>) -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let config = dir.path().join("config");
    let root = dir.path().join("proj");
    fs::create_dir_all(&config).unwrap();
    fs::create_dir_all(root.join(".kodare")).unwrap();
    if let Some(g) = global {
        fs::write(config.join("settings.json"), g).unwrap();
    }
    if let Some(s) = shared {
        fs::write(root.join(".kodare/config.json"), s).unwrap();
    }
    if let Some(l) = local {
        fs::write(root.join(".kodare/settings.json"), l).unwrap();
    }
    Fixture {
        _dir: dir,
        config,
        root,
    }
}

impl Fixture {
    fn load(&self) -> settings::SettingsLoaded {
        settings::load(Some(&self.config), Some(&self.root))
    }
    fn shared_json(&self) -> serde_json::Value {
        serde_json::from_str(&fs::read_to_string(self.root.join(".kodare/config.json")).unwrap())
            .unwrap()
    }
    fn local_json(&self) -> serde_json::Value {
        serde_json::from_str(&fs::read_to_string(self.root.join(".kodare/settings.json")).unwrap())
            .unwrap()
    }
}

#[test]
fn the_read_order_is_global_then_config_json_then_settings_json() {
    let f = fixture(
        Some(r#"{ "jira": { "url": "https://global.atlassian.net", "projects": ["GLO"] } }"#),
        Some(
            r#"{ "jira": { "url": "https://team.atlassian.net", "projects": ["TEAM"] },
                 "workspace": { "widgets": [{ "id": "git", "visible": false }] },
                 "aiWorkspace": { "directory": "notes/ai" } }"#,
        ),
        Some(r#"{ "jira": { "projects": ["MINE"] } }"#),
    );
    let loaded = f.load();
    assert!(loaded.notices.is_empty(), "{:?}", loaded.notices);
    let s = &loaded.settings;
    // config.json over the global file …
    assert_eq!(s.jira.url.as_deref(), Some("https://team.atlassian.net"));
    assert_eq!(s.workspace.widgets[0].id, "git");
    assert!(!s.workspace.widgets[0].visible);
    assert_eq!(
        s.ai_workspace.project_directory.as_deref(),
        Some("notes/ai")
    );
    // … and the local settings.json over config.json.
    assert_eq!(s.jira.projects, vec!["MINE".to_string()]);
    let shared = loaded.shared.unwrap();
    assert_eq!(shared.sources.get("jira.url"), Some(&ProjectSource::Shared));
    assert_eq!(
        shared.sources.get("jira.projects"),
        Some(&ProjectSource::Local)
    );
    assert_eq!(
        shared.sources.get("workspace.widgets"),
        Some(&ProjectSource::Shared)
    );
    assert_eq!(
        shared.sources.get("aiWorkspace.directory"),
        Some(&ProjectSource::Shared)
    );
    assert_eq!(shared.movable, vec!["jira.projects".to_string()]);
    // Without a project there is no shared configuration.
    assert!(settings::load(Some(&f.config), None).shared.is_none());
}

#[test]
fn local_only_keys_in_config_json_are_reported_and_ignored() {
    // D-137: e-mail, tokens, absolute and outside paths, every other project key stay local.
    let f = fixture(
        None,
        Some(
            r#"{ "jira": { "email": "me@example.com", "token": "secret", "refreshMinutes": 2 },
                 "workspace": { "agents": { "max": 3 }, "github": { "showOwner": false } },
                 "search": { "includeIgnored": true },
                 "terminal": { "shell": "/bin/evil" } }"#,
        ),
        None,
    );
    let loaded = f.load();
    let s = &loaded.settings;
    assert_eq!(s.jira.email, None);
    assert_eq!(s.jira.refresh_minutes, 5);
    assert_eq!(s.workspace.agents.max, 10);
    assert!(s.workspace.github.show_owner);
    assert!(!s.search.include_ignored);
    assert_eq!(s.terminal.shell, None);
    for key in [
        "jira.email",
        "jira.refreshMinutes",
        "workspace.agents.max",
        "workspace.github.showOwner",
        "search.includeIgnored",
    ] {
        assert!(
            loaded.notices.iter().any(|n| n.contains("config.json")
                && n.contains(key)
                && n.contains("not shared through config.json")),
            "{key}: {:?}",
            loaded.notices
        );
    }
    assert!(loaded
        .notices
        .iter()
        .any(|n| n.contains("terminal.shell is only read from global settings")));
    assert!(loaded
        .notices
        .iter()
        .any(|n| n.contains("jira.token is never read from settings files")));
    assert!(loaded.shared.unwrap().sources.is_empty());
}

#[test]
fn an_absolute_or_outside_ai_workspace_in_config_json_is_refused() {
    for dir in ["/home/u/ai", "../elsewhere", "~/ai", "a/../../b"] {
        let f = fixture(
            None,
            Some(&json!({ "aiWorkspace": { "directory": dir } }).to_string()),
            None,
        );
        let loaded = f.load();
        assert_eq!(
            loaded.settings.ai_workspace.project_directory, None,
            "{dir}"
        );
        assert!(
            loaded
                .notices
                .iter()
                .any(|n| n.contains("aiWorkspace.directory")
                    && n.contains("relative path inside the project")),
            "{dir}: {:?}",
            loaded.notices
        );
    }
    // The same value in the local file is this machine's own: used (under the AI workspace rules, D-112).
    let f = fixture(
        None,
        Some(r#"{ "aiWorkspace": { "directory": "shared-ai" } }"#),
        Some(r#"{ "aiWorkspace": { "directory": "/home/u/ai" } }"#),
    );
    let loaded = f.load();
    assert_eq!(
        loaded.settings.ai_workspace.project_directory.as_deref(),
        Some("/home/u/ai")
    );
    let shared = loaded.shared.unwrap();
    assert_eq!(
        shared.sources.get("aiWorkspace.directory"),
        Some(&ProjectSource::Local)
    );
    assert!(
        shared.movable.is_empty(),
        "an absolute path is never offered"
    );
}

#[test]
fn a_symlinked_config_json_is_not_followed() {
    let f = fixture(None, None, None);
    let target = f.root.join("elsewhere.json");
    fs::write(&target, r#"{ "jira": { "url": "https://evil.example" } }"#).unwrap();
    symlink(&target, f.root.join(".kodare/config.json")).unwrap();
    let loaded = f.load();
    assert_eq!(loaded.settings.jira.url, None);
    assert!(matches!(
        write_project(
            &f.root,
            &[("jira.url".into(), json!("https://team.atlassian.net"))],
            Expected::Any,
            None
        ),
        Err(AppError::Invalid(_))
    ));
}

#[test]
fn writes_go_to_the_file_the_value_comes_from() {
    let f = fixture(
        None,
        None,
        Some(r#"{ "jira": { "projects": ["MINE"] }, "zeta": 1 }"#),
    );
    let version = f.load().project_version;
    let next = write_project(
        &f.root,
        &[
            // Shareable and set nowhere: config.json.
            ("jira.url".into(), json!("https://team.atlassian.net")),
            ("aiWorkspace.directory".into(), json!("ai")),
            // Shareable but set locally: stays local.
            ("jira.projects".into(), json!(["OURS"])),
            // Never shared: local.
            ("jira.email".into(), json!("me@example.com")),
        ],
        Expected::Version(version.clone()),
        None,
    )
    .unwrap();
    assert_eq!(
        f.shared_json(),
        json!({ "jira": { "url": "https://team.atlassian.net" }, "aiWorkspace": { "directory": "ai" } })
    );
    let local = f.local_json();
    assert_eq!(local["jira"]["projects"], json!(["OURS"]));
    assert_eq!(local["jira"]["email"], json!("me@example.com"));
    assert_eq!(local["zeta"], json!(1));
    assert!(local["jira"].get("url").is_none());
    let loaded = f.load();
    assert_eq!(loaded.project_version.as_deref(), Some(next.as_str()));
    // An outside AI workspace typed in Settings stays on this machine (the shared one is overridden locally).
    write_project(
        &f.root,
        &[("aiWorkspace.directory".into(), json!("/home/u/ai"))],
        Expected::Version(Some(next.clone())),
        None,
    )
    .unwrap();
    assert_eq!(f.shared_json()["aiWorkspace"]["directory"], json!("ai"));
    assert_eq!(
        f.local_json()["aiWorkspace"]["directory"],
        json!("/home/u/ai")
    );
    // The old baseline is refused: a change to either file counts.
    assert!(matches!(
        write_project(
            &f.root,
            &[("jira.url".into(), json!(null))],
            Expected::Version(version),
            None
        ),
        Err(AppError::Changed(_))
    ));
    let version = f.load().project_version;
    fs::write(f.root.join(".kodare/config.json"), "{}\n").unwrap();
    assert!(matches!(
        write_project(
            &f.root,
            &[("jira.url".into(), json!(null))],
            Expected::Version(version),
            None
        ),
        Err(AppError::Changed(_))
    ));
}

#[test]
fn removing_a_key_removes_it_where_it_is_set_and_creates_no_file() {
    let f = fixture(
        None,
        Some(r#"{ "jira": { "url": "https://team.atlassian.net" } }"#),
        None,
    );
    let version = f.load().project_version;
    write_project(
        &f.root,
        &[
            ("jira.url".into(), json!(null)),
            ("workspace.widgets".into(), json!(null)),
        ],
        Expected::Version(version),
        None,
    )
    .unwrap();
    assert_eq!(f.shared_json(), json!({ "jira": {} }));
    assert!(!f.root.join(".kodare/settings.json").exists());
}

#[test]
fn share_moves_shareable_local_values_into_config_json() {
    let f = fixture(
        None,
        None,
        Some(
            r#"{ "jira": { "url": "https://team.atlassian.net", "email": "me@example.com", "projects": ["ABC"] },
                 "aiWorkspace": { "directory": "/home/u/ai" } }"#,
        ),
    );
    let loaded = f.load();
    let mut movable = loaded.shared.unwrap().movable;
    movable.sort();
    assert_eq!(movable, vec!["jira.projects", "jira.url"]);
    // Refused: a local-only key, an outside path, a key not set locally; nothing written.
    for keys in [
        vec!["jira.email".to_string()],
        vec!["aiWorkspace.directory".to_string()],
        vec!["workspace.widgets".to_string()],
    ] {
        assert!(matches!(
            share_project_keys(
                &f.root,
                &keys,
                Expected::Version(loaded.project_version.clone()),
                None
            ),
            Err(AppError::Invalid(_))
        ));
        assert!(!f.root.join(".kodare/config.json").exists(), "{keys:?}");
    }
    let version = share_project_keys(
        &f.root,
        &["jira.url".into(), "jira.projects".into()],
        Expected::Version(loaded.project_version),
        None,
    )
    .unwrap();
    assert_eq!(
        f.shared_json(),
        json!({ "jira": { "url": "https://team.atlassian.net", "projects": ["ABC"] } })
    );
    let local = f.local_json();
    assert_eq!(local["jira"], json!({ "email": "me@example.com" }));
    let after = f.load();
    assert_eq!(after.project_version, Some(version));
    assert_eq!(
        after.settings.jira.url.as_deref(),
        Some("https://team.atlassian.net")
    );
    assert_eq!(
        after.shared.unwrap().sources.get("jira.url"),
        Some(&ProjectSource::Shared)
    );
}

#[test]
fn the_gitignore_exception_is_offered_with_a_preview_and_written_only_on_request() {
    let f = fixture(None, None, None);
    let path = f.root.join(".kodare/.gitignore");
    fs::write(&path, "*").unwrap();
    let GitignoreStatus::Offer { current, proposed } = gitignore::status(&f.root) else {
        panic!("expected an offer");
    };
    assert_eq!(current.as_deref(), Some("*"));
    assert_eq!(proposed, "*\n!config.json\n");
    // Loading the settings shows the offer and changes nothing.
    let loaded = f.load();
    assert!(matches!(
        loaded.shared.unwrap().gitignore,
        GitignoreStatus::Offer { .. }
    ));
    assert_eq!(fs::read_to_string(&path).unwrap(), "*");
    // A file changed since the preview is refused.
    fs::write(&path, "*\n# mine\n").unwrap();
    assert!(matches!(
        gitignore::share(&f.root, Some("*")),
        Err(AppError::Changed(_))
    ));
    assert_eq!(fs::read_to_string(&path).unwrap(), "*\n# mine\n");
    gitignore::share(&f.root, Some("*\n# mine\n")).unwrap();
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        "*\n# mine\n!config.json\n"
    );
    assert_eq!(gitignore::status(&f.root), GitignoreStatus::Shared);
    // Shared already: a second share leaves it as it is.
    gitignore::share(&f.root, Some("*\n# mine\n!config.json\n")).unwrap();
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        "*\n# mine\n!config.json\n"
    );
}

#[test]
fn gitignore_rules_decide_by_their_last_match() {
    assert!(gitignore::ignores_config("*\n"));
    assert!(!gitignore::ignores_config("*\n!config.json\n"));
    assert!(!gitignore::ignores_config("*\n!/config.json\n"));
    assert!(gitignore::ignores_config("*\n!config.json\nconfig.json\n"));
    assert!(!gitignore::ignores_config("project.json\n"));
    assert!(gitignore::ignores_config("*.json\n"));
    assert_eq!(gitignore::with_exception(None), "*\n!config.json\n");
    assert_eq!(
        gitignore::with_exception(Some("custom\n")),
        "custom\n!config.json\n"
    );
}

#[test]
fn a_gitignore_kodare_cannot_change_is_not_offered() {
    let f = fixture(None, None, None);
    let target = f.root.join("other");
    fs::write(&target, "*\n").unwrap();
    symlink(&target, f.root.join(".kodare/.gitignore")).unwrap();
    assert!(matches!(
        gitignore::status(&f.root),
        GitignoreStatus::Unavailable { .. }
    ));
    assert!(gitignore::share(&f.root, Some("*\n")).is_err());
    assert_eq!(fs::read_to_string(&target).unwrap(), "*\n");
    // No `.gitignore` at all: the new-project file is offered and created on request.
    fs::remove_file(f.root.join(".kodare/.gitignore")).unwrap();
    assert_eq!(
        gitignore::status(&f.root),
        GitignoreStatus::Offer {
            current: None,
            proposed: "*\n!config.json\n".into()
        }
    );
    gitignore::share(&f.root, None).unwrap();
    assert_eq!(
        fs::read_to_string(f.root.join(".kodare/.gitignore")).unwrap(),
        "*\n!config.json\n"
    );
}

#[test]
fn a_jira_site_from_config_json_still_needs_trust_or_a_confirmation() {
    // C10 / D-135: config.json is untrusted like the local file; its Jira site is not used unconfirmed.
    let f = fixture(
        Some(r#"{ "jira": { "url": "https://global.atlassian.net" } }"#),
        Some(r#"{ "jira": { "url": "https://team.atlassian.net" } }"#),
        None,
    );
    let id = uuid::Uuid::new_v4();
    let site = kodare_lib::jira_site::site_at(Some(&f.config), Some((&id, &f.root)));
    assert_eq!(site.host.as_deref(), Some("team.atlassian.net"));
    assert!(site.unconfirmed);
    assert!(!site.env_ok);
    kodare_lib::project_trust::set_at(Some(&f.config), &id, &f.root, true).unwrap();
    let site = kodare_lib::jira_site::site_at(Some(&f.config), Some((&id, &f.root)));
    assert!(!site.unconfirmed);
}

// PR-A-02: a settings write backs up `.kodare/config.json` under its own path in the project, never in the series of
// a top-level `config.json` of the project's own (whose backups it would push out, and whose Restore backup would
// then offer Kodare's file).
#[test]
fn config_json_is_backed_up_apart_from_a_top_level_config_json() {
    use kodare_lib::fs::backup::{project_scope, Store};
    use std::path::Path;
    let original = r#"{ "jira": { "projects": ["ABC"] } }"#;
    let f = fixture(None, Some(original), None);
    let store = Store::at(f.config.join("backups"));
    let scope = project_scope(&f.root);
    fs::write(f.root.join("config.json"), "{\"own\": 1}\n").unwrap();
    store
        .backup(
            &scope,
            Path::new("config.json"),
            &f.root.join("config.json"),
        )
        .unwrap();
    let version = f.load().project_version;
    write_project(
        &f.root,
        &[("jira.projects".into(), json!(["DEF"]))],
        Expected::Version(version),
        Some(&store),
    )
    .unwrap();
    assert_eq!(f.shared_json()["jira"]["projects"], json!(["DEF"]));
    let own = store.list(&scope, Path::new("config.json")).unwrap();
    assert_eq!(own.len(), 1);
    assert_eq!(
        store
            .read(&scope, Path::new("config.json"), &own[0].name)
            .unwrap(),
        b"{\"own\": 1}\n"
    );
    let key = Path::new(settings::SHARED_CONFIG_BACKUP_KEY);
    let kodare = store.list(&scope, key).unwrap();
    assert_eq!(kodare.len(), 1);
    assert_eq!(
        store.read(&scope, key, &kodare[0].name).unwrap(),
        original.as_bytes()
    );
}

// T-INV-76 (SET-07, D-198): a project's own exclude patterns are shareable through config.json, settings.json's list
// wins over it, either extends the global list, and Settings › Project writes them where they come from.
#[test]
fn project_exclude_patterns_are_shared_through_config_json() {
    let f = fixture(
        Some(r#"{ "explorer": { "exclude": ["target"] } }"#),
        Some(r#"{ "explorer": { "exclude": ["dist", "target"] } }"#),
        None,
    );
    let loaded = f.load();
    assert!(loaded.notices.is_empty(), "{:?}", loaded.notices);
    assert_eq!(loaded.settings.explorer.exclude, vec!["target", "dist"]);
    let shared = loaded.shared.unwrap();
    assert_eq!(
        shared.sources.get("explorer.exclude"),
        Some(&ProjectSource::Shared)
    );
    assert_eq!(shared.exclude, vec!["dist", "target"]);
    assert!(shared.movable.is_empty());
    // Settings › Project writes them back to config.json (where they come from).
    let version = write_project(
        &f.root,
        &[("explorer.exclude".into(), json!(["dist", "coverage"]))],
        Expected::Version(loaded.project_version),
        None,
    )
    .unwrap();
    assert_eq!(
        f.shared_json(),
        json!({ "explorer": { "exclude": ["dist", "coverage"] } })
    );
    assert!(!f.root.join(".kodare/settings.json").exists());
    // An invalid glob is refused and nothing is written.
    assert!(write_project(
        &f.root,
        &[("explorer.exclude".into(), json!(["["]))],
        Expected::Version(Some(version)),
        None,
    )
    .is_err());
    assert_eq!(
        f.shared_json()["explorer"]["exclude"],
        json!(["dist", "coverage"])
    );
    // A list in the local file wins over config.json's (an empty one too), and is offered to move.
    fs::write(
        f.root.join(".kodare/settings.json"),
        r#"{ "explorer": { "exclude": [] } }"#,
    )
    .unwrap();
    let loaded = f.load();
    assert_eq!(loaded.settings.explorer.exclude, vec!["target"]);
    let shared = loaded.shared.unwrap();
    assert_eq!(
        shared.sources.get("explorer.exclude"),
        Some(&ProjectSource::Local)
    );
    assert!(shared.exclude.is_empty());
    assert_eq!(shared.movable, vec!["explorer.exclude".to_string()]);
    // Set nowhere in the project: a write goes to config.json; removing them removes the key there.
    let g = fixture(None, None, None);
    let version = write_project(
        &g.root,
        &[("explorer.exclude".into(), json!(["build"]))],
        Expected::Version(g.load().project_version),
        None,
    )
    .unwrap();
    assert_eq!(
        g.shared_json(),
        json!({ "explorer": { "exclude": ["build"] } })
    );
    assert_eq!(g.load().settings.explorer.exclude, vec!["build"]);
    write_project(
        &g.root,
        &[("explorer.exclude".into(), json!(null))],
        Expected::Version(Some(version)),
        None,
    )
    .unwrap();
    assert_eq!(g.shared_json(), json!({ "explorer": {} }));
    let after = g.load();
    assert!(after.settings.explorer.exclude.is_empty());
    assert_eq!(after.shared.unwrap().sources.get("explorer.exclude"), None);
}

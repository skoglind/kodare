//! The shareable `.kodare/config.json`, which comes with a clone: what it may not set, and the `.kodare/.gitignore`
//! exception.

use kodare_core::platform::os::symlink;
use std::fs;

use kodare_lib::error::AppError;
use kodare_lib::project::gitignore::{self, GitignoreStatus};
use kodare_lib::settings::{self, write_project, Expected};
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
}

#[test]
fn local_only_keys_in_config_json_are_reported_and_ignored() {
    // E-mail, tokens, absolute and outside paths, every other project key.
    let f = fixture(
        None,
        Some(
            r#"{ "jira": { "email": "me@example.com", "token": "secret", "refreshMinutes": 2 },
                 "workspace": { "agents": { "max": 3 } },
                 "claude": { "maxAgents": 1 },
                 "terminal": { "shell": "/bin/evil" } }"#,
        ),
        None,
    );
    let loaded = f.load();
    let s = &loaded.settings;
    assert_eq!(s.jira.email, None);
    assert_eq!(s.claude.max_agents.limit(), None);
    for key in ["jira.email", "claude.maxAgents"] {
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
        .any(|n| n.contains("jira.token is never read from settings files")));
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

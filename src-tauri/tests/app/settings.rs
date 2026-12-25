use kodare_core::platform::os::symlink;
use std::fs;
use std::path::Path;

use kodare_lib::settings;
use serde_json::{json, Value};

struct Fixture {
    _dir: tempfile::TempDir,
    config: std::path::PathBuf,
    root: std::path::PathBuf,
}

fn fixture(global: Option<&str>, project: Option<&str>) -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let config = dir.path().join("config");
    let root = dir.path().join("proj");
    fs::create_dir_all(&config).unwrap();
    fs::create_dir_all(root.join(".kodare")).unwrap();
    if let Some(g) = global {
        fs::write(config.join("settings.json"), g).unwrap();
    }
    if let Some(p) = project {
        fs::write(root.join(".kodare").join("settings.json"), p).unwrap();
    }
    Fixture {
        _dir: dir,
        config,
        root,
    }
}

/// Trust is kept by this id and the root.
fn project_id(f: &Fixture) -> uuid::Uuid {
    let id = uuid::Uuid::new_v4();
    let text = serde_json::json!({ "version": 1, "projectId": id }).to_string();
    fs::write(f.root.join(".kodare").join("project.json"), text).unwrap();
    id
}

fn defaults() -> settings::EffectiveSettings {
    settings::merge(settings::GlobalSettings::default(), None)
}

/// `{"a": {"b": value}}` for the key `a.b`.
fn text(key: &str, value: &Value) -> String {
    key.rsplit('.')
        .fold(value.clone(), |v, part| json!({ part: v }))
        .to_string()
}

/// What applies, whichever file it comes from.
fn value_of(loaded: &settings::SettingsLoaded, key: &str) -> Value {
    let all = serde_json::to_value(&loaded.settings).unwrap();
    let key = key.replace("aiWorkspace.directory", "aiWorkspace.projectDirectory");
    key.split('.').fold(&all, |v, part| &v[part]).clone()
}

fn told(loaded: &settings::SettingsLoaded, file: &Path, key: &str) -> usize {
    let file = file.display().to_string();
    let of_both = |n: &&String| n.contains(&file) && n.contains(key);
    loaded.notices.iter().filter(of_both).count()
}

fn global_file(f: &Fixture) -> std::path::PathBuf {
    f.config.join("settings.json")
}

fn project_file(f: &Fixture) -> std::path::PathBuf {
    f.root.join(".kodare").join("settings.json")
}

fn load(f: &Fixture) -> settings::SettingsLoaded {
    settings::load(Some(&f.config), Some(&f.root))
}

/// Key, a value that makes no sense, what applies instead, and why. All as in the file.
#[rustfmt::skip]
const NO_SENSE: &[(&str, &str, &str, &str)] = &[
    // One rule that cannot be read makes all of them the strictest.
    ("tasks.inReviewBy", r#""nobody""#, STRICTEST, "no such person"),
    ("claude.keepGoingAfterMinutes", r#""soon""#, r#""off""#, "a word"),
    // Not the 30 days: what cannot be read removes no picture.
    ("pictures.keepDays", "0", r#""off""#, "at least 1"),
    ("terminal.agent", r#""/usr/bin/codex""#, r#""claude""#, "a program of its own"),
    ("terminal.agent", r#""codex --yolo""#, r#""claude""#, "an argument"),
    ("claude.autoInstall", r#""yes""#, "false", "only true starts an installer"),
    ("jira.url", r#""http://acme.atlassian.net""#, "null", "the token would go in clear text"),
    ("jira.url", r#""https://evil.example\\.atlassian.net""#, "null", "the token would go to evil.example"),
    ("aiWorkspace.directory", r#""a\u0000b""#, "null", "no path"),
];
const STRICTEST: &str = r#"{ "inProgressPerAgent": 1, "inReviewBy": "user", "reorderBy": "user" }"#;

/// In each file that may hold the key, and through both ways of writing one.
#[test]
fn a_value_that_makes_no_sense_is_named_not_used_and_never_written() {
    use settings::{write_global, write_project, Expected};
    let parsed = |t: &str| serde_json::from_str::<Value>(t).unwrap();
    for &(key, bad, applies, why) in NO_SENSE {
        let case = format!("{key} = {bad} ({why})");
        let (bad, applies) = (parsed(bad), parsed(applies));
        let content = text(key, &bad);
        let in_global = settings::is_writable(key) || key == "claude.autoInstall";
        let in_project = settings::is_project_writable(key);
        let f = fixture(
            in_global.then_some(content.as_str()),
            in_project.then_some(content.as_str()),
        );
        let loaded = load(&f);
        let reads = if key.starts_with("tasks.") {
            "tasks"
        } else {
            key
        };
        assert_eq!(value_of(&loaded, reads), applies, "{case}");
        for (may, file) in [(in_global, global_file(&f)), (in_project, project_file(&f))] {
            let named = told(&loaded, &file, key);
            assert_eq!(named, usize::from(may), "{case}: {:?}", loaded.notices);
        }

        let f = fixture(Some("{}"), None);
        let patch = [(key.to_string(), bad)];
        // A key that is a project's only never comes that far: the command refuses it.
        if in_global {
            let written = write_global(&f.config, &patch, Expected::Any, None);
            assert!(written.is_err(), "{case}");
        }
        let written = write_project(&f.root, &patch, Expected::Any, None);
        assert!(written.is_err(), "{case}");
        assert_eq!(fs::read_to_string(global_file(&f)).unwrap(), "{}", "{case}");
        assert!(!project_file(&f).exists(), "{case}");
    }
}

type Trust = (
    &'static str,
    [&'static str; 2],
    [&'static str; 2],
    usize,
    &'static str,
);

/// Key; what the global file and the project's say ("" is nothing); what applies while the project is not trusted, and
/// once it is; how many of the two values are named as unusable; and why. All as in the file.
#[rustfmt::skip]
const TRUST: &[Trust] = &[
    ("claude.maxAgents", ["3", "0"], ["0", "0"], 0, "fewer needs no trust"),
    ("claude.maxAgents", ["3", "7"], ["3", "7"], 0, "more needs trust"),
    ("claude.maxAgents", ["3", r#""none""#], ["3", r#""none""#], 0, "no limit needs trust"),
    ("claude.keepGoingAfterMinutes", ["", "5"], [r#""off""#, "5"], 0, "on needs trust"),
    ("claude.keepGoingAfterMinutes", ["5", r#""off""#], [r#""off""#, r#""off""#], 0, "off needs no trust"),
    ("terminal.onClose", ["", r#""keep""#], [r#""ask""#, r#""keep""#], 0, "to keep them without a question needs trust"),
    ("terminal.onClose", [r#""keep""#, r#""ask""#], [r#""ask""#, r#""ask""#], 0, "to ask needs no trust"),
    ("terminal.agent", ["", r#""codex""#], [r#""claude""#, r#""codex""#], 0, "another program needs trust"),
    ("terminal.agent", [r#""/usr/bin/codex""#, r#""codex --yolo""#], [r#""claude""#, r#""claude""#], 2,
        "a path or an argument is never started"),
];

/// A project that the user has not trusted can only hold Claude Code back further or ask more. What does so is another thing
/// for each key.
#[test]
fn an_untrusted_project_only_makes_a_setting_stricter_and_a_trusted_one_decides() {
    for &(key, [global, own], [untrusted, trusted], unusable, why) in TRUST {
        let file = |value: &str| {
            let value = serde_json::from_str::<Value>(value).ok()?;
            Some(text(key, &value))
        };
        let f = fixture(file(global).as_deref(), file(own).as_deref());
        let id = project_id(&f);
        for (trust, want) in [(false, untrusted), (true, trusted)] {
            kodare_core::project_trust::set(&f.config, &id, &f.root, trust).unwrap();
            let loaded = load(&f);
            let case = format!("{key}, global [{global}], own [{own}], trusted {trust}: {why}");
            let want: Value = serde_json::from_str(want).unwrap();
            assert_eq!(value_of(&loaded, key), want, "{case}");
            assert_eq!(
                loaded.notices.len(),
                unusable,
                "{case}: {:?}",
                loaded.notices
            );
            assert!(loaded.notices.iter().all(|n| n.contains(key)), "{case}");
        }
        assert!(
            !settings::is_shareable(key),
            "{key} must not come with a clone"
        );
    }
}

#[test]
fn invalid_json_falls_back_to_defaults_with_a_notice_naming_the_file_and_leaves_it_untouched() {
    // Cut off, and JSON that holds no settings.
    for broken in ["{ \"terminal\": ", "[]", "5", "null"] {
        let f = fixture(Some(broken), Some("[1, 2"));
        let loaded = load(&f);
        assert_eq!(loaded.notices.len(), 2, "{broken}: {:?}", loaded.notices);
        assert_eq!(told(&loaded, &global_file(&f), ""), 1, "{broken}");
        assert_eq!(told(&loaded, &project_file(&f), ""), 1, "{broken}");
        // What the user may have turned off there is off.
        let s = &loaded.settings;
        assert!(
            !s.claude.auto_install && !s.documents.keep_drafts,
            "{broken}"
        );
        assert_eq!(value_of(&loaded, "pictures.keepDays"), "off", "{broken}");
        assert_eq!(fs::read_to_string(global_file(&f)).unwrap(), broken);
        assert_eq!(fs::read_to_string(project_file(&f)).unwrap(), "[1, 2");
    }
}

#[test]
fn project_settings_cannot_set_global_only_keys() {
    // A hostile repository must not change the terminal, enable auto-install, lose unsaved text or remove pictures.
    let f = fixture(
        None,
        Some(
            r#"{ "terminal": { "fontSize": 30 },
                 "claude": { "autoInstall": true },
                 "documents": { "keepDrafts": false },
                 "pictures": { "keepDays": 1 } }"#,
        ),
    );
    let loaded = load(&f);
    assert_eq!(loaded.settings, defaults());
    assert_eq!(told(&loaded, &project_file(&f), ""), 4);
}

#[test]
fn a_symlinked_project_settings_file_is_not_followed_but_a_global_one_is() {
    let f = fixture(None, None);
    let target = f.config.join("real.json");
    fs::write(&target, r#"{ "terminal": { "fontSize": 20 } }"#).unwrap();
    symlink(&target, f.root.join(".kodare").join("settings.json")).unwrap();
    symlink(&target, f.config.join("settings.json")).unwrap();

    let loaded = load(&f);
    assert_eq!(loaded.settings.terminal.font_size, 20.0);
    assert_eq!(loaded.notices.len(), 1);
    assert!(loaded.notices[0].contains("symbolic link"));
}

mod write_global_key {
    use kodare_lib::settings::{global_settings_path, write_global_key};
    use serde_json::json;

    fn read(dir: &std::path::Path) -> serde_json::Value {
        serde_json::from_slice(&std::fs::read(global_settings_path(dir)).unwrap()).unwrap()
    }

    #[test]
    fn what_an_editor_saves_while_kodare_writes_is_not_overwritten() {
        use kodare_core::persist::set_before_recheck;
        let dir = tempfile::tempdir().unwrap();
        let path = global_settings_path(dir.path());
        for before in [None, Some("{}")] {
            let _ = std::fs::remove_file(&path);
            if let Some(text) = before {
                std::fs::write(&path, text).unwrap();
            }
            set_before_recheck(Some(Box::new(|p: &std::path::Path| {
                std::fs::write(p, "{\"mine\": 1}").unwrap();
            })));
            let written = write_global_key(dir.path(), "terminal.fontSize", json!(14.0), None);
            set_before_recheck(None);
            assert_eq!(written.unwrap_err().kind(), "Changed", "{before:?}");
            assert_eq!(read(dir.path()), json!({"mine": 1}));
        }
    }

    #[test]
    fn refuses_to_replace_a_file_that_is_not_valid_json() {
        let dir = tempfile::tempdir().unwrap();
        let path = global_settings_path(dir.path());
        std::fs::write(&path, "{ \"terminal\": { \"fontSize\": 12, } // typo").unwrap();
        let err = write_global_key(dir.path(), "terminal.fontSize", json!(14.0), None).unwrap_err();
        assert_eq!(err.kind(), "Invalid");
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "{ \"terminal\": { \"fontSize\": 12, } // typo"
        );
    }

    #[test]
    fn writes_through_a_symlinked_settings_file() {
        let dir = tempfile::tempdir().unwrap();
        let dotfiles = tempfile::tempdir().unwrap();
        let real = dotfiles.path().join("kodare-settings.json");
        std::fs::write(&real, "{}").unwrap();
        kodare_core::platform::os::symlink(&real, global_settings_path(dir.path())).unwrap();
        write_global_key(dir.path(), "terminal.fontSize", json!(20.0), None).unwrap();
        assert!(std::fs::symlink_metadata(global_settings_path(dir.path()))
            .unwrap()
            .file_type()
            .is_symlink());
        let v: serde_json::Value = serde_json::from_slice(&std::fs::read(&real).unwrap()).unwrap();
        assert_eq!(v, serde_json::json!({"terminal": {"fontSize": 20.0}}));
    }
}

#[test]
fn a_settings_write_without_a_backup_changes_nothing() {
    use kodare_lib::fs::backup::Store;
    use settings::{write_global, write_project, Expected};
    let global = r#"{ "terminal": { "fontSize": 12 } }"#;
    let own = r#"{ "claude": { "maxAgents": 2 } }"#;
    let shared = r#"{ "jira": { "email": "a@b" } }"#;
    let f = fixture(Some(global), Some(own));
    let config_json = f.root.join(".kodare/config.json");
    fs::write(&config_json, shared).unwrap();
    // Somebody else's folder in the place of the backups.
    let elsewhere = f.config.join("elsewhere");
    fs::create_dir(&elsewhere).unwrap();
    symlink(&elsewhere, f.config.join("backups")).unwrap();
    let store = Store::at(f.config.join("backups"));
    let patch = |key: &str, value| [(key.to_string(), value)];

    let font = patch("terminal.fontSize", serde_json::json!(14));
    assert!(write_global(&f.config, &font, Expected::Any, Some(&store)).is_err());
    let agents = patch("claude.maxAgents", serde_json::json!(3));
    assert!(write_project(&f.root, &agents, Expected::Any, Some(&store)).is_err());
    let email = patch("jira.email", serde_json::json!("c@d"));
    assert!(write_project(&f.root, &email, Expected::Any, Some(&store)).is_err());

    let text = |path: &Path| fs::read_to_string(path).unwrap();
    assert_eq!(text(&f.config.join("settings.json")), global);
    assert_eq!(text(&f.root.join(".kodare/settings.json")), own);
    assert_eq!(text(&config_json), shared);
    assert_eq!(fs::read_dir(&elsewhere).unwrap().count(), 0);
}

mod write_global {
    use super::*;
    use kodare_lib::error::AppError;
    use kodare_lib::settings::{write_global, Expected};
    use serde_json::json;

    const FILE: &str = r#"{
  "zeta": { "keep": [1, 2, { "deep": true }] },
  "terminal": { "fontSize": 14, "shell": "/bin/zsh" },
  "comment-like": "// not ours",
  "alpha": null
}
"#;

    fn version(config: &Path) -> Option<String> {
        settings::load(Some(config), None).global_version
    }

    fn value(config: &Path) -> serde_json::Value {
        serde_json::from_slice(&fs::read(config.join("settings.json")).unwrap()).unwrap()
    }

    #[test]
    fn writes_its_keys_and_keeps_every_other_key_and_value_deeply() {
        let f = fixture(Some(FILE), None);
        let before = value(&f.config);
        let widgets = json!([{ "id": "git", "visible": false }]);
        let written = write_global(
            &f.config,
            &[
                ("workspace.widgets".into(), widgets.clone()),
                ("jira.url".into(), json!("https://acme.atlassian.net")),
            ],
            Expected::Version(version(&f.config)),
            None,
        )
        .unwrap();
        assert_eq!(Some(written), version(&f.config));
        let mut after = value(&f.config);
        assert_eq!(after["workspace"]["widgets"], widgets);
        assert_eq!(after["jira"]["url"], json!("https://acme.atlassian.net"));
        // Without what was written, the rest is exactly the file before, in its key order.
        let obj = after.as_object_mut().unwrap();
        obj.remove("workspace");
        obj.remove("jira");
        assert_eq!(after, before);
        let keys: Vec<&String> = after.as_object().unwrap().keys().collect();
        assert_eq!(keys, ["zeta", "terminal", "comment-like", "alpha"]);
    }

    #[test]
    fn a_file_changed_since_it_was_read_is_refused_and_left_untouched() {
        let f = fixture(Some(FILE), None);
        let read = version(&f.config);
        let changed = FILE.replace("/bin/zsh", "/bin/fish");
        fs::write(f.config.join("settings.json"), &changed).unwrap();
        let err = write_global(
            &f.config,
            &[("jira.email".into(), json!("me@acme.se"))],
            Expected::Version(read),
            None,
        )
        .unwrap_err();
        assert!(matches!(err, AppError::Changed(_)), "{err:?}");
        assert_eq!(
            fs::read_to_string(f.config.join("settings.json")).unwrap(),
            changed
        );
        // A file created since "there was none" is refused too.
        let g = fixture(None, None);
        let none = version(&g.config);
        assert_eq!(none, None);
        fs::write(g.config.join("settings.json"), "{}").unwrap();
        assert!(matches!(
            write_global(
                &g.config,
                &[("jira.email".into(), json!("a@b"))],
                Expected::Version(none),
                None
            ),
            Err(AppError::Changed(_))
        ));
        assert_eq!(
            fs::read_to_string(g.config.join("settings.json")).unwrap(),
            "{}"
        );
    }
}

mod write_project {
    use super::*;

    use kodare_lib::settings::{write_project, Expected};
    use serde_json::json;

    #[test]
    fn a_symlinked_kodare_folder_or_file_is_not_written_through() {
        let dir = tempfile::tempdir().unwrap();
        let outside = dir.path().join("outside");
        fs::create_dir_all(&outside).unwrap();
        let root = dir.path().join("proj");
        fs::create_dir(&root).unwrap();
        symlink(&outside, root.join(".kodare")).unwrap();
        let patch = [("claude.maxAgents".to_string(), json!(3))];
        assert!(write_project(&root, &patch, Expected::Any, None).is_err());
        assert!(!outside.join("settings.json").exists());
        let root2 = dir.path().join("proj2");
        fs::create_dir_all(root2.join(".kodare")).unwrap();
        fs::write(outside.join("target.json"), "{}").unwrap();
        symlink(
            outside.join("target.json"),
            root2.join(".kodare").join("settings.json"),
        )
        .unwrap();
        assert!(write_project(&root2, &patch, Expected::Any, None).is_err());
        assert_eq!(
            fs::read_to_string(outside.join("target.json")).unwrap(),
            "{}"
        );
    }
}

mod task_rules {
    use super::*;
    use kodare_core::tasks::rules::{TaskRules, Who};

    const WIDE: &str = r#"{ "tasks": { "inProgressPerAgent": 3, "inReviewBy": "claude", "reorderBy": "claude" } }"#;

    #[test]
    fn a_projects_file_widens_the_rules_only_once_the_project_is_trusted() {
        let f = fixture(Some(r#"{ "tasks": { "inReviewBy": "user" } }"#), Some(WIDE));
        let id = project_id(&f);
        let load = || settings::load(Some(&f.config), Some(&f.root));
        let global = TaskRules {
            in_review_by: Who::User,
            ..TaskRules::default()
        };
        assert_eq!(load().settings.tasks, global);
        kodare_core::project_trust::set(&f.config, &id, &f.root, true).unwrap();
        let wide = TaskRules {
            in_progress_per_agent: 3,
            in_review_by: Who::Claude,
            reorder_by: Who::Claude,
        };
        let loaded = load();
        assert!(loaded.notices.is_empty(), "{:?}", loaded.notices);
        assert_eq!(loaded.settings.tasks, wide);
        let command = |root| settings::task_rules(Some(&f.config), root);
        assert_eq!(command(Some(&f.root)), (wide, vec![]));
        assert_eq!(command(None), (global, vec![]));
    }

    #[test]
    fn what_cannot_be_read_gives_the_strictest_rules_and_says_so() {
        for bad in [
            r#"{ "tasks": { "inReveiwBy": "user" } }"#,
            r#"{ "tasks.inReviewBy": "user" }"#,
            r#"{ "tasks": { "inReviewBy": "user" }, }"#,
        ] {
            let f = fixture(Some(WIDE), Some(bad));
            kodare_core::project_trust::set(&f.config, &project_id(&f), &f.root, true).unwrap();
            let (rules, notices) = settings::task_rules(Some(&f.config), Some(&f.root));
            assert_eq!(rules, TaskRules::STRICTEST, "{bad}");
            assert_eq!(notices.len(), 1, "{bad}: {notices:?}");
        }
    }
}

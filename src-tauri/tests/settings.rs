//! T-M1-03 — global and project settings (AC-M1-19, AC-M1-26).

use std::fs;
use std::os::unix::fs::symlink;
use std::path::Path;

use kodare_lib::settings;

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
        fs::write(root.join(".kodare/settings.json"), p).unwrap();
    }
    Fixture {
        _dir: dir,
        config,
        root,
    }
}

fn defaults() -> settings::EffectiveSettings {
    settings::merge(settings::GlobalSettings::default(), None)
}

/// The defaults used when the global file exists but is unusable: no automatic installation (fail closed,
/// F-M2-A-03).
fn defaults_failed_closed() -> settings::EffectiveSettings {
    let mut d = defaults();
    d.claude.auto_install = false;
    d
}

fn json(path: &Path) -> serde_json::Value {
    serde_json::to_value(settings::load(Some(path), None).settings).unwrap()
}

#[test]
fn missing_files_yield_documented_defaults() {
    // AC-M1-26 defaults: "workspace", false, project directory unset.
    let f = fixture(None, None);
    let loaded = settings::load(Some(&f.config), Some(&f.root));
    assert!(loaded.notices.is_empty());
    let v = serde_json::to_value(&loaded.settings).unwrap();
    assert_eq!(
        v,
        serde_json::json!({
            "terminal": { "fontSize": 13.0, "scrollback": 10000, "shell": null, "prompt": "> " },
            "explorer": { "exclude": [], "showExcluded": false },
            "search": { "includeIgnored": false },
            "aiWorkspace": { "defaultDirectory": "workspace", "projectDirectory": null },
            "integration": { "autoInstall": false },
            "claude": { "autoStart": true, "autoInstall": true, "path": null, "resumeFromWorklog": true,
                        "pollSeconds": 15, "pollUnfocusedSeconds": 60 },
            "workspace": { "widgets": [
                { "id": "decisions", "visible": true },
                { "id": "jira", "visible": true },
                { "id": "github", "visible": true },
                { "id": "git", "visible": true },
                { "id": "agents", "visible": true },
                { "id": "claude", "visible": true },
                { "id": "activity", "visible": true },
                { "id": "changelog", "visible": true }
            ], "agents": { "max": 10, "showCompleted": false },
               "github": { "notifications": true, "showOwner": true } },
            "jira": { "url": null, "email": null, "statusCategories": ["To Do", "In Progress"],
                      "projects": [], "refreshMinutes": 5 },
            "keyboard": { "shortcuts": {} },
            "documents": { "keepDrafts": false }
        })
    );
    assert_eq!(json(&f.config), v);
}

#[test]
fn claude_settings_are_global_only_and_validated() {
    // T-M2-09 (REQ-TERM-17/-18): the keys start programs, so a project file cannot set them.
    let f = fixture(
        Some(r#"{"claude": {"autoStart": false, "autoInstall": "yes", "path": "bin/claude"}}"#),
        Some(r#"{"claude": {"autoStart": true, "path": "/tmp/evil"}}"#),
    );
    let loaded = settings::load(Some(&f.config), Some(&f.root));
    let c = &loaded.settings.claude;
    assert!(!c.auto_start);
    assert!(
        !c.auto_install,
        "an invalid value fails closed (no automatic installation)"
    );
    assert_eq!(c.path, None, "a relative path is rejected");
    let notices = loaded.notices.join("\n");
    assert!(notices.contains("claude.autoInstall"), "{notices}");
    assert!(
        notices.contains("claude.path must be an absolute path"),
        "{notices}"
    );
    assert!(
        notices.contains("claude.autoStart"),
        "project key reported: {notices}"
    );

    let f = fixture(
        Some(r#"{"claude": {"path": "/opt/claude/bin/claude"}}"#),
        None,
    );
    let c = settings::load(Some(&f.config), None).settings.claude;
    assert_eq!(c.path.as_deref(), Some("/opt/claude/bin/claude"));
}

#[test]
fn all_keys_are_read_and_unknown_keys_ignored() {
    // AC-M1-19, AC-M1-26
    let f = fixture(
        Some(
            r#"{ "terminal": { "fontSize": 15, "scrollback": 5000, "shell": "/bin/zsh", "cursor": "bar" },
                 "explorer": { "exclude": ["target"] },
                 "aiWorkspace": { "defaultDirectory": "ai" },
                 "integration": { "autoInstall": true },
                 "theme": "light" }"#,
        ),
        Some(r#"{ "aiWorkspace": { "directory": "shared-ai" }, "editor": {} }"#),
    );
    let loaded = settings::load(Some(&f.config), Some(&f.root));
    assert!(loaded.notices.is_empty(), "{:?}", loaded.notices);
    let s = loaded.settings;
    assert_eq!(s.terminal.font_size, 15.0);
    assert_eq!(s.terminal.scrollback, 5000);
    assert_eq!(s.terminal.shell.as_deref(), Some("/bin/zsh"));
    assert_eq!(s.explorer.exclude, vec!["target"]);
    assert_eq!(s.ai_workspace.default_directory, "ai");
    assert!(s.integration.auto_install);
    assert_eq!(
        s.ai_workspace.project_directory.as_deref(),
        Some("shared-ai")
    );
}

#[test]
fn project_exclude_extends_global_without_duplicates() {
    // AC-M1-19
    let f = fixture(
        Some(r#"{ "explorer": { "exclude": ["node_modules", "target"] } }"#),
        Some(r#"{ "explorer": { "exclude": ["target", "dist"] } }"#),
    );
    let s = settings::load(Some(&f.config), Some(&f.root)).settings;
    assert_eq!(s.explorer.exclude, vec!["node_modules", "target", "dist"]);
    // Without a project only the global list applies.
    let g = settings::load(Some(&f.config), None).settings;
    assert_eq!(g.explorer.exclude, vec!["node_modules", "target"]);
}

#[test]
fn invalid_json_falls_back_to_defaults_with_a_notice_naming_the_file_and_leaves_it_untouched() {
    // AC-M1-19, REQ-PER-08
    let broken = "{ \"terminal\": ";
    let f = fixture(Some(broken), Some("[1, 2"));
    let loaded = settings::load(Some(&f.config), Some(&f.root));
    assert_eq!(loaded.notices.len(), 2, "{:?}", loaded.notices);
    let global = f.config.join("settings.json");
    let project = f.root.join(".kodare/settings.json");
    assert!(loaded.notices[0].contains(&global.display().to_string()));
    assert!(loaded.notices[1].contains(&project.display().to_string()));
    assert_eq!(loaded.settings, defaults_failed_closed());
    assert_eq!(fs::read_to_string(&global).unwrap(), broken);
    assert_eq!(fs::read_to_string(&project).unwrap(), "[1, 2");
}

#[test]
fn a_non_object_file_falls_back_with_a_notice() {
    for content in ["[]", "5", "null"] {
        let f = fixture(Some(content), None);
        let loaded = settings::load(Some(&f.config), None);
        let file = f.config.join("settings.json").display().to_string();
        assert_eq!(loaded.notices.len(), 1, "{content}");
        assert!(loaded.notices[0].contains(&file), "{content}");
        assert!(loaded.notices[0].contains("JSON object"), "{content}");
        assert_eq!(loaded.settings, defaults_failed_closed());
    }
}

#[test]
fn a_parent_that_is_not_an_object_is_reported_once_by_name() {
    // Review F-T-M1-03-01 (AC-M1-26): {"explorer": [...]} must not be ignored silently.
    let f = fixture(
        Some(
            r#"{ "explorer": ["node_modules"], "terminal": 14, "integration": true, "aiWorkspace": "ai" }"#,
        ),
        Some(r#"{ "aiWorkspace": "x" }"#),
    );
    let loaded = settings::load(Some(&f.config), Some(&f.root));
    let n = &loaded.notices;
    assert_eq!(n.len(), 5, "{n:?}"); // terminal reported once although three keys live under it
    let global = f.config.join("settings.json").display().to_string();
    let project = f.root.join(".kodare/settings.json").display().to_string();
    for parent in ["explorer", "terminal", "integration", "aiWorkspace"] {
        assert!(
            n.iter()
                .any(|m| m.contains(&global) && m.contains(&format!("{parent} must be an object"))),
            "{parent}: {n:?}"
        );
    }
    assert!(n
        .iter()
        .any(|m| m.contains(&project) && m.contains("aiWorkspace must be an object")));
    assert_eq!(loaded.settings, defaults());
}

#[test]
fn project_settings_cannot_set_global_only_keys() {
    // Review F-T-M1-03-04 (ADR-0002): a hostile repository must not choose the shell or enable auto-install.
    let f = fixture(
        None,
        Some(
            r#"{ "terminal": { "shell": "/tmp/evil", "fontSize": 30, "scrollback": 5 },
                 "integration": { "autoInstall": true },
                 "aiWorkspace": { "defaultDirectory": "elsewhere" } }"#,
        ),
    );
    let loaded = settings::load(Some(&f.config), Some(&f.root));
    assert_eq!(loaded.settings, defaults());
    let project = f.root.join(".kodare/settings.json").display().to_string();
    for key in [
        "terminal.shell",
        "terminal.fontSize",
        "terminal.scrollback",
        "integration.autoInstall",
        "aiWorkspace.defaultDirectory",
    ] {
        assert!(
            loaded.notices.iter().any(|m| m.contains(&project)
                && m.contains(key)
                && m.contains("only read from global settings")),
            "{key}: {:?}",
            loaded.notices
        );
    }
}

#[test]
fn misplaced_and_flat_keys_are_reported() {
    // Review F-T-M1-03-07
    let f = fixture(
        Some(r#"{ "aiWorkspace": { "directory": "x" }, "terminal.fontSize": 20 }"#),
        None,
    );
    let loaded = settings::load(Some(&f.config), None);
    let n = &loaded.notices;
    assert_eq!(n.len(), 2, "{n:?}");
    assert!(n
        .iter()
        .any(|m| m.contains("aiWorkspace.directory") && m.contains("project")));
    assert!(n
        .iter()
        .any(|m| m.contains("\"terminal.fontSize\"") && m.contains("nested")));
    assert_eq!(loaded.settings, defaults());
}

#[test]
fn non_string_exclude_entries_are_dropped_individually() {
    // Review F-T-M1-03-05
    let f = fixture(
        Some(r#"{ "explorer": { "exclude": ["node_modules", 5, null, "target"] } }"#),
        None,
    );
    let loaded = settings::load(Some(&f.config), None);
    assert_eq!(
        loaded.settings.explorer.exclude,
        vec!["node_modules", "target"]
    );
    assert_eq!(loaded.notices.len(), 1);
    assert!(loaded.notices[0].contains("explorer.exclude"));
}

// D-027: a pattern that is not a valid glob is dropped with a notice naming it; the others stay.
#[test]
fn invalid_exclude_globs_are_dropped_with_a_notice() {
    let f = fixture(
        None,
        Some(r#"{ "explorer": { "exclude": ["src/[", "target", "a{b"] } }"#),
    );
    let loaded = settings::load(Some(&f.config), Some(&f.root));
    assert_eq!(loaded.settings.explorer.exclude, vec!["target"]);
    assert_eq!(loaded.notices.len(), 2, "{:?}", loaded.notices);
    assert!(loaded.notices[0].contains("\"src/[\" was ignored"));
}

#[test]
fn without_a_config_directory_project_settings_still_load() {
    // Review F-T-M1-03-03 (REQ-PER-08)
    let f = fixture(None, Some(r#"{ "explorer": { "exclude": ["dist"] } }"#));
    let loaded = settings::load(None, Some(&f.root));
    assert_eq!(loaded.notices.len(), 1);
    assert_eq!(loaded.settings.explorer.exclude, vec!["dist"]);
}

#[test]
fn a_symlinked_project_settings_file_is_not_followed_but_a_global_one_is() {
    let f = fixture(None, None);
    let target = f.config.join("real.json");
    fs::write(&target, r#"{ "explorer": { "exclude": ["linked"] } }"#).unwrap();
    symlink(&target, f.root.join(".kodare/settings.json")).unwrap();
    symlink(&target, f.config.join("settings.json")).unwrap();

    let global_only = settings::load(Some(&f.config), None);
    assert!(global_only.notices.is_empty());
    assert_eq!(global_only.settings.explorer.exclude, vec!["linked"]);

    let with_project = settings::load(Some(&f.config), Some(&f.root));
    assert_eq!(with_project.notices.len(), 1);
    assert!(with_project.notices[0].contains("symbolic link"));
    // Loading never touches the user's files: the project symlink is left in place.
    assert!(fs::symlink_metadata(f.root.join(".kodare/settings.json"))
        .unwrap()
        .file_type()
        .is_symlink());
}

#[test]
fn wrong_types_fall_back_per_key_with_notices_naming_file_and_key() {
    // AC-M1-26: invalid types fall back with a notice; valid keys in the same file still apply.
    let f = fixture(
        Some(
            r#"{ "integration": { "autoInstall": "yes" },
                 "aiWorkspace": { "defaultDirectory": 7 },
                 "explorer": { "exclude": ["keep-me"] } }"#,
        ),
        Some(r#"{ "aiWorkspace": { "directory": false } }"#),
    );
    let loaded = settings::load(Some(&f.config), Some(&f.root));
    let n = &loaded.notices;
    assert_eq!(n.len(), 3, "{n:?}");
    let global = f.config.join("settings.json").display().to_string();
    let project = f.root.join(".kodare/settings.json").display().to_string();
    assert!(n
        .iter()
        .any(|m| m.contains(&global) && m.contains("integration.autoInstall")));
    assert!(n
        .iter()
        .any(|m| m.contains(&global) && m.contains("aiWorkspace.defaultDirectory")));
    assert!(n
        .iter()
        .any(|m| m.contains(&project) && m.contains("aiWorkspace.directory")));
    let s = loaded.settings;
    assert!(!s.integration.auto_install);
    assert_eq!(s.ai_workspace.default_directory, "workspace");
    assert_eq!(s.ai_workspace.project_directory, None);
    assert_eq!(s.explorer.exclude, vec!["keep-me"]);
}

#[test]
fn out_of_range_and_empty_values_fall_back_with_notices() {
    let f = fixture(
        Some(
            r#"{ "terminal": { "fontSize": 200, "scrollback": 2000000, "shell": "  " },
                 "explorer": { "exclude": ["", "x", " "] },
                 "aiWorkspace": { "defaultDirectory": "" } }"#,
        ),
        Some(r#"{ "aiWorkspace": { "directory": "" } }"#),
    );
    let loaded = settings::load(Some(&f.config), Some(&f.root));
    let n = &loaded.notices;
    assert_eq!(n.len(), 6, "{n:?}");
    let global = f.config.join("settings.json").display().to_string();
    let project = f.root.join(".kodare/settings.json").display().to_string();
    for key in [
        "terminal.fontSize",
        "terminal.scrollback",
        "terminal.shell",
        "explorer.exclude",
        "aiWorkspace.defaultDirectory",
    ] {
        assert!(
            n.iter().any(|m| m.contains(&global) && m.contains(key)),
            "{key}: {n:?}"
        );
    }
    assert!(n
        .iter()
        .any(|m| m.contains(&project) && m.contains("aiWorkspace.directory")));
    let s = loaded.settings;
    assert_eq!(s.terminal.font_size, 13.0);
    assert_eq!(s.terminal.scrollback, 10_000);
    assert_eq!(s.terminal.shell, None);
    assert_eq!(s.explorer.exclude, vec!["x"]);
    assert_eq!(s.ai_workspace.default_directory, "workspace");
    assert_eq!(s.ai_workspace.project_directory, None);
}

#[test]
fn null_values_mean_default_without_notice() {
    let f = fixture(
        Some(r#"{ "terminal": { "shell": null, "fontSize": null } }"#),
        None,
    );
    let loaded = settings::load(Some(&f.config), None);
    assert!(loaded.notices.is_empty());
    assert_eq!(loaded.settings.terminal.font_size, 13.0);
}

#[test]
fn symlinked_kodare_dir_is_not_followed_for_project_settings() {
    let dir = tempfile::tempdir().unwrap();
    let outside = dir.path().join("outside");
    let root = dir.path().join("proj");
    fs::create_dir_all(&outside).unwrap();
    fs::create_dir(&root).unwrap();
    fs::write(
        outside.join("settings.json"),
        r#"{ "aiWorkspace": { "directory": "/etc" } }"#,
    )
    .unwrap();
    symlink(&outside, root.join(".kodare")).unwrap();
    let loaded = settings::load(Some(dir.path()), Some(&root));
    assert_eq!(loaded.settings.ai_workspace.project_directory, None);
    assert_eq!(loaded.notices.len(), 1);
    assert!(loaded.notices[0].contains("symbolic link"));
}

mod write_global_key {
    use kodare_lib::settings::{font_size_json, global_settings_path, write_global_key};
    use serde_json::json;

    fn read(dir: &std::path::Path) -> serde_json::Value {
        serde_json::from_slice(&std::fs::read(global_settings_path(dir)).unwrap()).unwrap()
    }

    #[test]
    fn creates_the_file_and_nested_objects() {
        let dir = tempfile::tempdir().unwrap();
        write_global_key(dir.path(), "terminal.fontSize", json!(15.0)).unwrap();
        assert_eq!(read(dir.path()), json!({"terminal": {"fontSize": 15.0}}));
    }

    #[test]
    fn keeps_every_other_key_and_value() {
        let dir = tempfile::tempdir().unwrap();
        let before = json!({
            "terminal": {"fontSize": 12, "scrollback": 5000, "shell": "/bin/zsh"},
            "explorer": {"exclude": ["target"]},
            "someone.elses": {"key": [1, 2, {"x": null}]},
            "aiWorkspace": {"defaultDirectory": "docs"}
        });
        std::fs::write(global_settings_path(dir.path()), before.to_string()).unwrap();
        write_global_key(dir.path(), "terminal.fontSize", json!(18.0)).unwrap();
        let mut expected = before;
        expected["terminal"]["fontSize"] = json!(18.0);
        assert_eq!(read(dir.path()), expected);
    }

    #[test]
    fn refuses_to_replace_a_file_that_is_not_valid_json() {
        let dir = tempfile::tempdir().unwrap();
        let path = global_settings_path(dir.path());
        std::fs::write(&path, "{ \"terminal\": { \"fontSize\": 12, } // typo").unwrap();
        let err = write_global_key(dir.path(), "terminal.fontSize", json!(14.0)).unwrap_err();
        assert_eq!(err.kind(), "Invalid");
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "{ \"terminal\": { \"fontSize\": 12, } // typo"
        );
    }

    #[test]
    fn refuses_when_a_parent_key_is_not_an_object() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(global_settings_path(dir.path()), r#"{"terminal": 5}"#).unwrap();
        assert!(write_global_key(dir.path(), "terminal.fontSize", json!(14.0)).is_err());
    }

    #[test]
    fn writes_through_a_symlinked_settings_file() {
        let dir = tempfile::tempdir().unwrap();
        let dotfiles = tempfile::tempdir().unwrap();
        let real = dotfiles.path().join("kodare-settings.json");
        std::fs::write(&real, "{}").unwrap();
        std::os::unix::fs::symlink(&real, global_settings_path(dir.path())).unwrap();
        write_global_key(dir.path(), "terminal.fontSize", json!(20.0)).unwrap();
        assert!(std::fs::symlink_metadata(global_settings_path(dir.path()))
            .unwrap()
            .file_type()
            .is_symlink());
        let v: serde_json::Value = serde_json::from_slice(&std::fs::read(&real).unwrap()).unwrap();
        assert_eq!(v, serde_json::json!({"terminal": {"fontSize": 20.0}}));
    }

    #[test]
    fn keeps_the_files_key_order_and_writes_whole_sizes_as_integers() {
        // F-T-M2-06-03: a dotfile repository must not see every key reordered by one Ctrl+=.
        let dir = tempfile::tempdir().unwrap();
        let path = global_settings_path(dir.path());
        std::fs::write(
            &path,
            r#"{"zeta": 1, "terminal": {"scrollback": 5000, "fontSize": 12, "shell": "/bin/zsh"}, "alpha": true}"#,
        )
        .unwrap();
        write_global_key(dir.path(), "terminal.fontSize", font_size_json(14.0)).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        let order: Vec<usize> = [
            "\"zeta\"",
            "\"terminal\"",
            "\"scrollback\"",
            "\"fontSize\": 14,",
            "\"shell\"",
            "\"alpha\"",
        ]
        .iter()
        .map(|k| {
            text.find(k)
                .unwrap_or_else(|| panic!("{k} missing in {text}"))
        })
        .collect();
        assert!(
            order.windows(2).all(|w| w[0] < w[1]),
            "order changed: {text}"
        );
        assert_eq!(font_size_json(13.5), json!(13.5));
    }

    #[test]
    fn refuses_to_replace_a_dangling_symlink() {
        // F-T-M2-06-04: writing would turn the dotfile link into a regular file.
        let dir = tempfile::tempdir().unwrap();
        let link = global_settings_path(dir.path());
        std::os::unix::fs::symlink(dir.path().join("missing-target.json"), &link).unwrap();
        let err = write_global_key(dir.path(), "terminal.fontSize", json!(14)).unwrap_err();
        assert_eq!(err.kind(), "Invalid");
        assert!(std::fs::symlink_metadata(&link)
            .unwrap()
            .file_type()
            .is_symlink());
        assert!(!dir.path().join("missing-target.json").exists());
    }
}

#[test]
fn an_unusable_global_file_never_turns_automatic_installation_on() {
    // F-M2-A-03: fail closed — invalid JSON, a non-object `claude`, or an invalid value all mean "do not install".
    for global in [
        r#"{ "claude": { "autoInstall": false }, oops }"#,
        r#"{"claude": "off"}"#,
        r#"{"claude": {"autoInstall": "false"}}"#,
        r#"[1, 2]"#,
    ] {
        let f = fixture(Some(global), None);
        let loaded = settings::load(Some(&f.config), None);
        assert!(!loaded.settings.claude.auto_install, "{global}");
        assert!(!loaded.notices.is_empty(), "{global}");
    }
    // No file at all: the documented default (on).
    let f = fixture(None, None);
    assert!(
        settings::load(Some(&f.config), None)
            .settings
            .claude
            .auto_install
    );
}

// F-T-M3-01-07: a hostile project file cannot hand over an unbounded pattern list.
#[test]
fn exclude_patterns_are_bounded() {
    let many: Vec<String> = (0..settings::MAX_EXCLUDE_PATTERNS + 10)
        .map(|i| format!("\"p{i}\""))
        .collect();
    let long = "x".repeat(settings::MAX_EXCLUDE_LEN + 1);
    let f = fixture(
        None,
        Some(&format!(
            r#"{{ "explorer": {{ "exclude": ["{long}", {}] }} }}"#,
            many.join(",")
        )),
    );
    let loaded = settings::load(Some(&f.config), Some(&f.root));
    assert_eq!(
        loaded.settings.explorer.exclude.len(),
        settings::MAX_EXCLUDE_PATTERNS
    );
    assert_eq!(loaded.settings.explorer.exclude[0], "p0");
    assert!(
        loaded.notices.iter().any(|n| n.contains("at most")),
        "{:?}",
        loaded.notices
    );
}

// AC-M4-08: an edit that breaks a settings file keeps the settings it had (live reload), with a notice.
#[test]
fn a_broken_edit_keeps_the_previous_settings() {
    let f = fixture(
        Some(r#"{ "terminal": { "fontSize": 18 } }"#),
        Some(r#"{ "explorer": { "exclude": ["dist"] } }"#),
    );
    let first = settings::load(Some(&f.config), Some(&f.root));
    assert_eq!(first.settings.terminal.font_size, 18.0);
    assert!(first
        .settings
        .explorer
        .exclude
        .contains(&"dist".to_string()));
    fs::write(
        f.config.join("settings.json"),
        r#"{ "terminal": { "fontSize": 20 "#,
    )
    .unwrap();
    fs::write(f.root.join(".kodare/settings.json"), "{ oops").unwrap();
    let broken = settings::load(Some(&f.config), Some(&f.root));
    assert_eq!(broken.settings.terminal.font_size, 18.0);
    assert!(broken
        .settings
        .explorer
        .exclude
        .contains(&"dist".to_string()));
    assert!(
        broken
            .notices
            .iter()
            .filter(|n| n.contains("previous settings"))
            .count()
            == 2,
        "{:?}",
        broken.notices
    );
    // Still fail closed for the installer (F-M2-A-03).
    assert!(!broken.settings.claude.auto_install);
    // Fixed: the new values.
    fs::write(
        f.config.join("settings.json"),
        r#"{ "terminal": { "fontSize": 20 } }"#,
    )
    .unwrap();
    assert_eq!(
        settings::load(Some(&f.config), None)
            .settings
            .terminal
            .font_size,
        20.0
    );
}

// F-T-M4-05-01: a single unusable value keeps its previous value, not the default.
#[test]
fn an_unusable_value_keeps_its_previous_value() {
    let f = fixture(
        Some(r#"{ "terminal": { "fontSize": 18 }, "explorer": { "exclude": ["dist"] } }"#),
        None,
    );
    settings::load(Some(&f.config), None);
    fs::write(
        f.config.join("settings.json"),
        r#"{ "terminal": { "fontSize": 1 }, "explorer": { "exclude": "dist" } }"#,
    )
    .unwrap();
    let loaded = settings::load(Some(&f.config), None);
    assert_eq!(loaded.settings.terminal.font_size, 18.0);
    assert_eq!(loaded.settings.explorer.exclude, vec!["dist".to_string()]);
    assert!(
        loaded
            .notices
            .iter()
            .filter(|n| n.contains("keeping the previous value"))
            .count()
            == 2,
        "{:?}",
        loaded.notices
    );
    // A key removed on purpose takes the default.
    fs::write(f.config.join("settings.json"), "{}").unwrap();
    assert_eq!(
        settings::load(Some(&f.config), None)
            .settings
            .terminal
            .font_size,
        13.0
    );
}

// F-M2-A-03 with a kept file: the installer is off even when the kept settings had it on.
#[test]
fn a_broken_file_with_kept_settings_still_turns_the_installer_off() {
    let f = fixture(Some(r#"{ "claude": { "autoInstall": true } }"#), None);
    assert!(
        settings::load(Some(&f.config), None)
            .settings
            .claude
            .auto_install
    );
    fs::write(f.config.join("settings.json"), "{ broken").unwrap();
    assert!(
        !settings::load(Some(&f.config), None)
            .settings
            .claude
            .auto_install
    );
}

// F-T-M4-05-07: a deleted file forgets its kept settings; a first load of a broken file gives the defaults.
#[test]
fn deleted_and_first_broken_files_give_the_defaults() {
    let f = fixture(
        Some(r#"{ "terminal": { "fontSize": 18 } }"#),
        Some("{ broken"),
    );
    let first = settings::load(Some(&f.config), Some(&f.root));
    assert!(first.settings.explorer.exclude.is_empty());
    assert!(first.notices.iter().any(|n| n.contains("settings.json")));
    fs::remove_file(f.config.join("settings.json")).unwrap();
    assert_eq!(
        settings::load(Some(&f.config), None)
            .settings
            .terminal
            .font_size,
        13.0
    );
    fs::write(f.config.join("settings.json"), "{ broken").unwrap();
    assert_eq!(
        settings::load(Some(&f.config), None)
            .settings
            .terminal
            .font_size,
        13.0
    );
}

// REQ-DOC-25: a settings write backs up the file it replaces.
#[test]
fn a_settings_write_backs_up_the_previous_file() {
    use kodare_lib::fs::backup::{Store, GLOBAL_SETTINGS_SCOPE};
    let t = tempfile::tempdir().unwrap();
    let dir = t.path().join("cfg");
    std::fs::create_dir_all(dir.join("kodare")).unwrap();
    let file = settings::global_settings_path(&dir);
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(&file, "{\"terminal\": {\"fontSize\": 12}}\n").unwrap();
    let store = Store::at(t.path().join("backups"));
    settings::write_global_key_backed_up(
        &dir,
        "terminal.fontSize",
        serde_json::json!(14),
        Some(&store),
    )
    .unwrap();
    let list = store
        .list(GLOBAL_SETTINGS_SCOPE, std::path::Path::new("settings.json"))
        .unwrap();
    assert_eq!(list.len(), 1);
    let old = store
        .read(
            GLOBAL_SETTINGS_SCOPE,
            std::path::Path::new("settings.json"),
            &list[0].name,
        )
        .unwrap();
    assert_eq!(old, b"{\"terminal\": {\"fontSize\": 12}}\n");
}

/// T-M9-01 — `workspace.widgets`, `jira.*`, global-only keys, secrets (AC-M9-01, AC-M9-02).
mod workspace_and_jira {
    use super::*;

    fn ids(s: &settings::EffectiveSettings) -> Vec<(String, bool)> {
        s.workspace
            .widgets
            .iter()
            .map(|w| (w.id.clone(), w.visible))
            .collect()
    }

    #[test]
    fn widgets_keep_their_order_unknown_and_repeated_ids_are_ignored_missing_ones_follow() {
        let f = fixture(
            Some(
                r#"{ "workspace": { "widgets": [
                    { "id": "git", "visible": true },
                    { "id": "nope", "visible": true },
                    { "id": "jira", "visible": false },
                    { "id": "git", "visible": false },
                    { "id": "agents" } ] } }"#,
            ),
            None,
        );
        let loaded = settings::load(Some(&f.config), None);
        let order: Vec<(String, bool)> = [
            ("git", true),
            ("jira", false),
            ("decisions", true),
            ("github", true),
            ("agents", true),
            ("claude", true),
            ("activity", true),
            ("changelog", true),
        ]
        .iter()
        .map(|(i, v)| ((*i).to_owned(), *v))
        .collect();
        assert_eq!(ids(&loaded.settings), order);
        let notice = loaded
            .notices
            .iter()
            .find(|n| n.contains("workspace.widgets"))
            .expect("a notice");
        assert!(
            notice.contains("\"nope\"") && notice.contains("\"git\"") && notice.contains("agents")
        );
        // The default: all six, shown, in the documented order (REQ-WS-04).
        assert_eq!(
            ids(&defaults())
                .iter()
                .map(|(i, _)| i.as_str())
                .collect::<Vec<_>>(),
            settings::WIDGET_IDS
        );
    }

    #[test]
    fn widgets_of_the_wrong_type_fall_back_with_a_notice() {
        let f = fixture(Some(r#"{ "workspace": { "widgets": "git" } }"#), None);
        let loaded = settings::load(Some(&f.config), None);
        assert_eq!(loaded.settings.workspace, defaults().workspace);
        assert!(loaded
            .notices
            .iter()
            .any(|n| n.contains("workspace.widgets must be an array")));
    }

    #[test]
    fn jira_url_must_be_https_and_email_an_address() {
        let f = fixture(
            Some(r#"{ "jira": { "url": "https://acme.atlassian.net/", "email": "me@acme.se" } }"#),
            None,
        );
        let s = settings::load(Some(&f.config), None).settings;
        assert_eq!(s.jira.url.as_deref(), Some("https://acme.atlassian.net"));
        assert_eq!(s.jira.email.as_deref(), Some("me@acme.se"));
        let f = fixture(
            Some(r#"{ "jira": { "url": "http://acme.atlassian.net", "email": "nobody" } }"#),
            None,
        );
        let loaded = settings::load(Some(&f.config), None);
        assert_eq!(loaded.settings.jira, settings::JiraSettings::default());
        assert!(loaded
            .notices
            .iter()
            .any(|n| n.contains("jira.url must be an https:// address")));
        assert!(loaded
            .notices
            .iter()
            .any(|n| n.contains("jira.email must be an e-mail address")));
    }

    #[test]
    fn a_project_sets_its_own_jira_site_but_never_a_token_or_a_program() {
        // D-111: Jira's site, e-mail and interval are the project's own; tokens and programs never come from a file.
        let f = fixture(
            Some(r#"{ "jira": { "url": "https://global.atlassian.net", "email": "g@x.se" } }"#),
            Some(
                r#"{ "jira": { "url": "https://team.atlassian.net", "email": "me@team.se", "token": "s3cret",
                               "refreshMinutes": 2 },
                     "claude": { "path": "/tmp/evil", "pollSeconds": 5 } }"#,
            ),
        );
        let loaded = settings::load(Some(&f.config), Some(&f.root));
        let jira = &loaded.settings.jira;
        assert_eq!(jira.url.as_deref(), Some("https://team.atlassian.net"));
        assert_eq!(jira.email.as_deref(), Some("me@team.se"));
        assert_eq!(jira.refresh_minutes, 2);
        assert_eq!(loaded.settings.claude, defaults().claude);
        let project = f.root.join(".kodare/settings.json").display().to_string();
        for key in ["claude.path", "claude.pollSeconds"] {
            assert!(
                loaded.notices.iter().any(|m| m.contains(&project)
                    && m.contains(key)
                    && m.contains("only read from global settings")),
                "{key}: {:?}",
                loaded.notices
            );
        }
        assert!(loaded
            .notices
            .iter()
            .any(|n| n.contains("jira.token is never read from settings files")));
        assert!(!loaded.notices.iter().any(|n| n.contains("s3cret")));
        // Other projects (and the global view) keep the global site.
        let global = settings::load(Some(&f.config), None).settings;
        assert_eq!(
            global.jira.url.as_deref(),
            Some("https://global.atlassian.net")
        );
        assert_eq!(global.jira.refresh_minutes, 5);
    }

    #[test]
    fn a_projects_jira_site_must_be_https_and_its_workspace_folder_a_usable_path() {
        // D-111; any path since T-M5-01 (where it may lead is decided when it is used, D-112).
        let f = fixture(
            None,
            Some(
                r#"{ "jira": { "url": "http://team.example", "refreshMinutes": 0 },
                     "aiWorkspace": { "directory": "../outside" } }"#,
            ),
        );
        let loaded = settings::load(Some(&f.config), Some(&f.root));
        assert_eq!(loaded.settings.jira.url, None);
        assert_eq!(loaded.settings.jira.refresh_minutes, 5);
        assert_eq!(
            loaded.settings.ai_workspace.project_directory.as_deref(),
            Some("../outside")
        );
        assert!(!loaded
            .notices
            .iter()
            .any(|n| n.contains("aiWorkspace.directory")));
        let f = fixture(
            None,
            Some(
                r#"{ "aiWorkspace": { "directory": "a\u0000b" }, "jira": { "url": "http://x" } }"#,
            ),
        );
        let loaded = settings::load(Some(&f.config), Some(&f.root));
        assert_eq!(loaded.settings.ai_workspace.project_directory, None);
        for key in ["jira.url", "aiWorkspace.directory"] {
            assert!(
                loaded.notices.iter().any(|n| n.contains(key)),
                "{key}: {:?}",
                loaded.notices
            );
        }
    }
    #[test]
    fn a_project_sets_its_own_widgets_and_agents_choices() {
        // D-109: what a project sets replaces the global value for that project only.
        let f = fixture(
            Some(
                r#"{ "workspace": { "widgets": [{ "id": "git", "visible": false }],
                                    "agents": { "max": 20, "showCompleted": true } } }"#,
            ),
            Some(
                r#"{ "workspace": { "widgets": [{ "id": "jira", "visible": false }],
                                    "agents": { "max": 3 } } }"#,
            ),
        );
        let own = settings::load(Some(&f.config), Some(&f.root)).settings;
        let jira = own
            .workspace
            .widgets
            .iter()
            .find(|w| w.id == "jira")
            .unwrap();
        let git = own
            .workspace
            .widgets
            .iter()
            .find(|w| w.id == "git")
            .unwrap();
        assert_eq!(own.workspace.widgets[0].id, "jira");
        assert!(!jira.visible);
        assert!(git.visible, "the project's list replaces the global one");
        assert_eq!(own.workspace.agents.max, 3);
        assert!(
            own.workspace.agents.show_completed,
            "not set in the project"
        );
        let global = settings::load(Some(&f.config), None).settings;
        assert_eq!(global.workspace.widgets[0].id, "git");
        assert_eq!(global.workspace.agents.max, 20);
        // A bad value in the project is reported and keeps the global one.
        let f = fixture(
            Some(r#"{ "workspace": { "agents": { "max": 20 } } }"#),
            Some(r#"{ "workspace": { "agents": { "max": 0 } } }"#),
        );
        let loaded = settings::load(Some(&f.config), Some(&f.root));
        assert_eq!(loaded.settings.workspace.agents.max, 20);
        assert!(loaded
            .notices
            .iter()
            .any(|n| n.contains("workspace.agents.max must be between 1 and 100")));
    }
}

/// T-M9-01 — the preserving write with a baseline (AC-M9-03).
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
        let written_version = write_global(
            &f.config,
            &[
                ("workspace.widgets".into(), widgets.clone()),
                ("jira.url".into(), json!("https://acme.atlassian.net")),
            ],
            Expected::Version(version(&f.config)),
            None,
        )
        .unwrap();
        // The written file's version comes back: the next write's baseline (F-M9-R-05).
        let written = written_version;
        assert_eq!(Some(written), version(&f.config));
        let mut after = value(&f.config);
        assert_eq!(after["workspace"]["widgets"], widgets);
        assert_eq!(after["jira"]["url"], json!("https://acme.atlassian.net"));
        // Remove what was written: the rest is exactly the file before, in its key order.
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
        assert_eq!(err.kind(), "Changed");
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

    #[test]
    fn a_missing_file_is_created_with_the_missing_baseline() {
        let f = fixture(None, None);
        write_global(
            &f.config,
            &[("claude.autoStart".into(), json!(false))],
            Expected::Version(None),
            None,
        )
        .unwrap();
        assert_eq!(
            value(&f.config),
            json!({ "claude": { "autoStart": false } })
        );
    }

    #[test]
    fn a_value_the_reader_would_not_accept_is_not_written() {
        let f = fixture(Some(FILE), None);
        for (key, bad) in [
            ("jira.url", json!("http://insecure")),
            (
                "workspace.widgets",
                json!([{ "id": "nope", "visible": true }]),
            ),
            ("terminal.scrollback", json!(-1)),
        ] {
            let err = write_global(
                &f.config,
                &[(key.into(), bad)],
                Expected::Version(version(&f.config)),
                None,
            )
            .unwrap_err();
            assert!(
                matches!(err, AppError::Invalid(ref m) if m.contains(key)),
                "{key}: {err:?}"
            );
            assert_eq!(
                fs::read_to_string(f.config.join("settings.json")).unwrap(),
                FILE
            );
        }
    }

    #[test]
    fn null_removes_a_key() {
        let f = fixture(
            Some(r#"{ "jira": { "url": "https://a.example", "email": "a@b" } }"#),
            None,
        );
        write_global(
            &f.config,
            &[
                ("jira.url".into(), serde_json::Value::Null),
                ("x.y".into(), serde_json::Value::Null),
            ],
            Expected::Version(version(&f.config)),
            None,
        )
        .unwrap();
        assert_eq!(value(&f.config), json!({ "jira": { "email": "a@b" } }));
    }

    #[test]
    fn keys_that_run_programs_are_not_writable_from_the_frontend() {
        for key in [
            "terminal.shell",
            "claude.path",
            "claude.autoInstall",
            "integration.autoInstall",
        ] {
            assert!(!settings::WRITABLE.contains(&key), "{key}");
        }
    }
}

#[test]
fn agent_poll_intervals_are_bounded_and_global_only() {
    // AC-M10-04 (T-M10-02).
    let f = fixture(
        Some(r#"{ "claude": { "pollSeconds": 30, "pollUnfocusedSeconds": 1 } }"#),
        Some(r#"{ "claude": { "pollSeconds": 5 } }"#),
    );
    let loaded = settings::load(Some(&f.config), Some(&f.root));
    assert_eq!(loaded.settings.claude.poll_seconds, 30);
    assert_eq!(loaded.settings.claude.poll_unfocused_seconds, 60);
    assert!(loaded
        .notices
        .iter()
        .any(|n| n.contains("claude.pollUnfocusedSeconds must be between 5 and 3600")));
    assert!(loaded
        .notices
        .iter()
        .any(|n| n.contains("claude.pollSeconds is only read from global settings")));
}

#[test]
fn show_excluded_and_the_agents_widget_settings_are_global_bounded_and_writable() {
    // Source 14: F14-07, F14-10, F14-14.
    let f = fixture(
        Some(
            r#"{ "explorer": { "showExcluded": true },
                 "workspace": { "agents": { "max": 500, "showCompleted": true } } }"#,
        ),
        Some(r#"{ "explorer": { "showExcluded": false } }"#),
    );
    let loaded = settings::load(Some(&f.config), Some(&f.root));
    assert!(loaded.settings.explorer.show_excluded);
    assert_eq!(loaded.settings.workspace.agents.max, 10);
    assert!(loaded.settings.workspace.agents.show_completed);
    assert!(loaded
        .notices
        .iter()
        .any(|n| n.contains("workspace.agents.max must be between 1 and 100")));
    assert!(loaded
        .notices
        .iter()
        .any(|n| n.contains("explorer.showExcluded is only read from global settings")));
    for key in [
        "explorer.showExcluded",
        "workspace.agents.max",
        "workspace.agents.showCompleted",
    ] {
        assert!(settings::WRITABLE.contains(&key), "{key}");
    }
}

#[test]
fn keeping_drafts_is_off_by_default_global_and_writable() {
    // J12, D-144: opt-in; a project's file cannot turn it on.
    let none = settings::load(Some(&fixture(None, None).config), None);
    assert!(!none.settings.documents.keep_drafts);
    let f = fixture(
        Some(r#"{ "documents": { "keepDrafts": true } }"#),
        Some(r#"{ "documents": { "keepDrafts": false } }"#),
    );
    let loaded = settings::load(Some(&f.config), Some(&f.root));
    assert!(loaded.settings.documents.keep_drafts);
    assert!(loaded
        .notices
        .iter()
        .any(|n| n.contains("documents.keepDrafts is only read from global settings")));
    let bad = settings::load(
        Some(&fixture(Some(r#"{ "documents": { "keepDrafts": "yes" } }"#), None).config),
        None,
    );
    assert!(!bad.settings.documents.keep_drafts);
    assert!(!bad.notices.is_empty());
    assert!(settings::WRITABLE.contains(&"documents.keepDrafts"));
}

#[test]
fn keyboard_shortcuts_are_global_validated_and_writable() {
    // D-108: only the changed ones; a bad entry refuses the whole map (the defaults stay) with a notice.
    let read = |json: &str| settings::load(Some(&fixture(Some(json), None).config), None);
    let ok = read(
        r#"{ "keyboard": { "shortcuts": { "toggleExplorer": "Ctrl+Alt+E", "selectProject": "Ctrl+Alt",
              "fontBigger": "Ctrl++", "quickOpen": "" } } }"#,
    );
    assert!(ok.notices.is_empty(), "{:?}", ok.notices);
    assert_eq!(
        ok.settings.keyboard.shortcuts["toggleExplorer"],
        "Ctrl+Alt+E"
    );
    assert_eq!(ok.settings.keyboard.shortcuts["quickOpen"], "");
    for bad in [
        r#"{ "keyboard": { "shortcuts": { "launchRockets": "Ctrl+R" } } }"#,
        r#"{ "keyboard": { "shortcuts": { "toggleExplorer": "Hyper+E" } } }"#,
        r#"{ "keyboard": { "shortcuts": { "selectProject": "Alt+1" } } }"#,
        r#"{ "keyboard": { "shortcuts": { "toggleExplorer": 3 } } }"#,
    ] {
        let loaded = read(bad);
        assert!(loaded.settings.keyboard.shortcuts.is_empty(), "{bad}");
        assert!(
            loaded
                .notices
                .iter()
                .any(|n| n.contains("keyboard.shortcuts")),
            "{bad}: {:?}",
            loaded.notices
        );
    }
    assert!(settings::WRITABLE.contains(&"keyboard.shortcuts"));
    assert_eq!(
        settings::shortcut_problem("openFolder", "Ctrl+Shift+N"),
        None
    );
    assert!(settings::shortcut_problem("openFolder", "Ctrl+").is_some());
}

#[test]
fn the_prompt_is_a_text_without_shell_expansions() {
    // D-106: empty is the shell's own prompt; the earlier switch still works, the text wins over it.
    let read = |json: &str| settings::load(Some(&fixture(Some(json), None).config), None);
    assert_eq!(read("{}").settings.terminal.prompt, "> ");
    assert_eq!(
        read(r#"{ "terminal": { "simplePrompt": false } }"#)
            .settings
            .terminal
            .prompt,
        ""
    );
    assert_eq!(
        read(r#"{ "terminal": { "simplePrompt": false, "prompt": "λ " } }"#)
            .settings
            .terminal
            .prompt,
        "λ "
    );
    assert_eq!(
        read(r#"{ "terminal": { "prompt": "" } }"#)
            .settings
            .terminal
            .prompt,
        ""
    );
    for bad in ["$(id) ", "`id` ", r"\u ", "a\u{1b}b"] {
        let json = serde_json::json!({ "terminal": { "prompt": bad } }).to_string();
        let loaded = read(&json);
        assert_eq!(loaded.settings.terminal.prompt, "> ", "{bad}");
        assert!(
            loaded.notices.iter().any(|n| n.contains("terminal.prompt")),
            "{bad}: {:?}",
            loaded.notices
        );
    }
    assert!(settings::WRITABLE.contains(&"terminal.prompt"));
    assert!(!settings::WRITABLE.contains(&"terminal.simplePrompt"));
}

#[test]
fn the_github_widget_settings_are_per_project_typed_and_writable() {
    // D-102, D-103: read from the project's file only; the global file's are reported and ignored.
    let f = fixture(
        Some(r#"{ "workspace": { "github": { "notifications": false } } }"#),
        Some(r#"{ "workspace": { "github": { "showOwner": false, "notifications": "no" } } }"#),
    );
    let loaded = settings::load(Some(&f.config), Some(&f.root));
    assert!(loaded.settings.workspace.github.notifications);
    assert!(!loaded.settings.workspace.github.show_owner);
    assert!(loaded.notices.iter().any(|n| n.contains(
        "workspace.github.notifications is only read from a project's .kodare/settings.json"
    )));
    assert!(loaded
        .notices
        .iter()
        .any(|n| n.contains("workspace.github.notifications") && n.contains("true or false")));
    // Without a project: the defaults.
    let global = settings::load(Some(&f.config), None);
    assert!(global.settings.workspace.github.notifications);
    assert!(global.settings.workspace.github.show_owner);
    assert_eq!(global.project_version, None);
    assert!(loaded.project_version.is_some());
    for key in [
        "workspace.github.notifications",
        "workspace.github.showOwner",
    ] {
        assert!(settings::PROJECT_WRITABLE.contains(&key), "{key}");
        assert!(!settings::WRITABLE.contains(&key), "{key}");
    }
}

#[test]
fn including_git_ignored_files_is_a_project_setting_off_by_default() {
    // H9, D-137: `search.includeIgnored` only from the project's file; the global file's is reported and ignored.
    let f = fixture(
        Some(r#"{ "search": { "includeIgnored": true } }"#),
        Some(r#"{ "search": { "includeIgnored": true } }"#),
    );
    let loaded = settings::load(Some(&f.config), Some(&f.root));
    assert!(loaded.settings.search.include_ignored);
    assert!(loaded.notices.iter().any(
        |n| n.contains("search.includeIgnored is only read from a project's .kodare/settings.json")
    ));
    assert!(
        !settings::load(Some(&f.config), None)
            .settings
            .search
            .include_ignored
    );
    let f = fixture(None, Some(r#"{ "search": { "includeIgnored": "yes" } }"#));
    let loaded = settings::load(Some(&f.config), Some(&f.root));
    assert!(!loaded.settings.search.include_ignored);
    assert!(loaded
        .notices
        .iter()
        .any(|n| n.contains("search.includeIgnored") && n.contains("true or false")));
    assert!(settings::PROJECT_WRITABLE.contains(&"search.includeIgnored"));
    assert!(!settings::WRITABLE.contains(&"search.includeIgnored"));
}

mod write_project {
    use super::*;
    use kodare_lib::fs::backup::{project_scope, Store};
    use kodare_lib::settings::{write_project, Expected};
    use serde_json::json;

    #[test]
    fn writes_the_widgets_choices_and_refuses_a_bad_value() {
        // D-109.
        let f = fixture(None, None);
        write_project(
            &f.root,
            &[
                (
                    "workspace.widgets".into(),
                    json!([{ "id": "agents", "visible": false }]),
                ),
                ("jira.projects".into(), json!(["KOD"])),
            ],
            Expected::Version(None),
            None,
        )
        .unwrap();
        let own = settings::load(Some(&f.config), Some(&f.root)).settings;
        assert_eq!(own.workspace.widgets[0].id, "agents");
        assert_eq!(own.jira.projects, ["KOD"]);
        let err = write_project(
            &f.root,
            &[("workspace.agents.max".into(), json!(0))],
            Expected::Any,
            None,
        )
        .unwrap_err();
        assert!(
            matches!(err, kodare_lib::error::AppError::Invalid(_)),
            "{err:?}"
        );
    }

    #[test]
    fn writes_the_jira_site_and_the_workspace_folder() {
        // D-111.
        let f = fixture(None, None);
        write_project(
            &f.root,
            &[
                ("jira.url".into(), json!("https://team.atlassian.net")),
                ("jira.email".into(), json!("me@team.se")),
                ("jira.refreshMinutes".into(), json!(10)),
                ("aiWorkspace.directory".into(), json!("docs/ai")),
            ],
            Expected::Version(None),
            None,
        )
        .unwrap();
        let own = settings::load(Some(&f.config), Some(&f.root)).settings;
        assert_eq!(own.jira.url.as_deref(), Some("https://team.atlassian.net"));
        assert_eq!(own.jira.refresh_minutes, 10);
        assert_eq!(
            own.ai_workspace.project_directory.as_deref(),
            Some("docs/ai")
        );
        for (key, bad) in [
            ("aiWorkspace.directory", json!("a\nb")),
            ("aiWorkspace.directory", json!("x".repeat(4097))),
            ("jira.url", json!("http://team.example")),
        ] {
            let err =
                write_project(&f.root, &[(key.into(), bad)], Expected::Any, None).unwrap_err();
            assert!(
                matches!(err, kodare_lib::error::AppError::Invalid(_)),
                "{key}: {err:?}"
            );
        }
    }

    #[test]
    fn null_removes_the_projects_own_choice_and_the_global_one_applies() {
        // D-110: "Use the global widget settings".
        let f = fixture(
            Some(r#"{ "workspace": { "agents": { "max": 20 } } }"#),
            Some(r#"{ "workspace": { "agents": { "max": 3 } }, "jira": { "projects": ["KOD"] } }"#),
        );
        write_project(
            &f.root,
            &[
                ("workspace.agents.max".into(), json!(null)),
                ("jira.projects".into(), json!(null)),
                ("workspace.widgets".into(), json!(null)),
            ],
            Expected::Any,
            None,
        )
        .unwrap();
        let own = settings::load(Some(&f.config), Some(&f.root)).settings;
        assert_eq!(own.workspace.agents.max, 20);
        assert!(own.jira.projects.is_empty());
    }

    #[test]
    fn writes_the_project_file_keeping_other_keys_and_backs_it_up() {
        let f = fixture(None, Some("{\"explorer\": {\"exclude\": [\"target\"]}}\n"));
        let before = settings::load(Some(&f.config), Some(&f.root));
        let store = Store::at(f.config.join("backups"));
        let version = write_project(
            &f.root,
            &[("workspace.github.showOwner".into(), json!(false))],
            Expected::Version(before.project_version.clone()),
            Some(&store),
        )
        .unwrap();
        let after = settings::load(Some(&f.config), Some(&f.root));
        assert!(!after.settings.workspace.github.show_owner);
        assert_eq!(after.settings.explorer.exclude, vec!["target".to_string()]);
        assert_eq!(after.project_version, Some(version));
        // Keyed by its path in the project (PR-A-02): the editor's backups of `.kodare/settings.json` are the same
        // series, and a top-level `settings.json` of the project's own keeps a series of its own.
        assert_eq!(
            Path::new(settings::PROJECT_SETTINGS_BACKUP_KEY),
            Path::new(kodare_lib::project::registry::KODARE_DIR).join(settings::SETTINGS_FILE)
        );
        assert_eq!(
            Path::new(settings::SHARED_CONFIG_BACKUP_KEY),
            Path::new(kodare_lib::project::registry::KODARE_DIR).join(settings::SHARED_CONFIG_FILE)
        );
        let list = store
            .list(
                &project_scope(&f.root),
                Path::new(settings::PROJECT_SETTINGS_BACKUP_KEY),
            )
            .unwrap();
        assert_eq!(list.len(), 1);
        assert!(store
            .list(&project_scope(&f.root), Path::new("settings.json"))
            .unwrap()
            .is_empty());
        // The old baseline no longer matches: refused, the file untouched.
        let err = write_project(
            &f.root,
            &[("workspace.github.notifications".into(), json!(false))],
            Expected::Version(before.project_version),
            None,
        )
        .unwrap_err();
        assert!(
            matches!(err, kodare_lib::error::AppError::Changed(_)),
            "{err:?}"
        );
    }

    #[test]
    fn creates_a_missing_kodare_folder_and_refuses_a_bad_value() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("proj");
        fs::create_dir(&root).unwrap();
        write_project(
            &root,
            &[("workspace.github.notifications".into(), json!(false))],
            Expected::Version(None),
            None,
        )
        .unwrap();
        let loaded = settings::load(None, Some(&root));
        assert!(!loaded.settings.workspace.github.notifications);
        assert!(write_project(
            &root,
            &[("workspace.github.showOwner".into(), json!("no"))],
            Expected::Any,
            None,
        )
        .is_err());
    }

    #[test]
    fn a_symlinked_kodare_folder_or_file_is_not_written_through() {
        let dir = tempfile::tempdir().unwrap();
        let outside = dir.path().join("outside");
        fs::create_dir_all(&outside).unwrap();
        let root = dir.path().join("proj");
        fs::create_dir(&root).unwrap();
        symlink(&outside, root.join(".kodare")).unwrap();
        let patch = [("workspace.github.notifications".to_string(), json!(false))];
        assert!(write_project(&root, &patch, Expected::Any, None).is_err());
        assert!(!outside.join("settings.json").exists());
        let root2 = dir.path().join("proj2");
        fs::create_dir_all(root2.join(".kodare")).unwrap();
        fs::write(outside.join("target.json"), "{}").unwrap();
        symlink(
            outside.join("target.json"),
            root2.join(".kodare/settings.json"),
        )
        .unwrap();
        assert!(write_project(&root2, &patch, Expected::Any, None).is_err());
        assert_eq!(
            fs::read_to_string(outside.join("target.json")).unwrap(),
            "{}"
        );
    }
}

#[test]
fn jira_filter_and_interval_are_validated_and_the_filter_is_per_project() {
    // T-M11-02 (REQ-JIRA-02, -05); the filter per project since D-109.
    let f = fixture(
        Some(
            r#"{ "jira": { "statusCategories": ["To Do"], "projects": ["ABC", "X_1"], "refreshMinutes": 0 } }"#,
        ),
        Some(r#"{ "jira": { "projects": ["OWN"] } }"#),
    );
    let loaded = settings::load(Some(&f.config), Some(&f.root));
    // The project's keys replace the global ones; what it leaves out stays global.
    assert_eq!(loaded.settings.jira.status_categories, ["To Do"]);
    assert_eq!(loaded.settings.jira.projects, ["OWN"]);
    assert_eq!(loaded.settings.jira.refresh_minutes, 5);
    assert!(loaded
        .notices
        .iter()
        .any(|n| n.contains("jira.refreshMinutes must be between 1 and 1440")));
    let global = settings::load(Some(&f.config), None);
    assert_eq!(global.settings.jira.projects, ["ABC", "X_1"]);
    // A project's filter is validated as the global one.
    let f = fixture(
        None,
        Some(r#"{ "jira": { "projects": ["abc) OR 1=1"], "statusCategories": [] } }"#),
    );
    let loaded = settings::load(Some(&f.config), Some(&f.root));
    assert_eq!(loaded.settings.jira, settings::JiraSettings::default());
    assert_eq!(loaded.notices.len(), 2, "{:?}", loaded.notices);
    let f = fixture(
        Some(r#"{ "jira": { "statusCategories": ["Doing"], "projects": ["abc) OR 1=1"] } }"#),
        None,
    );
    let loaded = settings::load(Some(&f.config), None);
    assert_eq!(loaded.settings.jira, settings::JiraSettings::default());
    assert_eq!(loaded.notices.len(), 2, "{:?}", loaded.notices);
}

#[test]
fn invalid_jira_values_are_not_written() {
    // F-M11-R-02.
    use kodare_lib::settings::{write_global, Expected};
    use serde_json::json;
    for (key, bad) in [
        ("jira.url", json!("http://acme.atlassian.net")),
        ("jira.statusCategories", json!([])),
        ("jira.refreshMinutes", json!(0)),
        ("jira.projects", json!(["abc"])),
    ] {
        let f = fixture(Some("{}"), None);
        let v = settings::load(Some(&f.config), None).global_version;
        let r = write_global(
            &f.config,
            &[(key.into(), bad.clone())],
            Expected::Version(v),
            None,
        );
        assert!(r.is_err(), "{key} = {bad} was written");
        assert_eq!(
            fs::read_to_string(f.config.join("settings.json")).unwrap(),
            "{}"
        );
    }
}

#[test]
fn a_jira_url_whose_host_differs_when_parsed_is_rejected() {
    // F-M11-S-02: `\` is a path separator to the request's URL parser.
    let f = fixture(
        Some(r#"{ "jira": { "url": "https://evil.example\\.atlassian.net" } }"#),
        None,
    );
    let loaded = settings::load(Some(&f.config), None);
    assert_eq!(loaded.settings.jira.url, None);
    assert!(loaded
        .notices
        .iter()
        .any(|n| n.contains("jira.url must be an https:// address")));
    let f = fixture(
        Some(r#"{ "jira": { "url": "https://Acme.Atlassian.net:443/" } }"#),
        None,
    );
    assert!(settings::load(Some(&f.config), None)
        .settings
        .jira
        .url
        .is_some());
}

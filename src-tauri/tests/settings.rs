//! T-M1-03 — global and project settings (AC-M1-19, AC-M1-26).

use kodare_core::platform::os::symlink;
use std::fs;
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
        fs::write(root.join(".kodare").join("settings.json"), p).unwrap();
    }
    Fixture {
        _dir: dir,
        config,
        root,
    }
}

/// T-INV-50 (DEC-000014 `archive`): `decisions.archiveAfterDays` — default 30, 0..3650, global only and writable.
#[test]
fn the_decision_archive_days_are_read_global_only_and_bounded() {
    let load = |global: &str| settings::load(Some(&fixture(Some(global), None).config), None);
    assert_eq!(
        settings::load(Some(&fixture(None, None).config), None)
            .settings
            .decisions
            .archive_after_days,
        30
    );
    for days in [0, 7, 3650] {
        let loaded = load(&format!(
            r#"{{ "decisions": {{ "archiveAfterDays": {days} }} }}"#
        ));
        assert!(loaded.notices.is_empty(), "{:?}", loaded.notices);
        assert_eq!(loaded.settings.decisions.archive_after_days, days);
    }
    for bad in ["3651", "-1", "\"30\"", "1.5"] {
        let loaded = load(&format!(
            r#"{{ "decisions": {{ "archiveAfterDays": {bad} }} }}"#
        ));
        assert_eq!(loaded.settings.decisions.archive_after_days, 30, "{bad}");
        assert!(
            loaded
                .notices
                .iter()
                .any(|n| n.contains("decisions.archiveAfterDays")),
            "{bad}: {:?}",
            loaded.notices
        );
    }
    assert!(settings::WRITABLE.contains(&"decisions.archiveAfterDays"));
    assert!(!settings::PROJECT_WRITABLE.contains(&"decisions.archiveAfterDays"));
    let f = fixture(None, Some(r#"{ "decisions": { "archiveAfterDays": 1 } }"#));
    let loaded = settings::load(Some(&f.config), Some(&f.root));
    assert_eq!(loaded.settings.decisions.archive_after_days, 30);
}

/// TASK-000050: `tasks.archiveAfterDays` — as the decisions': default 30, 0..3650, global only and writable.
#[test]
fn the_task_archive_days_are_read_global_only_and_bounded() {
    let load = |global: &str| settings::load(Some(&fixture(Some(global), None).config), None);
    assert_eq!(
        settings::load(Some(&fixture(None, None).config), None)
            .settings
            .tasks
            .archive_after_days,
        30
    );
    for days in [0, 7, 3650] {
        let loaded = load(&format!(
            r#"{{ "tasks": {{ "archiveAfterDays": {days} }} }}"#
        ));
        assert!(loaded.notices.is_empty(), "{:?}", loaded.notices);
        assert_eq!(loaded.settings.tasks.archive_after_days, days);
    }
    for bad in ["3651", "-1", "\"30\"", "1.5"] {
        let loaded = load(&format!(
            r#"{{ "tasks": {{ "archiveAfterDays": {bad} }} }}"#
        ));
        assert_eq!(loaded.settings.tasks.archive_after_days, 30, "{bad}");
        assert!(
            loaded
                .notices
                .iter()
                .any(|n| n.contains("tasks.archiveAfterDays")),
            "{bad}: {:?}",
            loaded.notices
        );
    }
    assert!(settings::WRITABLE.contains(&"tasks.archiveAfterDays"));
    assert!(!settings::PROJECT_WRITABLE.contains(&"tasks.archiveAfterDays"));
    let f = fixture(None, Some(r#"{ "tasks": { "archiveAfterDays": 1 } }"#));
    let loaded = settings::load(Some(&f.config), Some(&f.root));
    assert_eq!(loaded.settings.tasks.archive_after_days, 30);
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
            "terminal": { "fontSize": 13.0, "scrollback": 10000, "shell": null, "prompt": "> ", "focusReturn": true,
                          "fontFamily": "", "cursorStyle": "block", "cursorBlink": true },
            "explorer": { "exclude": [], "showExcluded": false, "showKodareFolder": false },
            "search": { "includeIgnored": false },
            "aiWorkspace": { "defaultDirectory": "workspace", "projectDirectory": null },
            "claude": { "autoStart": true, "autoInstall": true, "path": null, "args": [], "argsEditable": true,
                        "resumeFromWorklog": true,
                        "pollSeconds": 15, "pollUnfocusedSeconds": 60, "notifyWaiting": false,
                        "followTheme": true,
                        "models": ["default", "opus", "sonnet", "haiku", "fable"],
                        "efforts": ["low", "medium", "high", "xhigh", "max", "auto"] },
            "workspace": { "widgets": [
                { "id": "decisions", "visible": true },
                { "id": "tasks", "visible": true },
                { "id": "jira", "visible": false },
                { "id": "github", "visible": true },
                { "id": "git", "visible": true },
                { "id": "agents", "visible": true },
                { "id": "claude", "visible": true },
                { "id": "activity", "visible": false },
                { "id": "changelog", "visible": false },
                { "id": "tasksTab", "visible": true },
                { "id": "decisionsTab", "visible": true }
            ], "agents": { "max": 10, "showCompleted": false },
               "github": { "notifications": true, "showOwner": true, "repos": null } },
            "jira": { "url": null, "email": null, "statusCategories": ["To Do", "In Progress"],
                      "projects": [], "refreshMinutes": 5, "jql": null },
            "keyboard": { "shortcuts": {} },
            "documents": { "keepDrafts": false, "fontFamily": "", "fontSize": 13.0, "defaultMode": "view",
                           "indentWith": "auto", "tabWidth": 4, "inlineBlame": true, "scrollPastEnd": true, "minimap": true,
                           "openIn": "panel" },
            "appearance": { "theme": "system", "zoom": 100 },
            "updates": { "check": false },
            "integration": { "autoInstall": false },
            "rendering": { "safe": false },
            "decisions": { "archiveAfterDays": 30, "tellClaude": true },
            "tasks": { "archiveAfterDays": 30 }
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

    // An absolute path on this platform (`/opt/…` has no drive on Windows).
    let path = if cfg!(windows) {
        r"C:\opt\claude\claude.exe"
    } else {
        "/opt/claude/bin/claude"
    };
    let global = serde_json::json!({ "claude": { "path": path } }).to_string();
    let f = fixture(Some(&global), None);
    let c = settings::load(Some(&f.config), None).settings.claude;
    assert_eq!(c.path.as_deref(), Some(path));
}

#[test]
fn all_keys_are_read_and_unknown_sections_ignored() {
    // AC-M1-19, AC-M1-26; `integration.autoInstall` is a setting again (SET-02, TASK-000071): global only.
    let f = fixture(
        Some(
            r#"{ "terminal": { "fontSize": 15, "scrollback": 5000, "shell": "/bin/zsh" },
                 "explorer": { "exclude": ["target"] },
                 "aiWorkspace": { "defaultDirectory": "ai" },
                 "integration": { "autoInstall": true },
                 "theme": "light" }"#,
        ),
        Some(r#"{ "aiWorkspace": { "directory": "shared-ai" }, "editor": {} }"#),
    );
    let loaded = settings::load(Some(&f.config), Some(&f.root));
    assert!(loaded.notices.is_empty(), "{:?}", loaded.notices);
    let v = serde_json::to_value(&loaded.settings).unwrap();
    assert_eq!(v["integration"]["autoInstall"], true, "{v}");
    let s = loaded.settings;
    assert_eq!(s.terminal.font_size, 15.0);
    assert_eq!(s.terminal.scrollback, 5000);
    assert_eq!(s.terminal.shell.as_deref(), Some("/bin/zsh"));
    assert_eq!(s.explorer.exclude, vec!["target"]);
    assert_eq!(s.ai_workspace.default_directory, "ai");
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
    let project = f.root.join(".kodare").join("settings.json");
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
            r#"{ "explorer": ["node_modules"], "terminal": 14, "documents": true, "aiWorkspace": "ai" }"#,
        ),
        Some(r#"{ "aiWorkspace": "x" }"#),
    );
    let loaded = settings::load(Some(&f.config), Some(&f.root));
    let n = &loaded.notices;
    assert_eq!(n.len(), 5, "{n:?}"); // terminal reported once although three keys live under it
    let global = f.config.join("settings.json").display().to_string();
    let project = f
        .root
        .join(".kodare")
        .join("settings.json")
        .display()
        .to_string();
    for parent in ["explorer", "terminal", "documents", "aiWorkspace"] {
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
                 "claude": { "autoInstall": true },
                 "aiWorkspace": { "defaultDirectory": "elsewhere" } }"#,
        ),
    );
    let loaded = settings::load(Some(&f.config), Some(&f.root));
    assert_eq!(loaded.settings, defaults());
    let project = f
        .root
        .join(".kodare")
        .join("settings.json")
        .display()
        .to_string();
    for key in [
        "terminal.shell",
        "terminal.fontSize",
        "terminal.scrollback",
        "claude.autoInstall",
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
    symlink(&target, f.root.join(".kodare").join("settings.json")).unwrap();
    symlink(&target, f.config.join("settings.json")).unwrap();

    let global_only = settings::load(Some(&f.config), None);
    assert!(global_only.notices.is_empty());
    assert_eq!(global_only.settings.explorer.exclude, vec!["linked"]);

    let with_project = settings::load(Some(&f.config), Some(&f.root));
    assert_eq!(with_project.notices.len(), 1);
    assert!(with_project.notices[0].contains("symbolic link"));
    // Loading never touches the user's files: the project symlink is left in place.
    assert!(
        fs::symlink_metadata(f.root.join(".kodare").join("settings.json"))
            .unwrap()
            .file_type()
            .is_symlink()
    );
}

#[test]
fn wrong_types_fall_back_per_key_with_notices_naming_file_and_key() {
    // AC-M1-26: invalid types fall back with a notice; valid keys in the same file still apply.
    let f = fixture(
        Some(
            r#"{ "updates": { "check": "yes" },
                 "aiWorkspace": { "defaultDirectory": 7 },
                 "explorer": { "exclude": ["keep-me"] } }"#,
        ),
        Some(r#"{ "aiWorkspace": { "directory": false } }"#),
    );
    let loaded = settings::load(Some(&f.config), Some(&f.root));
    let n = &loaded.notices;
    assert_eq!(n.len(), 3, "{n:?}");
    let global = f.config.join("settings.json").display().to_string();
    let project = f
        .root
        .join(".kodare")
        .join("settings.json")
        .display()
        .to_string();
    assert!(n
        .iter()
        .any(|m| m.contains(&global) && m.contains("updates.check")));
    assert!(n
        .iter()
        .any(|m| m.contains(&global) && m.contains("aiWorkspace.defaultDirectory")));
    assert!(n
        .iter()
        .any(|m| m.contains(&project) && m.contains("aiWorkspace.directory")));
    let s = loaded.settings;
    assert!(!s.updates.check);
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
    let project = f
        .root
        .join(".kodare")
        .join("settings.json")
        .display()
        .to_string();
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
        kodare_core::platform::os::symlink(&real, global_settings_path(dir.path())).unwrap();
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
        kodare_core::platform::os::symlink(dir.path().join("missing-target.json"), &link).unwrap();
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
    fs::write(f.root.join(".kodare").join("settings.json"), "{ oops").unwrap();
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
            ("tasks", true),
            ("github", true),
            ("agents", true),
            ("claude", true),
            ("activity", true),
            ("changelog", true),
            ("tasksTab", true),
            ("decisionsTab", true),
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
        // The default: all of them, shown, in the documented order (REQ-WS-04).
        assert_eq!(
            ids(&defaults())
                .iter()
                .map(|(i, _)| i.as_str())
                .collect::<Vec<_>>(),
            settings::WIDGET_IDS
        );
    }

    /// TASK-000051: the Tasks and Decisions tabs have entries of their own; a list without them (written before)
    /// keeps what it showed — each tab as its widget —, and a list with them shows each on its own.
    #[test]
    fn the_tasks_and_decisions_tabs_follow_their_widget_until_set_on_their_own() {
        let visible = |s: &settings::EffectiveSettings, id: &str| {
            s.workspace
                .widgets
                .iter()
                .find(|w| w.id == id)
                .map(|w| w.visible)
        };
        let old = fixture(
            Some(
                r#"{ "workspace": { "widgets": [
                    { "id": "tasks", "visible": false },
                    { "id": "decisions", "visible": true } ] } }"#,
            ),
            None,
        );
        let loaded = settings::load(Some(&old.config), None);
        assert!(loaded.notices.is_empty(), "{:?}", loaded.notices);
        assert_eq!(visible(&loaded.settings, "tasksTab"), Some(false));
        assert_eq!(visible(&loaded.settings, "decisionsTab"), Some(true));
        // A list that names neither widget: both tabs shown, as the widgets are.
        let none = fixture(
            Some(r#"{ "workspace": { "widgets": [{ "id": "git", "visible": false }] } }"#),
            None,
        );
        let loaded = settings::load(Some(&none.config), None);
        assert_eq!(visible(&loaded.settings, "tasksTab"), Some(true));
        assert_eq!(visible(&loaded.settings, "decisionsTab"), Some(true));
        // Set on their own: a widget hidden, its tab shown, and the other way round.
        let own = fixture(
            Some(
                r#"{ "workspace": { "widgets": [
                    { "id": "tasks", "visible": false },
                    { "id": "tasksTab", "visible": true },
                    { "id": "decisions", "visible": true },
                    { "id": "decisionsTab", "visible": false } ] } }"#,
            ),
            None,
        );
        let loaded = settings::load(Some(&own.config), None);
        assert!(loaded.notices.is_empty(), "{:?}", loaded.notices);
        assert_eq!(visible(&loaded.settings, "tasks"), Some(false));
        assert_eq!(visible(&loaded.settings, "tasksTab"), Some(true));
        assert_eq!(visible(&loaded.settings, "decisions"), Some(true));
        assert_eq!(visible(&loaded.settings, "decisionsTab"), Some(false));
        // A project's own list (D-109) is read the same way.
        let project = fixture(
            None,
            Some(r#"{ "workspace": { "widgets": [{ "id": "decisions", "visible": false }] } }"#),
        );
        let loaded = settings::load(Some(&project.config), Some(&project.root));
        assert_eq!(visible(&loaded.settings, "decisionsTab"), Some(false));
        assert_eq!(visible(&loaded.settings, "tasksTab"), Some(true));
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
        let project = f
            .root
            .join(".kodare")
            .join("settings.json")
            .display()
            .to_string();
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
        // Created the user's only (SEC-09).
        let mode = kodare_core::platform::os::mode_of(
            &fs::metadata(f.config.join("settings.json")).unwrap(),
        );
        assert_eq!(mode & 0o777, 0o600);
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
        for key in ["terminal.shell", "claude.path", "claude.autoInstall"] {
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
fn the_update_check_is_off_by_default_global_and_writable() {
    // T-INV-27, DEC-000016 `update_notice`: opt-in; a project's file cannot turn it on.
    let none = settings::load(Some(&fixture(None, None).config), None);
    assert!(!none.settings.updates.check);
    let f = fixture(
        Some(r#"{ "updates": { "check": true } }"#),
        Some(r#"{ "updates": { "check": false } }"#),
    );
    let loaded = settings::load(Some(&f.config), Some(&f.root));
    assert!(loaded.settings.updates.check);
    assert!(loaded
        .notices
        .iter()
        .any(|n| n.contains("updates.check is only read from global settings")));
    let project_only = fixture(None, Some(r#"{ "updates": { "check": true } }"#));
    assert!(
        !settings::load(Some(&project_only.config), Some(&project_only.root))
            .settings
            .updates
            .check
    );
    let bad = settings::load(
        Some(&fixture(Some(r#"{ "updates": { "check": "yes" } }"#), None).config),
        None,
    );
    assert!(!bad.settings.updates.check);
    assert!(!bad.notices.is_empty());
    assert!(settings::WRITABLE.contains(&"updates.check"));
}

#[test]
fn notify_waiting_is_off_by_default_global_and_writable() {
    // T-INV-19, DEC-000014 `claude_waiting`: the desktop notification is opt-in; a project's file cannot turn it on.
    let none = settings::load(Some(&fixture(None, None).config), None);
    assert!(!none.settings.claude.notify_waiting);
    let f = fixture(
        Some(r#"{ "claude": { "notifyWaiting": true } }"#),
        Some(r#"{ "claude": { "notifyWaiting": false } }"#),
    );
    let loaded = settings::load(Some(&f.config), Some(&f.root));
    assert!(loaded.settings.claude.notify_waiting);
    assert!(loaded
        .notices
        .iter()
        .any(|n| n.contains("claude.notifyWaiting is only read from global settings")));
    let bad = settings::load(
        Some(&fixture(Some(r#"{ "claude": { "notifyWaiting": "yes" } }"#), None).config),
        None,
    );
    assert!(!bad.settings.claude.notify_waiting);
    assert!(!bad.notices.is_empty());
    assert!(settings::WRITABLE.contains(&"claude.notifyWaiting"));
}

#[test]
fn tell_claude_is_on_by_default_global_and_writable() {
    // T-DEC-07, DEC-000014 `tell_claude` = auto: the line after an answer is on by default and can be switched off;
    // a project's file cannot change it.
    let none = settings::load(Some(&fixture(None, None).config), None);
    assert!(none.settings.decisions.tell_claude);
    let f = fixture(
        Some(r#"{ "decisions": { "tellClaude": false } }"#),
        Some(r#"{ "decisions": { "tellClaude": true } }"#),
    );
    let loaded = settings::load(Some(&f.config), Some(&f.root));
    assert!(!loaded.settings.decisions.tell_claude);
    assert!(loaded
        .notices
        .iter()
        .any(|n| n.contains("decisions.tellClaude is only read from global settings")));
    let bad = settings::load(
        Some(&fixture(Some(r#"{ "decisions": { "tellClaude": "no" } }"#), None).config),
        None,
    );
    assert!(bad.settings.decisions.tell_claude);
    assert!(!bad.notices.is_empty());
    assert!(settings::WRITABLE.contains(&"decisions.tellClaude"));
    assert!(!settings::PROJECT_WRITABLE.contains(&"decisions.tellClaude"));
}

mod claude_args {
    //! TASK-000114: Claude Code's start arguments (`claude.args`).
    use super::*;
    use serde_json::json;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|a| (*a).to_owned()).collect()
    }

    #[test]
    fn none_by_default_global_only_and_editable() {
        let none = settings::load(Some(&fixture(None, None).config), None);
        assert!(none.settings.claude.args.is_empty());
        assert!(none.settings.claude.args_editable);
        // A project's file cannot change how Claude Code runs.
        let f = fixture(
            Some(r#"{ "claude": { "args": ["--model", "opus"] } }"#),
            Some(r#"{ "claude": { "args": ["--mcp-config", "x.json"] } }"#),
        );
        let loaded = settings::load(Some(&f.config), Some(&f.root));
        assert_eq!(loaded.settings.claude.args, args(&["--model", "opus"]));
        assert!(loaded.settings.claude.args_editable);
        assert!(loaded
            .notices
            .iter()
            .any(|n| n.contains("claude.args is only read from global settings")));
        assert!(settings::WRITABLE.contains(&"claude.args"));
        assert!(!settings::PROJECT_WRITABLE.contains(&"claude.args"));
    }

    #[test]
    fn hand_edited_arguments_are_read_as_given_but_not_editable_in_settings() {
        let f = fixture(
            Some(r#"{ "claude": { "args": ["--mcp-config", "/a b/mcp.json", "--model=opus"] } }"#),
            None,
        );
        let loaded = settings::load(Some(&f.config), None);
        assert_eq!(
            loaded.settings.claude.args,
            args(&["--mcp-config", "/a b/mcp.json", "--model=opus"])
        );
        assert!(!loaded.settings.claude.args_editable);
        assert!(loaded.notices.is_empty(), "{:?}", loaded.notices);
    }

    #[test]
    fn what_cannot_be_passed_unchanged_is_refused_with_a_notice() {
        let long = "x".repeat(settings::CLAUDE_ARG_LEN_MAX + 1);
        let many = vec!["--verbose"; settings::CLAUDE_ARGS_MAX + 1];
        for (value, why) in [
            (json!("--model opus"), "must be an array of strings"),
            (json!(["--model", 5]), "must be an array of strings"),
            (json!([""]), "empty argument"),
            (json!(["a\u{0}b"]), "control character"),
            (json!(["a\nb"]), "control character"),
            (json!(["a\u{1b}[31m"]), "control character"),
            (json!(["a\\b"]), "backslash"),
            (json!([long]), "characters"),
            (json!(many), "at most 32 arguments"),
        ] {
            let f = fixture(
                Some(&json!({ "claude": { "args": value } }).to_string()),
                None,
            );
            let loaded = settings::load(Some(&f.config), None);
            assert!(loaded.settings.claude.args.is_empty(), "{value}");
            assert!(
                loaded
                    .notices
                    .iter()
                    .any(|n| n.contains("claude.args") && n.contains(why)),
                "{value}: {:?}",
                loaded.notices
            );
        }
        assert_eq!(
            settings::claude_args_problem(&args(&["--verbose"; 32])),
            None
        );
    }

    #[test]
    fn settings_writes_only_arguments_that_run_no_program_and_skip_no_question() {
        // D-077: the frontend's write; a hand-edited file may hold anything the reader takes.
        for ok in [
            &[][..],
            &["--model", "opus"][..],
            &["--model=claude-opus-5-5", "--effort", "high"][..],
            &["--permission-mode", "plan", "--verbose"][..],
            &["--permission-mode=default", "--model", "opus[1m]"][..],
        ] {
            assert_eq!(
                settings::claude_args_settings_problem(&args(ok)),
                None,
                "{ok:?}"
            );
            assert_eq!(
                settings::claude_args_write_problem(&json!(ok)),
                None,
                "{ok:?}"
            );
        }
        for (bad, named) in [
            (&["--settings", "{}"][..], "\"--settings\""),
            (&["--mcp-config", "x.json"][..], "\"--mcp-config\""),
            (
                &["--dangerously-skip-permissions"][..],
                "\"--dangerously-skip-permissions\"",
            ),
            (
                &["--permission-mode", "acceptEdits"][..],
                "\"--permission-mode acceptEdits\"",
            ),
            (
                &["--permission-mode=bypassPermissions"][..],
                "\"--permission-mode=bypassPermissions\"",
            ),
            (&["--model", "--settings"][..], "\"--model --settings\""),
            (&["--model"][..], "\"--model\""),
            (&["--model", "a b"][..], "\"--model a b\""),
            (&["--verbose", "hello"][..], "\"hello\""),
            (&["--allowedTools", "Bash"][..], "\"--allowedTools\""),
        ] {
            let why = settings::claude_args_settings_problem(&args(bad));
            assert!(
                why.as_deref().is_some_and(|w| w.contains(named)),
                "{bad:?}: {why:?}"
            );
            assert!(
                settings::claude_args_write_problem(&json!(bad)).is_some(),
                "{bad:?}"
            );
        }
        // Removing the key may always be written; a value the reader refuses is refused by it.
        assert_eq!(
            settings::claude_args_write_problem(&serde_json::Value::Null),
            None
        );
        assert!(settings::claude_args_write_problem(&json!(["a\\b"]))
            .is_some_and(|w| w.contains("backslash")));
    }

    #[test]
    fn a_written_value_round_trips_through_the_preserving_write() {
        use settings::{write_global, Expected};
        let f = fixture(Some(r#"{ "claude": { "autoStart": true } }"#), None);
        write_global(
            &f.config,
            &[("claude.args".into(), json!(["--model", "opus"]))],
            Expected::Any,
            None,
        )
        .unwrap();
        let loaded = settings::load(Some(&f.config), None);
        assert_eq!(loaded.settings.claude.args, args(&["--model", "opus"]));
        assert!(loaded.settings.claude.auto_start);
        // An empty argument is not written (the reader's check).
        assert!(write_global(
            &f.config,
            &[("claude.args".into(), json!(["--model", ""]))],
            Expected::Any,
            None,
        )
        .is_err());
    }
}

#[test]
fn follow_theme_is_on_by_default_global_and_writable() {
    // T-THEME-d, DEC-000017 `claude_theme`: Kodare changes Claude Code's theme unless turned off; global only.
    let none = settings::load(Some(&fixture(None, None).config), None);
    assert!(none.settings.claude.follow_theme);
    let f = fixture(
        Some(r#"{ "claude": { "followTheme": false } }"#),
        Some(r#"{ "claude": { "followTheme": true } }"#),
    );
    let loaded = settings::load(Some(&f.config), Some(&f.root));
    assert!(!loaded.settings.claude.follow_theme);
    assert!(loaded
        .notices
        .iter()
        .any(|n| n.contains("claude.followTheme is only read from global settings")));
    let bad = settings::load(
        Some(&fixture(Some(r#"{ "claude": { "followTheme": "no" } }"#), None).config),
        None,
    );
    assert!(bad.settings.claude.follow_theme);
    assert!(!bad.notices.is_empty());
    assert!(settings::WRITABLE.contains(&"claude.followTheme"));
}

#[test]
fn claude_widget_model_and_effort_lists_default_validate_and_are_global() {
    // T-INV-79, WB-07, D-288: the lists the Claude widget offers; today's choices by default; a project's file cannot
    // change them; an entry that is not a plain name (it is typed after `/model `) refuses the whole list.
    let none = settings::load(Some(&fixture(None, None).config), None);
    assert_eq!(none.settings.claude.models, settings::DEFAULT_CLAUDE_MODELS);
    assert_eq!(
        none.settings.claude.efforts,
        settings::DEFAULT_CLAUDE_EFFORTS
    );
    let f = fixture(
        Some(
            r#"{ "claude": { "models": ["opus", "claude-opus-5-5", "opus[1m]"], "efforts": ["low", "high"] } }"#,
        ),
        Some(r#"{ "claude": { "models": ["haiku"] } }"#),
    );
    let loaded = settings::load(Some(&f.config), Some(&f.root));
    assert_eq!(
        loaded.settings.claude.models,
        ["opus", "claude-opus-5-5", "opus[1m]"]
    );
    assert_eq!(loaded.settings.claude.efforts, ["low", "high"]);
    assert!(loaded
        .notices
        .iter()
        .any(|n| n.contains("claude.models is only read from global settings")));
    for bad in [
        r#"{ "claude": { "models": [] } }"#,
        r#"{ "claude": { "models": ["opus", "opus"] } }"#,
        r#"{ "claude": { "models": ["opus sonnet"] } }"#,
        r#"{ "claude": { "models": ["opus\r/clear"] } }"#,
        r#"{ "claude": { "models": "opus" } }"#,
    ] {
        let loaded = settings::load(Some(&fixture(Some(bad), None).config), None);
        assert_eq!(
            loaded.settings.claude.models,
            settings::DEFAULT_CLAUDE_MODELS,
            "{bad}"
        );
        assert!(
            loaded.notices.iter().any(|n| n.contains("claude.models")),
            "{bad}"
        );
    }
    assert!(settings::WRITABLE.contains(&"claude.models"));
    assert!(settings::WRITABLE.contains(&"claude.efforts"));
}

#[test]
fn focus_return_is_on_by_default_global_and_writable() {
    // T-UX-01, DEC-000017: a setting, on by default; a project's file cannot change it.
    let none = settings::load(Some(&fixture(None, None).config), None);
    assert!(none.settings.terminal.focus_return);
    let f = fixture(
        Some(r#"{ "terminal": { "focusReturn": false } }"#),
        Some(r#"{ "terminal": { "focusReturn": true } }"#),
    );
    let loaded = settings::load(Some(&f.config), Some(&f.root));
    assert!(!loaded.settings.terminal.focus_return);
    assert!(loaded
        .notices
        .iter()
        .any(|n| n.contains("terminal.focusReturn is only read from global settings")));
    let bad = settings::load(
        Some(&fixture(Some(r#"{ "terminal": { "focusReturn": "no" } }"#), None).config),
        None,
    );
    assert!(bad.settings.terminal.focus_return);
    assert!(!bad.notices.is_empty());
    assert!(settings::WRITABLE.contains(&"terminal.focusReturn"));
}

#[test]
fn the_theme_follows_the_system_by_default_global_validated_and_writable() {
    // T-THEME-c (TH-02, D-198, DEC-000017): `appearance.theme` = dark | light | system; default system since
    // T-THEME-e (DEC-000017 `theme_default`; dark before, D-193).
    use settings::ThemePreference;
    let none = settings::load(Some(&fixture(None, None).config), None);
    assert_eq!(none.settings.appearance.theme, ThemePreference::System);
    assert_eq!(
        serde_json::to_value(&none.settings).unwrap()["appearance"]["theme"],
        "system"
    );
    for (value, want) in [
        ("dark", ThemePreference::Dark),
        ("light", ThemePreference::Light),
        ("system", ThemePreference::System),
    ] {
        let f = fixture(
            Some(&format!(r#"{{ "appearance": {{ "theme": "{value}" }} }}"#)),
            None,
        );
        let loaded = settings::load(Some(&f.config), None);
        assert_eq!(loaded.settings.appearance.theme, want);
        assert!(loaded.notices.is_empty(), "{:?}", loaded.notices);
        assert_eq!(
            serde_json::to_value(&loaded.settings).unwrap()["appearance"]["theme"],
            value
        );
    }
    // A project's file cannot change it.
    let f = fixture(
        Some(r#"{ "appearance": { "theme": "light" } }"#),
        Some(r#"{ "appearance": { "theme": "dark" } }"#),
    );
    let loaded = settings::load(Some(&f.config), Some(&f.root));
    assert_eq!(loaded.settings.appearance.theme, ThemePreference::Light);
    assert!(loaded
        .notices
        .iter()
        .any(|n| n.contains("appearance.theme is only read from global settings")));
    // An unknown value or type: the default, with a notice naming the choices.
    for bad in [r#""Dark""#, r#""sepia""#, "true", "1"] {
        let loaded = settings::load(
            Some(
                &fixture(
                    Some(&format!(r#"{{ "appearance": {{ "theme": {bad} }} }}"#)),
                    None,
                )
                .config,
            ),
            None,
        );
        assert_eq!(loaded.settings.appearance.theme, ThemePreference::System);
        assert!(
            loaded
                .notices
                .iter()
                .any(|n| n.contains(r#"appearance.theme must be "dark", "light" or "system""#)),
            "{bad}: {:?}",
            loaded.notices
        );
    }
    // An edit that makes it unusable keeps the previous value (F-T-M4-05-01).
    let f = fixture(Some(r#"{ "appearance": { "theme": "light" } }"#), None);
    settings::load(Some(&f.config), None);
    fs::write(
        f.config.join("settings.json"),
        r#"{ "appearance": { "theme": "blue" } }"#,
    )
    .unwrap();
    let kept = settings::load(Some(&f.config), None);
    assert_eq!(kept.settings.appearance.theme, ThemePreference::Light);
    assert!(kept
        .notices
        .iter()
        .any(|n| n.contains("appearance.theme") && n.contains("keeping the previous value")));
    // A top-level "theme" stays an unknown key (theme.md section 4).
    let top = settings::load(
        Some(&fixture(Some(r#"{ "theme": "light" }"#), None).config),
        None,
    );
    assert_eq!(top.settings.appearance.theme, ThemePreference::System);
    assert!(settings::WRITABLE.contains(&"appearance.theme"));
}

#[test]
fn the_theme_written_from_settings_is_checked_like_a_read() {
    // T-THEME-c: Settings › General › Appearance writes it; a value the reader would not take is refused.
    let f = fixture(None, None);
    settings::write_global(
        &f.config,
        &[("appearance.theme".into(), serde_json::json!("light"))],
        settings::Expected::Any,
        None,
    )
    .unwrap();
    assert_eq!(
        settings::load(Some(&f.config), None)
            .settings
            .appearance
            .theme,
        settings::ThemePreference::Light
    );
    assert!(settings::write_global(
        &f.config,
        &[("appearance.theme".into(), serde_json::json!("auto"))],
        settings::Expected::Any,
        None,
    )
    .is_err());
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
fn the_panel_focus_shortcuts_are_shortcuts_like_the_others() {
    // T-INV-56 (UX-01, D-198): F6 / Shift+F6 cycle the panels; the one-panel keys are off by default and may be set.
    let read = |json: &str| settings::load(Some(&fixture(Some(json), None).config), None);
    let ok = read(
        r#"{ "keyboard": { "shortcuts": { "nextPanel": "F7", "previousPanel": "Shift+F7",
              "focusExplorer": "Ctrl+Alt+E", "focusPersonal": "Alt+F2", "focusDocuments": "" } } }"#,
    );
    assert!(ok.notices.is_empty(), "{:?}", ok.notices);
    assert_eq!(ok.settings.keyboard.shortcuts["previousPanel"], "Shift+F7");
    assert_eq!(ok.settings.keyboard.shortcuts["focusDocuments"], "");
    // Shift alone is no modifier for a plain key (D-229), only for a function key.
    let bad = read(r#"{ "keyboard": { "shortcuts": { "nextPanel": "Shift+N" } } }"#);
    assert!(bad.settings.keyboard.shortcuts.is_empty());
    assert_eq!(
        settings::shortcut_problem("previousPanel", "Shift+F6"),
        None
    );
}

#[test]
fn the_prompt_is_a_text_without_shell_expansions() {
    // D-106: empty is the shell's own prompt; the earlier switch still works, the text wins over it.
    let read = |json: &str| settings::load(Some(&fixture(Some(json), None).config), None);
    // "> " stays the default for every configuration, new ones too (DEC-000015 `prompt_default`: on_all).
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
        "workspace.github.repos",
    ] {
        assert!(settings::PROJECT_WRITABLE.contains(&key), "{key}");
        assert!(!settings::WRITABLE.contains(&key), "{key}");
    }
}

#[test]
fn the_github_widget_repositories_are_ticked_per_project_and_checked() {
    // TASK-000031: unset, the root's own (None); a list of at most 5 different `owner/name`; an empty list ticks none.
    let f = fixture(None, Some("{}"));
    assert_eq!(
        settings::load(Some(&f.config), Some(&f.root))
            .settings
            .workspace
            .github
            .repos,
        None
    );
    let f = fixture(
        Some(r#"{ "workspace": { "github": { "repos": ["octo/global"] } } }"#),
        Some(r#"{ "workspace": { "github": { "repos": ["octo/hello", "me/lib.rs"] } } }"#),
    );
    let loaded = settings::load(Some(&f.config), Some(&f.root));
    assert_eq!(
        loaded.settings.workspace.github.repos,
        Some(vec!["octo/hello".to_string(), "me/lib.rs".to_string()])
    );
    assert!(loaded.notices.iter().any(|n| n
        .contains("workspace.github.repos is only read from a project's .kodare/settings.json")));
    let f = fixture(
        None,
        Some(r#"{ "workspace": { "github": { "repos": [] } } }"#),
    );
    assert_eq!(
        settings::load(Some(&f.config), Some(&f.root))
            .settings
            .workspace
            .github
            .repos,
        Some(vec![])
    );
    for bad in [
        r#""octo/hello""#,
        r#"["octo"]"#,
        r#"["../x"]"#,
        r#"["octo/hello", "OCTO/Hello"]"#,
        r#"["a/1", "a/2", "a/3", "a/4", "a/5", "a/6"]"#,
    ] {
        let f = fixture(
            None,
            Some(&format!(
                r#"{{ "workspace": {{ "github": {{ "repos": {bad} }} }} }}"#
            )),
        );
        let loaded = settings::load(Some(&f.config), Some(&f.root));
        assert_eq!(loaded.settings.workspace.github.repos, None, "{bad}");
        assert!(
            loaded
                .notices
                .iter()
                .any(|n| n.contains("workspace.github.repos")),
            "{bad}: {:?}",
            loaded.notices
        );
    }
    // config.json does not hold it (it is this machine's choice): reported there, ignored.
    let f = fixture(None, Some("{}"));
    fs::write(
        f.root.join(".kodare").join("config.json"),
        r#"{ "workspace": { "github": { "repos": ["octo/hello"] } } }"#,
    )
    .unwrap();
    let loaded = settings::load(Some(&f.config), Some(&f.root));
    assert_eq!(loaded.settings.workspace.github.repos, None);
    assert!(loaded
        .notices
        .iter()
        .any(|n| n.contains("workspace.github.repos is not shared through config.json")));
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
    fn a_project_sets_its_own_jql_and_a_bad_one_is_refused() {
        // TASK-000004 (WA-25): project only; one line, at most 2000 characters.
        let f = fixture(None, None);
        write_project(
            &f.root,
            &[("jira.jql".into(), json!("sprint in openSprints()"))],
            Expected::Version(None),
            None,
        )
        .unwrap();
        let own = settings::load(Some(&f.config), Some(&f.root)).settings;
        assert_eq!(own.jira.jql.as_deref(), Some("sprint in openSprints()"));
        for bad in [json!(""), json!("a\nb"), json!("x".repeat(2001)), json!(3)] {
            let err = write_project(
                &f.root,
                &[("jira.jql".into(), bad.clone())],
                Expected::Any,
                None,
            )
            .unwrap_err();
            assert!(
                matches!(err, kodare_lib::error::AppError::Invalid(_)),
                "{bad}: {err:?}"
            );
        }
        // The global file cannot set it (project only), and without it the built query is used.
        assert!(settings::load(Some(&f.config), None)
            .settings
            .jira
            .jql
            .is_none());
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
        // TASK-000031: the ticked repositories, checked as the reader checks them; null removes the key (the root's).
        write_project(
            &root,
            &[(
                "workspace.github.repos".into(),
                json!(["octo/hello", "octo/lib"]),
            )],
            Expected::Any,
            None,
        )
        .unwrap();
        assert_eq!(
            settings::load(None, Some(&root))
                .settings
                .workspace
                .github
                .repos,
            Some(vec!["octo/hello".to_string(), "octo/lib".to_string()])
        );
        assert!(write_project(
            &root,
            &[("workspace.github.repos".into(), json!(["not a repo"]))],
            Expected::Any,
            None,
        )
        .is_err());
        write_project(
            &root,
            &[("workspace.github.repos".into(), serde_json::Value::Null)],
            Expected::Any,
            None,
        )
        .unwrap();
        assert_eq!(
            settings::load(None, Some(&root))
                .settings
                .workspace
                .github
                .repos,
            None
        );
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

/// T-INV-73 (SET-08, DOC-06, UX-15; D-197, D-198): the zoom, the fonts, the cursor and the default text mode.
mod look {
    use super::*;
    use settings::{CursorStyle, TextMode};

    const KEYS: &[&str] = &[
        "appearance.zoom",
        "terminal.fontFamily",
        "terminal.cursorStyle",
        "terminal.cursorBlink",
        "documents.fontFamily",
        "documents.fontSize",
        "documents.defaultMode",
    ];

    fn load(global: &str) -> settings::SettingsLoaded {
        settings::load(Some(&fixture(Some(global), None).config), None)
    }

    fn noticed(loaded: &settings::SettingsLoaded, text: &str) -> bool {
        loaded.notices.iter().any(|n| n.contains(text))
    }

    /// TASK-000090 (DEC-000042 `setting`): where files open — the panel by default, the Documents window when asked;
    /// global only and writable; anything else is refused with a notice.
    #[test]
    fn documents_open_in_the_panel_or_the_window() {
        use settings::OpenIn;
        let s = settings::load(Some(&fixture(None, None).config), None).settings;
        assert_eq!(s.documents.open_in, OpenIn::Panel);
        let loaded = load(r#"{ "documents": { "openIn": "window" } }"#);
        assert!(loaded.notices.is_empty(), "{:?}", loaded.notices);
        assert_eq!(loaded.settings.documents.open_in, OpenIn::Window);
        assert_eq!(
            serde_json::to_value(&loaded.settings).unwrap()["documents"]["openIn"],
            "window"
        );
        for bad in [r#""Window""#, r#""tab""#, "true"] {
            let loaded = load(&format!(r#"{{ "documents": {{ "openIn": {bad} }} }}"#));
            assert_eq!(loaded.settings.documents.open_in, OpenIn::Panel);
            assert!(
                noticed(&loaded, r#"documents.openIn must be "panel" or "window""#),
                "{bad}: {:?}",
                loaded.notices
            );
        }
        assert!(settings::WRITABLE.contains(&"documents.openIn"));
        assert!(!settings::PROJECT_WRITABLE.contains(&"documents.openIn"));
        // A project's file cannot choose it.
        let f = fixture(None, Some(r#"{ "documents": { "openIn": "window" } }"#));
        let loaded = settings::load(Some(&f.config), Some(&f.root));
        assert_eq!(loaded.settings.documents.open_in, OpenIn::Panel);
    }

    #[test]
    fn defaults_are_100_percent_the_monospace_font_a_blinking_block_and_view() {
        let s = settings::load(Some(&fixture(None, None).config), None).settings;
        assert_eq!(s.appearance.zoom, 100);
        assert_eq!(s.terminal.font_family, "");
        assert_eq!(s.terminal.cursor_style, CursorStyle::Block);
        assert!(s.terminal.cursor_blink);
        assert_eq!(s.documents.font_family, "");
        assert_eq!(s.documents.font_size, 13.0);
        assert_eq!(s.documents.default_mode, TextMode::View);
    }

    #[test]
    fn every_key_is_read_global_only_and_writable() {
        let loaded = load(
            r#"{ "appearance": { "zoom": 150 },
                 "terminal": { "fontFamily": " \"Fira Code\", monospace ", "cursorStyle": "bar",
                               "cursorBlink": false },
                 "documents": { "fontFamily": "JetBrains Mono", "fontSize": 15.5, "defaultMode": "edit" } }"#,
        );
        assert!(loaded.notices.is_empty(), "{:?}", loaded.notices);
        let s = &loaded.settings;
        assert_eq!(s.appearance.zoom, 150);
        // Trimmed.
        assert_eq!(s.terminal.font_family, "\"Fira Code\", monospace");
        assert_eq!(s.terminal.cursor_style, CursorStyle::Bar);
        assert!(!s.terminal.cursor_blink);
        assert_eq!(s.documents.font_family, "JetBrains Mono");
        assert_eq!(s.documents.font_size, 15.5);
        assert_eq!(s.documents.default_mode, TextMode::Edit);
        let v = serde_json::to_value(s).unwrap();
        assert_eq!(v["terminal"]["cursorStyle"], "bar");
        assert_eq!(v["documents"]["defaultMode"], "edit");
        for key in KEYS {
            assert!(settings::WRITABLE.contains(key), "{key} writable");
            assert!(
                !settings::PROJECT_WRITABLE.contains(key),
                "{key} global only"
            );
        }
        // A project's file cannot set them.
        let f = fixture(
            Some(r#"{ "appearance": { "zoom": 150 } }"#),
            Some(
                r#"{ "appearance": { "zoom": 200 }, "terminal": { "fontFamily": "x" },
                     "documents": { "defaultMode": "edit" } }"#,
            ),
        );
        let loaded = settings::load(Some(&f.config), Some(&f.root));
        assert_eq!(loaded.settings.appearance.zoom, 150);
        assert_eq!(loaded.settings.terminal.font_family, "");
        assert_eq!(loaded.settings.documents.default_mode, TextMode::View);
        for key in [
            "appearance.zoom",
            "terminal.fontFamily",
            "documents.defaultMode",
        ] {
            assert!(
                noticed(&loaded, &format!("{key} is only read from global settings")),
                "{key}: {:?}",
                loaded.notices
            );
        }
    }

    #[test]
    fn the_zoom_and_the_editor_font_size_are_bounded() {
        for (zoom, ok) in [(49, false), (50, true), (300, true), (301, false)] {
            let loaded = load(&format!(r#"{{ "appearance": {{ "zoom": {zoom} }} }}"#));
            assert_eq!(
                loaded.settings.appearance.zoom,
                if ok { zoom } else { 100 },
                "{zoom}"
            );
            assert_eq!(
                noticed(&loaded, "appearance.zoom must be between 50 and 300"),
                !ok
            );
        }
        for bad in ["1.5", "\"125\"", "-10"] {
            let loaded = load(&format!(r#"{{ "appearance": {{ "zoom": {bad} }} }}"#));
            assert_eq!(loaded.settings.appearance.zoom, 100, "{bad}");
            assert!(!loaded.notices.is_empty(), "{bad}");
        }
        for (size, ok) in [(5.5, false), (6.0, true), (72.0, true), (73.0, false)] {
            let loaded = load(&format!(r#"{{ "documents": {{ "fontSize": {size} }} }}"#));
            assert_eq!(
                loaded.settings.documents.font_size,
                if ok { size } else { 13.0 }
            );
            assert_eq!(
                noticed(&loaded, "documents.fontSize must be between 6 and 72"),
                !ok
            );
        }
    }

    #[test]
    fn a_font_family_cannot_end_the_css_value_and_is_bounded() {
        assert_eq!(settings::font_family_problem(""), None);
        assert_eq!(
            settings::font_family_problem("\"Fira Code\", 'Noto Sans Mono', monospace"),
            None
        );
        for bad in [
            "a; color: red",
            "a}",
            "a{",
            "<b>",
            "a\\62",
            "a\nb",
            "a\u{7}",
        ] {
            assert!(settings::font_family_problem(bad).is_some(), "{bad:?}");
        }
        assert!(settings::font_family_problem(&"a".repeat(200)).is_none());
        assert!(settings::font_family_problem(&"a".repeat(201)).is_some());
        for key in ["terminal", "documents"] {
            let loaded = load(&format!(
                r#"{{ "{key}": {{ "fontFamily": "Mono; x: y" }} }}"#
            ));
            assert!(
                noticed(&loaded, &format!("{key}.fontFamily may not contain")),
                "{:?}",
                loaded.notices
            );
            let loaded = load(&format!(r#"{{ "{key}": {{ "fontFamily": 12 }} }}"#));
            assert!(noticed(&loaded, &format!("{key}.fontFamily")));
        }
        let s =
            load(r#"{ "terminal": { "fontFamily": "a}" }, "documents": { "fontFamily": "b{" } }"#)
                .settings;
        assert_eq!(
            (
                s.terminal.font_family.as_str(),
                s.documents.font_family.as_str()
            ),
            ("", "")
        );
    }

    #[test]
    fn the_cursor_and_the_mode_take_their_choices_only() {
        for (value, want) in [
            ("block", CursorStyle::Block),
            ("bar", CursorStyle::Bar),
            ("underline", CursorStyle::Underline),
        ] {
            let loaded = load(&format!(
                r#"{{ "terminal": {{ "cursorStyle": "{value}" }} }}"#
            ));
            assert_eq!(loaded.settings.terminal.cursor_style, want);
        }
        for bad in [r#""Bar""#, r#""beam""#, "true"] {
            let loaded = load(&format!(r#"{{ "terminal": {{ "cursorStyle": {bad} }} }}"#));
            assert_eq!(loaded.settings.terminal.cursor_style, CursorStyle::Block);
            assert!(
                noticed(
                    &loaded,
                    r#"terminal.cursorStyle must be "block", "bar" or "underline""#
                ),
                "{bad}: {:?}",
                loaded.notices
            );
        }
        let loaded = load(r#"{ "terminal": { "cursorBlink": "no" } }"#);
        assert!(loaded.settings.terminal.cursor_blink);
        assert!(noticed(&loaded, "terminal.cursorBlink"));
        for bad in [r#""raw""#, r#""Edit""#, "1"] {
            let loaded = load(&format!(r#"{{ "documents": {{ "defaultMode": {bad} }} }}"#));
            assert_eq!(loaded.settings.documents.default_mode, TextMode::View);
            assert!(
                noticed(&loaded, r#"documents.defaultMode must be "view" or "edit""#),
                "{bad}: {:?}",
                loaded.notices
            );
        }
    }

    #[test]
    fn an_edit_that_makes_a_value_unusable_keeps_the_previous_one() {
        let f = fixture(
            Some(
                r#"{ "appearance": { "zoom": 150 }, "terminal": { "fontFamily": "Iosevka", "cursorStyle": "bar",
                     "cursorBlink": false }, "documents": { "fontFamily": "Hack", "fontSize": 16,
                     "defaultMode": "edit" } }"#,
            ),
            None,
        );
        settings::load(Some(&f.config), None);
        fs::write(
            f.config.join("settings.json"),
            r#"{ "appearance": { "zoom": 5 }, "terminal": { "fontFamily": "a;b", "cursorStyle": "x",
                 "cursorBlink": 1 }, "documents": { "fontFamily": "{", "fontSize": 0, "defaultMode": "y" } }"#,
        )
        .unwrap();
        let s = settings::load(Some(&f.config), None).settings;
        assert_eq!(s.appearance.zoom, 150);
        assert_eq!(s.terminal.font_family, "Iosevka");
        assert_eq!(s.terminal.cursor_style, CursorStyle::Bar);
        assert!(!s.terminal.cursor_blink);
        assert_eq!(s.documents.font_family, "Hack");
        assert_eq!(s.documents.font_size, 16.0);
        assert_eq!(s.documents.default_mode, TextMode::Edit);
    }

    #[test]
    fn the_settings_view_writes_them_and_refuses_bad_values() {
        use kodare_lib::settings::{write_global, Expected};
        use serde_json::json;
        let f = fixture(Some("{}"), None);
        write_global(
            &f.config,
            &[
                ("appearance.zoom".into(), json!(125)),
                ("terminal.fontFamily".into(), json!("Iosevka")),
                ("documents.defaultMode".into(), json!("edit")),
            ],
            Expected::Any,
            None,
        )
        .unwrap();
        let s = settings::load(Some(&f.config), None).settings;
        assert_eq!(s.appearance.zoom, 125);
        assert_eq!(s.terminal.font_family, "Iosevka");
        assert_eq!(s.documents.default_mode, TextMode::Edit);
        for (key, bad) in [
            ("appearance.zoom", json!(1000)),
            ("terminal.fontFamily", json!("a}")),
            ("terminal.cursorStyle", json!("beam")),
            ("documents.fontSize", json!(100)),
        ] {
            assert!(
                write_global(&f.config, &[(key.into(), bad)], Expected::Any, None).is_err(),
                "{key}"
            );
        }
        // The zoom keys are shortcuts like the others.
        for id in ["zoomIn", "zoomOut", "zoomReset"] {
            assert!(settings::SHORTCUT_IDS.contains(&id));
        }
    }
}

/// T-INV-55: the settings fixes (SET-02, SET-04, SET-05, SET-09, STAB-18, BUG-02).
mod settings_fixes {
    use super::*;
    use kodare_lib::settings::{write_global, write_project, Expected};
    use serde_json::json;

    fn global_text(f: &Fixture) -> String {
        fs::read_to_string(f.config.join("settings.json")).unwrap()
    }

    #[test]
    fn removing_a_setting_keeps_the_order_of_the_others() {
        // BUG-02: `Map::remove` swapped the last key into the removed one's place.
        let f = fixture(
            Some(
                r#"{ "terminal": { "fontSize": 14, "scrollback": 100, "prompt": "$ x", "cursorBlink": false },
                     "updates": { "check": true } }"#,
            ),
            None,
        );
        write_global(
            &f.config,
            &[("terminal.fontSize".into(), serde_json::Value::Null)],
            Expected::Any,
            None,
        )
        .unwrap();
        let v: serde_json::Value = serde_json::from_str(&global_text(&f)).unwrap();
        let keys: Vec<&String> = v["terminal"].as_object().unwrap().keys().collect();
        assert_eq!(keys, ["scrollback", "prompt", "cursorBlink"]);
        let top: Vec<&String> = v.as_object().unwrap().keys().collect();
        assert_eq!(top, ["terminal", "updates"]);
        // The same in a project's file.
        let f = fixture(
            None,
            Some(
                r#"{ "search": { "includeIgnored": true }, "workspace": { "agents": { "max": 3 } }, "x": 1 }"#,
            ),
        );
        write_project(
            &f.root,
            &[("search.includeIgnored".into(), serde_json::Value::Null)],
            Expected::Any,
            None,
        )
        .unwrap();
        let v: serde_json::Value = serde_json::from_slice(
            &fs::read(f.root.join(".kodare").join("settings.json")).unwrap(),
        )
        .unwrap();
        let top: Vec<&String> = v.as_object().unwrap().keys().collect();
        assert_eq!(top, ["search", "workspace", "x"]);
    }

    #[test]
    fn a_write_is_refused_by_the_key_not_by_text_naming_it() {
        // STAB-18 (F-M9-Q-03): another key's notice that names the written key does not refuse the write ...
        let f = fixture(
            Some(r#"{ "keyboard": { "shortcuts": { "terminal.fontSize": "Ctrl+X" } } }"#),
            None,
        );
        let loaded = settings::load(Some(&f.config), None);
        assert!(
            loaded
                .notices
                .iter()
                .any(|n| n.contains("keyboard.shortcuts") && n.contains("terminal.fontSize")),
            "{:?}",
            loaded.notices
        );
        write_global(
            &f.config,
            &[("terminal.fontSize".into(), json!(16))],
            Expected::Any,
            None,
        )
        .unwrap();
        assert_eq!(
            settings::load(Some(&f.config), None)
                .settings
                .terminal
                .font_size,
            16.0
        );
        // ... while the written key's own problem does, with the reader's words, also one it would only partly use.
        let err = write_global(
            &f.config,
            &[("terminal.fontSize".into(), json!(500))],
            Expected::Any,
            None,
        )
        .unwrap_err();
        assert!(
            err.to_string()
                .contains("terminal.fontSize must be between"),
            "{err}"
        );
        let err = write_global(
            &f.config,
            &[("explorer.exclude".into(), json!(["target", ""]))],
            Expected::Any,
            None,
        )
        .unwrap_err();
        assert!(err.to_string().contains("explorer.exclude"), "{err}");
        assert!(!global_text(&f).contains("target"));
        // A parent that is not an object refuses its keys.
        let f = fixture(Some(r#"{ "terminal": 3 }"#), None);
        assert!(write_global(
            &f.config,
            &[("terminal.prompt".into(), json!("> "))],
            Expected::Any,
            None
        )
        .is_err());
    }

    #[test]
    fn a_shortcut_needs_ctrl_alt_or_meta_unless_it_is_a_function_key() {
        // SET-04: a bare key (or Shift with one) would be taken from every terminal and text field.
        for bad in [
            "B",
            "Shift+B",
            "Space",
            "Shift+Space",
            "Enter",
            "Escape",
            "F0",
            "F25",
            "F01",
        ] {
            assert!(
                settings::shortcut_problem("toggleExplorer", bad).is_some(),
                "{bad}"
            );
        }
        for good in [
            "Ctrl+B",
            "Alt+Space",
            "Meta+K",
            "Ctrl+Shift+Space",
            "F11",
            "Shift+F5",
            "F24",
        ] {
            assert_eq!(
                settings::shortcut_problem("toggleExplorer", good),
                None,
                "{good}"
            );
        }
        assert_eq!(settings::shortcut_problem("toggleFullscreen", ""), None);
        let loaded = settings::load(
            Some(
                &fixture(
                    Some(r#"{ "keyboard": { "shortcuts": { "quickOpen": "P" } } }"#),
                    None,
                )
                .config,
            ),
            None,
        );
        assert!(loaded.settings.keyboard.shortcuts.is_empty());
        assert!(
            loaded
                .notices
                .iter()
                .any(|n| n.contains("quickOpen needs Ctrl, Alt or Meta")),
            "{:?}",
            loaded.notices
        );
    }

    #[test]
    fn unknown_keys_in_known_sections_are_reported_with_a_suggestion() {
        // SET-09 (D-198, amends AC-M1-19): known sections only; unknown top-level names stay silent.
        let f = fixture(
            Some(
                r#"{ "terminal": { "fontSzie": 14, "fontSize": 15 },
                     "claude": { "autoStrat": false },
                     "workspace": { "agents": { "maxx": 3 } },
                     "keyboard": { "shortcuts": {} },
                     "appearance": { "colour": "red" },
                     "integration": { "autoInstall": true },
                     "other": { "x": 1 } }"#,
            ),
            Some(r#"{ "search": { "includeIgnord": true } }"#),
        );
        fs::write(
            f.root.join(".kodare").join("config.json"),
            r#"{ "jira": { "urll": "https://a.atlassian.net" } }"#,
        )
        .unwrap();
        let loaded = settings::load(Some(&f.config), Some(&f.root));
        let n = &loaded.notices;
        let global = f.config.join("settings.json").display().to_string();
        let has = |file: &str, text: &str| n.iter().any(|m| m.contains(file) && m.contains(text));
        assert!(
            has(&global, "terminal.fontSzie is not a Kodare setting; ignored (did you mean terminal.fontSize?)"),
            "{n:?}"
        );
        assert!(has(
            &global,
            "claude.autoStrat is not a Kodare setting; ignored (did you mean claude.autoStart?)"
        ));
        assert!(has(&global, "workspace.agents.maxx is not a Kodare setting; ignored (did you mean workspace.agents.max?)"));
        assert!(has(
            &global,
            "appearance.colour is not a Kodare setting; ignored."
        ));
        assert!(has(
            &f.root
                .join(".kodare")
                .join("settings.json")
                .display()
                .to_string(),
            "search.includeIgnord is not a Kodare setting"
        ));
        assert!(has(
            &f.root
                .join(".kodare")
                .join("config.json")
                .display()
                .to_string(),
            "jira.urll is not a Kodare setting"
        ));
        assert_eq!(n.len(), 6, "{n:?}");
        assert!(!n
            .iter()
            .any(|m| m.contains("integration") || m.contains("other")));
        // The known keys still apply.
        assert_eq!(loaded.settings.terminal.font_size, 15.0);
    }

    #[test]
    fn the_settings_files_are_named_with_whether_they_exist() {
        // SET-05: Settings shows where each file is.
        let f = fixture(Some("{}"), None);
        let files = settings::settings_files_of(Some(&f.config), Some(&f.root));
        let global = files.global.unwrap();
        assert_eq!(
            global.path,
            f.config.join("settings.json").display().to_string()
        );
        assert!(global.exists);
        let project = files.project.unwrap();
        assert_eq!(
            project.path,
            f.root
                .join(".kodare")
                .join("settings.json")
                .display()
                .to_string()
        );
        assert!(!project.exists);
        assert!(!files.shared.unwrap().exists);
        let none = settings::settings_files_of(None, None);
        assert!(none.global.is_none() && none.project.is_none() && none.shared.is_none());
    }
}

/// T-INV-61 (DOC-02, D-197): `documents.tabWidth`, the editor's tab width.
mod tab_width {
    use super::*;
    use kodare_lib::settings::{write_global, Expected};
    use serde_json::json;

    fn load(global: &str) -> settings::SettingsLoaded {
        settings::load(Some(&fixture(Some(global), None).config), None)
    }

    #[test]
    fn defaults_to_4_and_is_writable_globally_and_per_project() {
        assert_eq!(load("{}").settings.documents.tab_width, 4);
        let loaded = load(r#"{ "documents": { "tabWidth": 8 } }"#);
        assert!(loaded.notices.is_empty(), "{:?}", loaded.notices);
        assert_eq!(loaded.settings.documents.tab_width, 8);
        assert!(settings::WRITABLE.contains(&"documents.tabWidth"));
        // TASK-000103: a project may set its own (mod indentation).
        assert!(settings::PROJECT_WRITABLE.contains(&"documents.tabWidth"));
        let f = fixture(None, Some(r#"{ "documents": { "tabWidth": 2 } }"#));
        let loaded = settings::load(Some(&f.config), Some(&f.root));
        assert!(loaded.notices.is_empty(), "{:?}", loaded.notices);
        assert_eq!(loaded.settings.documents.tab_width, 2);
    }

    #[test]
    fn refuses_values_outside_1_to_16() {
        for bad in ["0", "17", "2.5", r#""4""#, "-1"] {
            let loaded = load(&format!(r#"{{ "documents": {{ "tabWidth": {bad} }} }}"#));
            assert_eq!(loaded.settings.documents.tab_width, 4, "{bad}");
            assert!(
                loaded
                    .notices
                    .iter()
                    .any(|n| n.contains("documents.tabWidth")),
                "{bad}: {:?}",
                loaded.notices
            );
        }
        let f = fixture(Some("{}"), None);
        write_global(
            &f.config,
            &[("documents.tabWidth".into(), json!(2))],
            Expected::Any,
            None,
        )
        .unwrap();
        assert_eq!(
            settings::load(Some(&f.config), None)
                .settings
                .documents
                .tab_width,
            2
        );
        assert!(write_global(
            &f.config,
            &[("documents.tabWidth".into(), json!(0))],
            Expected::Any,
            None
        )
        .is_err());
    }
}

/// TASK-000103 (DEC-000049): the indentation — `documents.indentWith` and `documents.tabWidth` — globally and per
/// project; a project's own value wins over the global one, the local file over config.json, and both are shareable.
mod indentation {
    use super::*;
    use kodare_lib::settings::{write_global, write_project, Expected, IndentWith, ProjectSource};
    use serde_json::json;

    fn shared(f: &Fixture, text: &str) {
        fs::write(f.root.join(".kodare").join("config.json"), text).unwrap();
    }

    #[test]
    fn indent_with_defaults_to_auto_and_both_keys_are_writable_and_shareable() {
        let f = fixture(None, None);
        let loaded = settings::load(Some(&f.config), Some(&f.root));
        assert_eq!(loaded.settings.documents.indent_with, IndentWith::Auto);
        assert_eq!(
            loaded.shared.unwrap().documents,
            settings::ProjectDocuments::default()
        );
        for key in ["documents.indentWith", "documents.tabWidth"] {
            assert!(settings::WRITABLE.contains(&key), "{key}");
            assert!(settings::PROJECT_WRITABLE.contains(&key), "{key}");
            assert!(settings::PROJECT_OVERRIDES.contains(&key), "{key}");
            assert!(settings::SHAREABLE.contains(&key), "{key}");
        }
        for (value, want) in [
            ("auto", IndentWith::Auto),
            ("tabs", IndentWith::Tabs),
            ("spaces", IndentWith::Spaces),
        ] {
            let f = fixture(
                Some(&format!(
                    r#"{{ "documents": {{ "indentWith": "{value}" }} }}"#
                )),
                None,
            );
            let loaded = settings::load(Some(&f.config), None);
            assert!(loaded.notices.is_empty(), "{:?}", loaded.notices);
            assert_eq!(loaded.settings.documents.indent_with, want);
        }
    }

    #[test]
    fn a_bad_value_falls_back_with_a_notice_in_every_file_and_is_never_written() {
        for bad in [r#""tab""#, "true", "4", r#""Spaces""#] {
            let text = format!(r#"{{ "documents": {{ "indentWith": {bad}, "tabWidth": 0 }} }}"#);
            let f = fixture(Some(&text), Some(&text));
            shared(&f, &text);
            let loaded = settings::load(Some(&f.config), Some(&f.root));
            assert_eq!(
                loaded.settings.documents.indent_with,
                IndentWith::Auto,
                "{bad}"
            );
            assert_eq!(loaded.settings.documents.tab_width, 4, "{bad}");
            for file in [
                f.config.join("settings.json"),
                f.root.join(".kodare").join("settings.json"),
                f.root.join(".kodare").join("config.json"),
            ] {
                let file = file.display().to_string();
                for key in ["documents.indentWith", "documents.tabWidth"] {
                    assert!(
                        loaded
                            .notices
                            .iter()
                            .any(|n| n.contains(&file) && n.contains(key)),
                        "{bad} {file} {key}: {:?}",
                        loaded.notices
                    );
                }
            }
            assert_eq!(
                loaded.shared.unwrap().documents,
                settings::ProjectDocuments::default()
            );
        }
        let f = fixture(Some("{}"), None);
        assert!(write_global(
            &f.config,
            &[("documents.indentWith".into(), json!("tab"))],
            Expected::Any,
            None
        )
        .is_err());
        assert!(write_project(
            &f.root,
            &[("documents.indentWith".into(), json!("tab"))],
            Expected::Any,
            None
        )
        .is_err());
        assert!(write_project(
            &f.root,
            &[("documents.tabWidth".into(), json!(17))],
            Expected::Any,
            None
        )
        .is_err());
        assert!(!f.root.join(".kodare").join("config.json").exists());
        assert!(!f.root.join(".kodare").join("settings.json").exists());
    }

    #[test]
    fn the_project_wins_over_the_global_value_and_its_local_file_over_config_json() {
        let global = r#"{ "documents": { "indentWith": "spaces", "tabWidth": 8 } }"#;
        // Global only.
        let f = fixture(Some(global), None);
        let loaded = settings::load(Some(&f.config), Some(&f.root));
        assert_eq!(loaded.settings.documents.indent_with, IndentWith::Spaces);
        assert_eq!(loaded.settings.documents.tab_width, 8);
        // config.json sets the indentation; the global width stays.
        shared(&f, r#"{ "documents": { "indentWith": "tabs" } }"#);
        let loaded = settings::load(Some(&f.config), Some(&f.root));
        assert!(loaded.notices.is_empty(), "{:?}", loaded.notices);
        assert_eq!(loaded.settings.documents.indent_with, IndentWith::Tabs);
        assert_eq!(loaded.settings.documents.tab_width, 8);
        let sharing = loaded.shared.unwrap();
        assert_eq!(sharing.documents.indent_with, Some(IndentWith::Tabs));
        assert_eq!(sharing.documents.tab_width, None);
        assert_eq!(
            sharing.sources.get("documents.indentWith"),
            Some(&ProjectSource::Shared)
        );
        assert_eq!(sharing.sources.get("documents.tabWidth"), None);
        // The local file wins over config.json, key by key.
        fs::write(
            f.root.join(".kodare").join("settings.json"),
            r#"{ "documents": { "indentWith": "auto", "tabWidth": 2 } }"#,
        )
        .unwrap();
        let loaded = settings::load(Some(&f.config), Some(&f.root));
        assert!(loaded.notices.is_empty(), "{:?}", loaded.notices);
        assert_eq!(loaded.settings.documents.indent_with, IndentWith::Auto);
        assert_eq!(loaded.settings.documents.tab_width, 2);
        let sharing = loaded.shared.unwrap();
        assert_eq!(
            sharing.documents,
            settings::ProjectDocuments {
                indent_with: Some(IndentWith::Auto),
                tab_width: Some(2),
            }
        );
        assert_eq!(
            sharing.sources.get("documents.indentWith"),
            Some(&ProjectSource::Local)
        );
        assert_eq!(
            sharing.sources.get("documents.tabWidth"),
            Some(&ProjectSource::Local)
        );
        // Both are offered to move to config.json.
        assert!(sharing.movable.contains(&"documents.indentWith".to_owned()));
        assert!(sharing.movable.contains(&"documents.tabWidth".to_owned()));
        // Without a project the global values apply.
        let global_only = settings::load(Some(&f.config), None);
        assert_eq!(
            global_only.settings.documents.indent_with,
            IndentWith::Spaces
        );
        assert_eq!(global_only.settings.documents.tab_width, 8);
    }

    #[test]
    fn a_project_write_goes_to_config_json_and_null_brings_the_default_back() {
        let f = fixture(Some(r#"{ "documents": { "tabWidth": 8 } }"#), None);
        write_project(
            &f.root,
            &[
                ("documents.indentWith".into(), json!("spaces")),
                ("documents.tabWidth".into(), json!(2)),
            ],
            Expected::Any,
            None,
        )
        .unwrap();
        // Shared with the project: written to config.json, not the local file.
        let written: serde_json::Value = serde_json::from_str(
            &fs::read_to_string(f.root.join(".kodare").join("config.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(
            written,
            json!({ "documents": { "indentWith": "spaces", "tabWidth": 2 } })
        );
        assert!(!f.root.join(".kodare").join("settings.json").exists());
        let loaded = settings::load(Some(&f.config), Some(&f.root));
        assert_eq!(loaded.settings.documents.indent_with, IndentWith::Spaces);
        assert_eq!(loaded.settings.documents.tab_width, 2);
        // "Use the default": null removes the key; the global value applies again.
        write_project(
            &f.root,
            &[("documents.tabWidth".into(), serde_json::Value::Null)],
            Expected::Any,
            None,
        )
        .unwrap();
        let loaded = settings::load(Some(&f.config), Some(&f.root));
        assert_eq!(loaded.settings.documents.tab_width, 8);
        assert_eq!(loaded.shared.unwrap().documents.tab_width, None);
    }

    #[test]
    fn a_broken_edit_of_a_project_file_keeps_its_previous_indentation() {
        let f = fixture(
            None,
            Some(r#"{ "documents": { "indentWith": "tabs", "tabWidth": 3 } }"#),
        );
        let first = settings::load(Some(&f.config), Some(&f.root));
        assert_eq!(first.settings.documents.indent_with, IndentWith::Tabs);
        fs::write(
            f.root.join(".kodare").join("settings.json"),
            r#"{ "documents": { "indentWith": "tab", "tabWidth": 99 } }"#,
        )
        .unwrap();
        let loaded = settings::load(Some(&f.config), Some(&f.root));
        assert_eq!(loaded.settings.documents.indent_with, IndentWith::Tabs);
        assert_eq!(loaded.settings.documents.tab_width, 3);
    }
}

/// T-INV-35 (WA-08, D-097): `documents.inlineBlame`, the switch for the editor's inline blame.
mod inline_blame {
    use super::*;
    use kodare_lib::settings::{write_global, Expected};
    use serde_json::json;

    fn load(global: &str) -> settings::SettingsLoaded {
        settings::load(Some(&fixture(Some(global), None).config), None)
    }

    #[test]
    fn defaults_to_on_is_read_global_only_and_writable() {
        assert!(load("{}").settings.documents.inline_blame);
        let loaded = load(r#"{ "documents": { "inlineBlame": false } }"#);
        assert!(loaded.notices.is_empty(), "{:?}", loaded.notices);
        assert!(!loaded.settings.documents.inline_blame);
        assert!(settings::WRITABLE.contains(&"documents.inlineBlame"));
        assert!(!settings::PROJECT_WRITABLE.contains(&"documents.inlineBlame"));
        // A project's file cannot turn it off.
        let f = fixture(None, Some(r#"{ "documents": { "inlineBlame": false } }"#));
        let loaded = settings::load(Some(&f.config), Some(&f.root));
        assert!(loaded.settings.documents.inline_blame);
    }

    #[test]
    fn refuses_what_is_not_a_boolean_and_writes_one() {
        for bad in ["1", r#""no""#] {
            let loaded = load(&format!(r#"{{ "documents": {{ "inlineBlame": {bad} }} }}"#));
            assert!(loaded.settings.documents.inline_blame, "{bad}");
            assert!(
                loaded
                    .notices
                    .iter()
                    .any(|n| n.contains("documents.inlineBlame")),
                "{bad}: {:?}",
                loaded.notices
            );
        }
        let f = fixture(Some("{}"), None);
        write_global(
            &f.config,
            &[("documents.inlineBlame".into(), json!(false))],
            Expected::Any,
            None,
        )
        .unwrap();
        assert!(
            !settings::load(Some(&f.config), None)
                .settings
                .documents
                .inline_blame
        );
        assert!(write_global(
            &f.config,
            &[("documents.inlineBlame".into(), json!("off"))],
            Expected::Any,
            None
        )
        .is_err());
    }
}

/// TASK-000097: `documents.scrollPastEnd`, the editor scrolling on past the last line (as Sublime Text).
mod scroll_past_end {
    use super::*;
    use kodare_lib::settings::{write_global, Expected};
    use serde_json::json;

    fn load(global: &str) -> settings::SettingsLoaded {
        settings::load(Some(&fixture(Some(global), None).config), None)
    }

    #[test]
    fn defaults_to_on_is_read_global_only_and_writable() {
        assert!(load("{}").settings.documents.scroll_past_end);
        let loaded = load(r#"{ "documents": { "scrollPastEnd": false } }"#);
        assert!(loaded.notices.is_empty(), "{:?}", loaded.notices);
        assert!(!loaded.settings.documents.scroll_past_end);
        assert!(settings::WRITABLE.contains(&"documents.scrollPastEnd"));
        assert!(!settings::PROJECT_WRITABLE.contains(&"documents.scrollPastEnd"));
        // A project's file cannot turn it off.
        let f = fixture(None, Some(r#"{ "documents": { "scrollPastEnd": false } }"#));
        let loaded = settings::load(Some(&f.config), Some(&f.root));
        assert!(loaded.settings.documents.scroll_past_end);
    }

    #[test]
    fn refuses_what_is_not_a_boolean_and_writes_one() {
        for bad in ["0", r#""off""#] {
            let loaded = load(&format!(
                r#"{{ "documents": {{ "scrollPastEnd": {bad} }} }}"#
            ));
            assert!(loaded.settings.documents.scroll_past_end, "{bad}");
            assert!(
                loaded
                    .notices
                    .iter()
                    .any(|n| n.contains("documents.scrollPastEnd")),
                "{bad}: {:?}",
                loaded.notices
            );
        }
        let f = fixture(Some("{}"), None);
        write_global(
            &f.config,
            &[("documents.scrollPastEnd".into(), json!(false))],
            Expected::Any,
            None,
        )
        .unwrap();
        assert!(
            !settings::load(Some(&f.config), None)
                .settings
                .documents
                .scroll_past_end
        );
        assert!(write_global(
            &f.config,
            &[("documents.scrollPastEnd".into(), json!("no"))],
            Expected::Any,
            None
        )
        .is_err());
    }
}

/// TASK-000096: `documents.minimap`, the overview at the editor's right edge in the Documents window.
mod minimap {
    use super::*;
    use kodare_lib::settings::{write_global, Expected};
    use serde_json::json;

    fn load(global: &str) -> settings::SettingsLoaded {
        settings::load(Some(&fixture(Some(global), None).config), None)
    }

    #[test]
    fn defaults_to_on_is_read_global_only_and_writable() {
        assert!(load("{}").settings.documents.minimap);
        let loaded = load(r#"{ "documents": { "minimap": false } }"#);
        assert!(loaded.notices.is_empty(), "{:?}", loaded.notices);
        assert!(!loaded.settings.documents.minimap);
        assert!(settings::WRITABLE.contains(&"documents.minimap"));
        assert!(!settings::PROJECT_WRITABLE.contains(&"documents.minimap"));
        // A project's file cannot turn it off.
        let f = fixture(None, Some(r#"{ "documents": { "minimap": false } }"#));
        let loaded = settings::load(Some(&f.config), Some(&f.root));
        assert!(loaded.settings.documents.minimap);
    }

    #[test]
    fn refuses_what_is_not_a_boolean_and_writes_one() {
        for bad in ["1", r#""off""#] {
            let loaded = load(&format!(r#"{{ "documents": {{ "minimap": {bad} }} }}"#));
            assert!(loaded.settings.documents.minimap, "{bad}");
            assert!(
                loaded
                    .notices
                    .iter()
                    .any(|n| n.contains("documents.minimap")),
                "{bad}: {:?}",
                loaded.notices
            );
        }
        let f = fixture(Some("{}"), None);
        write_global(
            &f.config,
            &[("documents.minimap".into(), json!(false))],
            Expected::Any,
            None,
        )
        .unwrap();
        assert!(
            !settings::load(Some(&f.config), None)
                .settings
                .documents
                .minimap
        );
        assert!(write_global(
            &f.config,
            &[("documents.minimap".into(), json!("no"))],
            Expected::Any,
            None
        )
        .is_err());
    }
}

/// T-INV-72 (STAB-11, D-199, D-279): `rendering.safe`, the WebKit rendering workaround, read at start.
mod rendering_safe {
    use super::*;
    use kodare_lib::settings::{write_global, Expected};
    use serde_json::json;

    fn load(global: &str) -> settings::SettingsLoaded {
        settings::load(Some(&fixture(Some(global), None).config), None)
    }

    #[test]
    fn defaults_to_off_is_read_global_only_and_writable() {
        assert!(!load("{}").settings.rendering.safe);
        let loaded = load(r#"{ "rendering": { "safe": true } }"#);
        assert!(loaded.notices.is_empty(), "{:?}", loaded.notices);
        assert!(loaded.settings.rendering.safe);
        assert!(settings::WRITABLE.contains(&"rendering.safe"));
        assert!(!settings::PROJECT_WRITABLE.contains(&"rendering.safe"));
        // A project's file cannot turn it on (and is told so).
        let f = fixture(None, Some(r#"{ "rendering": { "safe": true } }"#));
        let loaded = settings::load(Some(&f.config), Some(&f.root));
        assert!(!loaded.settings.rendering.safe);
        assert!(
            loaded.notices.iter().any(|n| n.contains("rendering.safe")),
            "{:?}",
            loaded.notices
        );
        // A typing mistake in the section is named (SET-09).
        let loaded = load(r#"{ "rendering": { "sfae": true } }"#);
        assert!(
            loaded
                .notices
                .iter()
                .any(|n| n.contains("rendering.sfae") && n.contains("rendering.safe")),
            "{:?}",
            loaded.notices
        );
    }

    #[test]
    fn refuses_what_is_not_a_boolean_and_writes_one() {
        let loaded = load(r#"{ "rendering": { "safe": "yes" } }"#);
        assert!(!loaded.settings.rendering.safe);
        assert!(loaded.notices.iter().any(|n| n.contains("rendering.safe")));
        let f = fixture(Some("{}"), None);
        write_global(
            &f.config,
            &[("rendering.safe".into(), json!(true))],
            Expected::Any,
            None,
        )
        .unwrap();
        assert!(
            settings::load(Some(&f.config), None)
                .settings
                .rendering
                .safe
        );
        assert!(write_global(
            &f.config,
            &[("rendering.safe".into(), json!("on"))],
            Expected::Any,
            None
        )
        .is_err());
    }
}

#[test]
fn the_kodare_folder_is_left_out_unless_shown() {
    // TASK-000078: `explorer.showKodareFolder` (global only, default off) adds `/.kodare/` to what is excluded.
    use kodare_lib::fs::exclude::Exclude;
    let f = fixture(
        None,
        Some(r#"{ "explorer": { "showKodareFolder": true } }"#),
    );
    let loaded = settings::load(Some(&f.config), Some(&f.root));
    assert!(!loaded.settings.explorer.show_kodare_folder);
    assert!(loaded
        .notices
        .iter()
        .any(|n| n.contains("explorer.showKodareFolder is only read from global settings")));
    let hidden = Exclude::new(&loaded.settings.explorer.patterns());
    assert!(hidden.is_excluded(Path::new(".kodare"), true));
    assert!(hidden.is_excluded(Path::new(".kodare/tasks/TASK-000001.md"), false));
    assert!(
        !hidden.is_excluded(Path::new("src/.kodare"), true),
        "only the project's own"
    );

    let f = fixture(
        Some(r#"{ "explorer": { "showKodareFolder": true } }"#),
        None,
    );
    let loaded = settings::load(Some(&f.config), Some(&f.root));
    assert!(loaded.settings.explorer.show_kodare_folder);
    let shown = Exclude::new(&loaded.settings.explorer.patterns());
    assert!(!shown.is_excluded(Path::new(".kodare"), true));
    assert!(settings::WRITABLE.contains(&"explorer.showKodareFolder"));
}

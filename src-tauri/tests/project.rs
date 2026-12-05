//! T-M1-02 — project registry and `.kodare/` files.
//! AC-M1-09, AC-M1-13, AC-M1-15, AC-M1-16, AC-M1-17, AC-M1-23, AC-M1-25.

use kodare_core::platform::os::symlink;
use std::fs;
use std::path::Path;
use std::process::Command;

use kodare_lib::error::AppError;
use kodare_lib::project::registry::Registry;
use kodare_lib::project::state::{ProjectState, TerminalRole};

fn project_json(root: &Path) -> serde_json::Value {
    serde_json::from_slice(&fs::read(root.join(".kodare/project.json")).unwrap()).unwrap()
}

#[test]
fn opening_creates_kodare_dir_with_self_ignoring_gitignore() {
    // AC-M1-13: a project in the layout before TASK-000078 (it has a `workspace/` folder) shares config.json (D-147).
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir(dir.path().join("workspace")).unwrap();
    Registry::new(None).open(dir.path()).unwrap();
    assert_eq!(
        fs::read_to_string(dir.path().join(".kodare/.gitignore")).unwrap(),
        "*\n!config.json\n"
    );
    assert!(!dir.path().join(".kodare/settings.json").exists());
}

#[test]
fn a_new_project_gets_the_kodare_layout() {
    // TASK-000078 (D-321): no `.kodare/` and no `workspace/` yet — `.kodare/` is the AI workspace, all of it out of
    // Git (config.json too) until the user shares something.
    let dir = tempfile::tempdir().unwrap();
    Registry::new(None).open(dir.path()).unwrap();
    assert_eq!(
        fs::read_to_string(dir.path().join(".kodare/.gitignore")).unwrap(),
        "*\n"
    );
    let settings: serde_json::Value =
        serde_json::from_slice(&fs::read(dir.path().join(".kodare/settings.json")).unwrap())
            .unwrap();
    assert_eq!(settings["aiWorkspace"]["directory"], ".kodare");
    // Opened again: nothing changes.
    fs::write(dir.path().join(".kodare/settings.json"), "{}\n").unwrap();
    Registry::new(None).open(dir.path()).unwrap();
    assert_eq!(
        fs::read_to_string(dir.path().join(".kodare/settings.json")).unwrap(),
        "{}\n"
    );
}

#[test]
fn a_global_default_ai_workspace_in_the_given_config_folder_keeps_the_layout_from_before() {
    // TASK-000115: the registry reads the global settings of the config folder it is given (the app's own; here a
    // temporary one), never the user's real `~/.config/kodare`.
    let config = tempfile::tempdir().unwrap();
    fs::write(
        config.path().join("settings.json"),
        r#"{"aiWorkspace":{"defaultDirectory":"workspace"}}"#,
    )
    .unwrap();
    let dir = tempfile::tempdir().unwrap();
    Registry::new(Some(config.path().to_owned()))
        .open(dir.path())
        .unwrap();
    assert_eq!(
        fs::read_to_string(dir.path().join(".kodare/.gitignore")).unwrap(),
        "*\n!config.json\n"
    );
    assert!(!dir.path().join(".kodare/settings.json").exists());
}

#[test]
fn existing_kodare_gitignore_is_not_modified_and_root_gitignore_untouched() {
    // AC-M1-13
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir(dir.path().join(".kodare")).unwrap();
    fs::write(dir.path().join(".kodare/.gitignore"), "custom\n").unwrap();
    fs::write(dir.path().join(".gitignore"), "target/\n").unwrap();
    Registry::new(None).open(dir.path()).unwrap();
    assert_eq!(
        fs::read_to_string(dir.path().join(".kodare/.gitignore")).unwrap(),
        "custom\n"
    );
    assert_eq!(
        fs::read_to_string(dir.path().join(".gitignore")).unwrap(),
        "target/\n"
    );
}

#[test]
fn opening_a_git_repository_leaves_git_status_clean() {
    // AC-M1-13
    let dir = tempfile::tempdir().unwrap();
    let git = |args: &[&str]| {
        let out = Command::new("git")
            .args(args)
            .current_dir(dir.path())
            .output()
            .unwrap();
        assert!(out.status.success(), "git {args:?} failed");
        String::from_utf8(out.stdout).unwrap()
    };
    git(&["init", "-q"]);
    // A new project (the Kodare layout, TASK-000078): Git sees nothing of `.kodare/`, config.json neither.
    let reg = Registry::new(None);
    let opened = reg.open(dir.path()).unwrap();
    reg.save(&opened.id, ProjectState::default()).unwrap();
    fs::write(dir.path().join(".kodare/config.json"), "{}\n").unwrap();
    assert_eq!(git(&["status", "--porcelain", "--untracked-files=all"]), "");
    reg.close(&opened.id).unwrap();
    fs::remove_dir_all(dir.path().join(".kodare")).unwrap();

    // The layout before (a `workspace/` folder). Q2 (D-132, D-147): once the shareable config.json exists, Git sees
    // that file and no other in `.kodare/`.
    fs::create_dir(dir.path().join("workspace")).unwrap();
    let opened = reg.open(dir.path()).unwrap();
    reg.save(&opened.id, ProjectState::default()).unwrap();
    assert_eq!(git(&["status", "--porcelain", "--untracked-files=all"]), "");
    fs::write(dir.path().join(".kodare/config.json"), "{}\n").unwrap();
    fs::write(dir.path().join(".kodare/settings.json"), "{}\n").unwrap();
    assert_eq!(
        git(&["status", "--porcelain", "--untracked-files=all"]),
        "?? .kodare/config.json\n"
    );
}

#[test]
fn reopening_the_same_root_returns_the_existing_project() {
    // AC-M1-09, including via a symlinked path
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("proj");
    fs::create_dir(&root).unwrap();
    symlink(&root, dir.path().join("link")).unwrap();
    let reg = Registry::new(None);
    let first = reg.open(&root).unwrap();
    assert!(!first.already_open);
    for path in [root.clone(), dir.path().join("link"), root.join("../proj")] {
        let again = reg.open(&path).unwrap();
        assert!(again.already_open, "{path:?}");
        assert_eq!(again.id, first.id);
        assert!(again.state.is_none());
    }
}

#[test]
fn only_existing_directories_can_be_opened_and_the_canonical_root_is_stored() {
    // AC-M1-23
    let dir = tempfile::tempdir().unwrap();
    let reg = Registry::new(None);
    assert!(matches!(
        reg.open(&dir.path().join("missing")),
        Err(AppError::NotFound(_))
    ));
    fs::write(dir.path().join("file"), "x").unwrap();
    assert!(matches!(
        reg.open(&dir.path().join("file")),
        Err(AppError::NotADirectory(_))
    ));
    fs::create_dir(dir.path().join("p")).unwrap();
    let opened = reg.open(&dir.path().join("p/../p")).unwrap();
    assert_eq!(
        opened.root,
        kodare_core::platform::os::canonicalize(dir.path().join("p"))
            .unwrap()
            .to_string_lossy()
    );
    assert_eq!(opened.name, "p");
}

#[test]
fn missing_project_file_yields_complete_defaults() {
    // AC-M1-15
    let dir = tempfile::tempdir().unwrap();
    let opened = Registry::new(None).open(dir.path()).unwrap();
    assert_eq!(opened.state, Some(ProjectState::default()));
    assert!(opened.notices.is_empty());
}

#[test]
fn every_persisted_field_round_trips_and_unknown_fields_are_ignored() {
    // AC-M1-15: field names and values written by hand (the documented camelCase format).
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir(dir.path().join(".kodare")).unwrap();
    let doc = serde_json::json!({
        "version": 1,
        "projectId": "6f9619ff-8b86-4d01-b42d-00cf4fc964ff",
        "layout": { "explorerWidth": 300.0, "documentsWidth": 400.0, "terminalSplit": 0.25,
                    "explorerVisible": false, "documentsVisible": true, "zoomedTerminal": "personal" },
        "explorer": { "expanded": ["src", "docs/a"], "showExcluded": true,
                      "aiwsExpanded": ["worklog"] },
        "documents": { "tabs": [{ "path": "README.md", "mode": "preview", "scrollTop": 120.0 },
                                { "path": "src/x.rs", "mode": "edit", "scrollTop": 0.0, "preview": true },
                                { "path": "package.json", "mode": "tree", "scrollTop": 0.0,
                                  "tree": { "all": false, "flip": ["scripts"], "top": 2 } },
                                { "path": "", "mode": "view", "scrollTop": 0.0, "view": "settings" }],
                       "active": 1 },
        "terminals": { "claude": { "cwd": "." }, "personal": { "cwd": "/tmp" } },
        "quickOpen": { "recents": ["src/x.rs", "README.md"] },
        "workspace": { "tab": "workspace", "collapsed": ["git", "jira"] },
        "futureField": { "ignored": true }
    });
    fs::write(dir.path().join(".kodare/project.json"), doc.to_string()).unwrap();

    let reg = Registry::new(None);
    let opened = reg.open(dir.path()).unwrap();
    let state = opened.state.clone().unwrap();
    assert_eq!(state.layout.explorer_width, 300.0);
    assert!(!state.layout.explorer_visible);
    assert_eq!(state.layout.zoomed_terminal, Some(TerminalRole::Personal));
    assert_eq!(state.explorer.expanded, vec!["src", "docs/a"]);
    // The AI workspace node's expanded folders (T-M5-07); written only when there are any.
    assert_eq!(state.explorer.aiws_expanded, vec!["worklog"]);
    assert_eq!(state.documents.tabs[0].scroll_top, 120.0);
    // The preview tab (REQ-DOC-18): false when absent.
    assert!(!state.documents.tabs[0].preview);
    assert!(state.documents.tabs[1].preview);
    // The tree view's state (REQ-DOC-19) is kept as written; absent stays absent.
    assert!(state.documents.tabs[0].tree.is_none());
    assert_eq!(
        state.documents.tabs[2].tree.as_ref().unwrap()["flip"][0],
        "scripts"
    );
    assert_eq!(state.documents.active, Some(1));
    // A view tab (T-M9-06).
    assert_eq!(state.documents.tabs[3].view.as_deref(), Some("settings"));
    assert!(state.documents.tabs[0].view.is_none());
    assert_eq!(state.terminals.personal.cwd.as_deref(), Some("/tmp"));
    assert_eq!(state.quick_open.recents, vec!["src/x.rs", "README.md"]);
    // The left panel's tab and collapsed widgets (AC-M9-04, REQ-WS-02).
    assert_eq!(state.workspace.tab, "workspace");
    assert_eq!(state.workspace.collapsed, vec!["git", "jira"]);

    reg.save(&opened.id, state).unwrap();
    let mut expected = doc.clone();
    expected.as_object_mut().unwrap().remove("futureField");
    assert_eq!(project_json(dir.path()), expected);
}

#[test]
fn corrupt_or_unsupported_project_file_is_preserved_and_defaults_used() {
    // AC-M1-16. An older version without a migration; a newer one is kept in place (T-INV-21,
    // tests/state_fixtures.rs).
    for content in [
        "{ broken",
        r#"{"version": 0, "projectId": "6f9619ff-8b86-4d01-b42d-00cf4fc964ff"}"#,
    ] {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join(".kodare")).unwrap();
        fs::write(dir.path().join(".kodare/project.json"), content).unwrap();
        let opened = Registry::new(None).open(dir.path()).unwrap();
        assert_eq!(opened.state, Some(ProjectState::default()));
        assert_eq!(opened.notices.len(), 1, "{content}");
        let kept: Vec<_> = fs::read_dir(dir.path().join(".kodare"))
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|n| n.starts_with("project.json.corrupt-"))
            .collect();
        assert_eq!(kept.len(), 1);
        assert_eq!(
            fs::read_to_string(dir.path().join(".kodare").join(&kept[0])).unwrap(),
            content
        );
    }
}

/// Root ignores permission bits, so permission-based tests are meaningless when run as root — and on Windows, which
/// has none (they are skipped there too).
fn running_as_root() -> bool {
    #[cfg(unix)]
    {
        // SAFETY: geteuid has no preconditions and cannot fail.
        unsafe { libc::geteuid() == 0 }
    }
    #[cfg(windows)]
    {
        true
    }
}

/// Sets permissions and restores 0o755 on drop, so a failed assertion does not break temp-dir cleanup.
struct Mode<'a>(&'a Path);
impl<'a> Mode<'a> {
    fn set(path: &'a Path, mode: u32) -> Self {
        kodare_core::platform::os::set_mode(path, mode).unwrap();
        Mode(path)
    }
}
impl Drop for Mode<'_> {
    fn drop(&mut self) {
        let _ = kodare_core::platform::os::set_mode(self.0, 0o755);
    }
}

#[test]
fn read_only_project_still_opens_with_a_notice_and_saving_is_refused() {
    // AC-M1-17: `.kodare/` cannot be created.
    if running_as_root() {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("ro");
    fs::create_dir(&root).unwrap();
    let reg = Registry::new(None);
    let opened = {
        let _ro = Mode::set(&root, 0o555);
        reg.open(&root).unwrap()
    };
    assert!(!opened.persistent);
    assert_eq!(opened.notices.len(), 1);
    assert!(opened.notices[0].contains("cannot be saved"));
    assert!(matches!(
        reg.save(&opened.id, ProjectState::default()),
        Err(AppError::NotWritable(_))
    ));
}

#[test]
fn existing_but_unwritable_kodare_dir_keeps_saved_state_and_degrades() {
    // AC-M1-17: `.kodare/` exists (e.g. read-only checkout) but cannot be written; only the probe detects it.
    if running_as_root() {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let kodare = dir.path().join(".kodare");
    fs::create_dir(&kodare).unwrap();
    fs::write(kodare.join(".gitignore"), "*\n").unwrap();
    let saved = r#"{"version":1,"projectId":"6f9619ff-8b86-4d01-b42d-00cf4fc964ff","layout":{"explorerWidth":333}}"#;
    fs::write(kodare.join("project.json"), saved).unwrap();
    let _ro = Mode::set(&kodare, 0o555);

    let reg = Registry::new(None);
    let opened = reg.open(dir.path()).unwrap();
    assert!(!opened.persistent);
    assert_eq!(opened.notices.len(), 1, "{:?}", opened.notices);
    assert!(opened.notices[0].contains("cannot be saved"));
    assert_eq!(
        opened.project_id.to_string(),
        "6f9619ff-8b86-4d01-b42d-00cf4fc964ff"
    );
    assert_eq!(opened.state.unwrap().layout.explorer_width, 333.0);
    assert!(matches!(
        reg.save(&opened.id, ProjectState::default()),
        Err(AppError::NotWritable(_))
    ));
    assert_eq!(
        fs::read_to_string(kodare.join("project.json")).unwrap(),
        saved
    );
}

#[test]
fn unreadable_project_file_that_cannot_be_moved_aside_is_never_overwritten() {
    // AC-M1-17 / REQ-PER-08
    if running_as_root() {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let kodare = dir.path().join(".kodare");
    fs::create_dir(&kodare).unwrap();
    fs::write(kodare.join(".gitignore"), "*\n").unwrap();
    let file = kodare.join("project.json");
    fs::write(&file, "precious").unwrap();
    let _unreadable = Mode::set(&file, 0o000);
    let _ro = Mode::set(&kodare, 0o555);

    let opened = Registry::new(None).open(dir.path()).unwrap();
    assert!(!opened.persistent);
    assert!(opened
        .notices
        .iter()
        .any(|n| n.contains("will not be overwritten")));
    assert!(opened.notices.iter().any(|n| n.contains("cannot be saved")));
    drop(_ro);
    drop(_unreadable);
    assert_eq!(fs::read_to_string(&file).unwrap(), "precious");
}

#[test]
fn hostile_project_files_do_not_hang_or_exhaust_memory() {
    // Review F-T-M1-02-01: a repository can ship `.kodare/project.json` as a FIFO or a symlink to a device (Unix's;
    // Windows has neither in its file system).
    let kinds: &[&str] = if cfg!(unix) {
        &["fifo", "dev-zero", "outside-file"]
    } else {
        &["outside-file"]
    };
    for &kind in kinds {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("proj");
        let kodare = root.join(".kodare");
        fs::create_dir_all(&kodare).unwrap();
        let file = kodare.join("project.json");
        let outside = dir.path().join("outside.json");
        let outside_content = r#"{"version":1,"projectId":"6f9619ff-8b86-4d01-b42d-00cf4fc964ff"}"#;
        fs::write(&outside, outside_content).unwrap();
        match kind {
            "fifo" => assert!(Command::new("mkfifo")
                .arg(&file)
                .status()
                .unwrap()
                .success()),
            "dev-zero" => symlink("/dev/zero", &file).unwrap(),
            _ => symlink(&outside, &file).unwrap(),
        }
        let opened = Registry::new(None).open(&root).unwrap();
        assert_eq!(opened.state, Some(ProjectState::default()), "{kind}");
        assert_ne!(
            opened.project_id.to_string(),
            "6f9619ff-8b86-4d01-b42d-00cf4fc964ff",
            "{kind}: symlink target must not be read"
        );
        assert!(opened.persistent, "{kind}");
        assert_eq!(opened.notices.len(), 1, "{kind}: {:?}", opened.notices);
        // The hostile entry was moved aside and replaced by a regular file; the outside file is untouched.
        assert!(fs::symlink_metadata(&file).unwrap().is_file(), "{kind}");
        assert_eq!(fs::read_to_string(&outside).unwrap(), outside_content);
    }
}

#[test]
fn symlinked_kodare_dir_is_not_written_through() {
    // Security: a repository could ship `.kodare` as a symlink to a directory outside the project.
    let dir = tempfile::tempdir().unwrap();
    let outside = dir.path().join("outside");
    let root = dir.path().join("proj");
    fs::create_dir_all(&outside).unwrap();
    fs::create_dir(&root).unwrap();
    symlink(&outside, root.join(".kodare")).unwrap();
    let opened = Registry::new(None).open(&root).unwrap();
    assert!(!opened.persistent);
    assert_eq!(fs::read_dir(&outside).unwrap().count(), 0);
}

#[test]
fn project_id_is_stable_across_saves_reopen_and_moving_the_directory() {
    // AC-M1-25
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("a");
    fs::create_dir(&root).unwrap();
    let reg = Registry::new(None);
    let opened = reg.open(&root).unwrap();
    let id = opened.project_id;
    assert_eq!(project_json(&root)["projectId"], id.to_string());
    reg.save(&opened.id, ProjectState::default()).unwrap();
    assert_eq!(project_json(&root)["projectId"], id.to_string());

    let moved = dir.path().join("b");
    fs::rename(&root, &moved).unwrap();
    assert_eq!(Registry::new(None).open(&moved).unwrap().project_id, id);
}

#[test]
fn closed_projects_are_unknown() {
    let dir = tempfile::tempdir().unwrap();
    let reg = Registry::new(None);
    let opened = reg.open(dir.path()).unwrap();
    reg.close(&opened.id).unwrap();
    assert!(matches!(
        reg.close(&opened.id),
        Err(AppError::UnknownProject)
    ));
    assert!(matches!(
        reg.save(&opened.id, ProjectState::default()),
        Err(AppError::UnknownProject)
    ));
}

#[test]
fn missing_fields_take_defaults_and_a_missing_project_id_is_generated_without_losing_state() {
    // AC-M1-15 (missing fields yield defaults), review F-T-M1-02-05
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir(dir.path().join(".kodare")).unwrap();
    fs::write(
        dir.path().join(".kodare/project.json"),
        r#"{"version":1,"layout":{"explorerWidth":310},"explorer":{"expanded":["src"]}}"#,
    )
    .unwrap();
    let opened = Registry::new(None).open(dir.path()).unwrap();
    assert!(opened.notices.is_empty(), "{:?}", opened.notices);
    let mut expected = ProjectState::default();
    expected.layout.explorer_width = 310.0;
    expected.explorer.expanded = vec!["src".into()];
    assert_eq!(opened.state, Some(expected));
    // The generated identity is persisted immediately and survives the next open.
    assert_eq!(
        project_json(dir.path())["projectId"],
        opened.project_id.to_string()
    );
    assert_eq!(
        Registry::new(None).open(dir.path()).unwrap().project_id,
        opened.project_id
    );
}

#[test]
fn project_id_is_salvaged_from_a_rejected_file() {
    // Review F-T-M1-02-06 (ADR-0007): a newer-version or malformed file keeps its identity.
    // The newer one stays on disk as it is (T-INV-21, D-199); the malformed one is moved aside and rewritten.
    for (content, on_disk) in [
        (
            r#"{"version":2,"projectId":"6f9619ff-8b86-4d01-b42d-00cf4fc964ff"}"#,
            2,
        ),
        (
            r#"{"version":1,"projectId":"6f9619ff-8b86-4d01-b42d-00cf4fc964ff","layout":"wide"}"#,
            1,
        ),
    ] {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join(".kodare")).unwrap();
        fs::write(dir.path().join(".kodare/project.json"), content).unwrap();
        let opened = Registry::new(None).open(dir.path()).unwrap();
        assert_eq!(
            opened.project_id.to_string(),
            "6f9619ff-8b86-4d01-b42d-00cf4fc964ff",
            "{content}"
        );
        assert_eq!(opened.state, Some(ProjectState::default()));
        assert_eq!(project_json(dir.path())["version"], on_disk);
    }
}

#[test]
fn save_refuses_a_kodare_dir_replaced_by_a_symlink_after_open() {
    // Review F-T-M1-02-03
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("proj");
    let outside = dir.path().join("outside");
    fs::create_dir_all(&root).unwrap();
    fs::create_dir_all(&outside).unwrap();
    let reg = Registry::new(None);
    let opened = reg.open(&root).unwrap();
    fs::remove_dir_all(root.join(".kodare")).unwrap();
    symlink(&outside, root.join(".kodare")).unwrap();
    assert!(matches!(
        reg.save(&opened.id, ProjectState::default()),
        Err(AppError::NotWritable(_))
    ));
    assert_eq!(fs::read_dir(&outside).unwrap().count(), 0);
}

#[test]
fn save_recreates_a_deleted_kodare_dir_with_the_same_identity() {
    // Review F-T-M1-02-09
    let dir = tempfile::tempdir().unwrap();
    let reg = Registry::new(None);
    let opened = reg.open(dir.path()).unwrap();
    fs::remove_dir_all(dir.path().join(".kodare")).unwrap();
    reg.save(&opened.id, ProjectState::default()).unwrap();
    assert_eq!(
        fs::read_to_string(dir.path().join(".kodare/.gitignore")).unwrap(),
        "*\n!config.json\n"
    );
    assert_eq!(
        project_json(dir.path())["projectId"],
        opened.project_id.to_string()
    );
}

#[test]
fn relative_paths_are_rejected() {
    // Review F-T-M1-02-10: relative paths are resolved by the caller (CLI), never against Kodare's cwd.
    assert!(matches!(
        Registry::new(None).open(Path::new("some/dir")),
        Err(AppError::Invalid(_))
    ));
}

// AC-M3-27: a project.json written before quick-open recents existed loads with empty recents.
#[test]
fn a_file_without_recents_loads_with_none() {
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir(dir.path().join(".kodare")).unwrap();
    let doc =
        serde_json::json!({ "version": 1, "projectId": "6f9619ff-8b86-4d01-b42d-00cf4fc964ff" });
    fs::write(dir.path().join(".kodare/project.json"), doc.to_string()).unwrap();
    let reg = Registry::new(None);
    let state = reg.open(dir.path()).unwrap().state.unwrap();
    assert!(state.quick_open.recents.is_empty());
    assert_eq!(state.workspace.tab, "files");
    assert!(state.workspace.collapsed.is_empty());
    assert!(state.documents.tabs.is_empty());
}

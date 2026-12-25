//! The project registry and the `.kodare/` files.

#[cfg(unix)]
use crate::support;

use kodare_core::platform::os::{symlink, Canonical};
use std::fs;
use std::path::Path;

use kodare_lib::error::AppError;
use kodare_lib::project::registry::Registry;
use kodare_lib::project::state::ProjectState;

fn project_json(root: &Path) -> serde_json::Value {
    serde_json::from_slice(&fs::read(root.join(".kodare/project.json")).unwrap()).unwrap()
}

/// Every path below `root`, `.git` aside.
fn tree(root: &Path) -> Vec<String> {
    fn walk(root: &Path, dir: &Path, out: &mut Vec<String>) {
        for e in fs::read_dir(dir).unwrap() {
            let path = e.unwrap().path();
            out.push(path.strip_prefix(root).unwrap().display().to_string());
            if path.is_dir() {
                walk(root, &path, out);
            }
        }
    }
    let mut out = Vec::new();
    walk(root, root, &mut out);
    out.sort();
    out
}

#[test]
fn nothing_is_written_in_a_folder_that_is_not_trusted_until_it_is() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonical().unwrap();
    let reg = Registry::default();
    let opened = reg.open_with(&root, |_, _| false).unwrap();
    assert_eq!((opened.persistent, opened.notices.len()), (true, 0));
    let mut state = ProjectState::default();
    state.terminals.claude.cwd = Some("src".into());
    reg.save(&opened.id, state.clone()).unwrap();
    // Nor through what needs `.kodare/`.
    assert!(kodare_core::project::registry::prepare_project_kodare_dir(&root).is_err());
    assert!(kodare_core::project::held::check(&root).is_err());
    assert_eq!(tree(&root), Vec::<String>::new());
    // The page is loaded again: what it saved is still there.
    assert_eq!(reg.open_with(&root, |_, _| false).unwrap().state, state);

    // Trusted: Kodare's own record, with the identity the trust was given to, and no more.
    assert_eq!(reg.let_go(&opened.id).unwrap(), Vec::<String>::new());
    assert_eq!(
        tree(&root),
        [
            ".kodare",
            ".kodare/.gitignore",
            ".kodare/project.json",
            ".kodare/settings.json"
        ]
        .map(|p| p.replace('/', std::path::MAIN_SEPARATOR_STR))
    );
    assert_eq!(
        project_json(&root)["projectId"],
        opened.project_id.to_string()
    );
}

#[test]
fn opening_a_git_repository_leaves_git_status_clean() {
    let dir = tempfile::tempdir().unwrap();
    let git = |args: &[&str]| kodare_testkit::git(dir.path(), args);
    git(&["init", "-q"]);
    // A new project: Git sees nothing of `.kodare/`, config.json neither.
    let reg = Registry::default();
    let opened = reg.open(dir.path()).unwrap();
    reg.save(&opened.id, ProjectState::default()).unwrap();
    fs::write(dir.path().join(".kodare/config.json"), "{}\n").unwrap();
    assert_eq!(git(&["status", "--porcelain", "--untracked-files=all"]), "");
    reg.close(&opened.id).unwrap();
    fs::remove_dir_all(dir.path().join(".kodare")).unwrap();

    // The older layout (a `workspace/` folder): once the shareable config.json exists, Git sees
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

/// Sets permissions and restores 0o755 on drop, so a failed assertion does not break temp-dir cleanup.
#[cfg(unix)]
struct Mode<'a>(&'a Path);
#[cfg(unix)]
impl<'a> Mode<'a> {
    fn set(path: &'a Path, mode: u32) -> Self {
        kodare_core::platform::os::set_mode(path, mode).unwrap();
        Mode(path)
    }
}
#[cfg(unix)]
impl Drop for Mode<'_> {
    fn drop(&mut self) {
        let _ = kodare_core::platform::os::set_mode(self.0, 0o755);
    }
}

#[cfg(unix)]
#[test]
fn unreadable_project_file_that_cannot_be_moved_aside_is_never_overwritten() {
    // The user's state must not be lost.
    if !support::need_not_root() {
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

    let opened = Registry::default().open(dir.path()).unwrap();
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
    // A repository can ship `.kodare/project.json` as a FIFO or a link to a device; Windows has
    // neither in its file system.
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
            #[cfg(unix)]
            "fifo" => kodare_testkit::fifo(&file),
            "dev-zero" => symlink("/dev/zero", &file).unwrap(),
            _ => symlink(&outside, &file).unwrap(),
        }
        let opened = Registry::default().open(&root).unwrap();
        assert_eq!(opened.state, ProjectState::default(), "{kind}");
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
    // A repository could ship `.kodare` as a link to a directory outside the project.
    let dir = tempfile::tempdir().unwrap();
    let outside = dir.path().join("outside");
    let root = dir.path().join("proj");
    fs::create_dir_all(&outside).unwrap();
    fs::create_dir(&root).unwrap();
    symlink(&outside, root.join(".kodare")).unwrap();
    let opened = Registry::default().open(&root).unwrap();
    assert!(!opened.persistent);
    assert_eq!(fs::read_dir(&outside).unwrap().count(), 0);
}

#[test]
fn project_id_is_salvaged_from_a_rejected_file() {
    // The newer file stays on disk as it is; the malformed one is moved aside and rewritten.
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
        let opened = Registry::default().open(dir.path()).unwrap();
        assert_eq!(
            opened.project_id.to_string(),
            "6f9619ff-8b86-4d01-b42d-00cf4fc964ff",
            "{content}"
        );
        assert_eq!(opened.state, ProjectState::default());
        assert_eq!(project_json(dir.path())["version"], on_disk);
    }
}

#[test]
fn save_refuses_a_kodare_dir_replaced_by_a_symlink_after_open() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("proj");
    let outside = dir.path().join("outside");
    fs::create_dir_all(&root).unwrap();
    fs::create_dir_all(&outside).unwrap();
    let reg = Registry::default();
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
fn existing_kodare_gitignore_is_not_modified_and_root_gitignore_untouched() {
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir(dir.path().join(".kodare")).unwrap();
    fs::write(dir.path().join(".kodare/.gitignore"), "custom\n").unwrap();
    fs::write(dir.path().join(".gitignore"), "target/\n").unwrap();
    Registry::default().open(dir.path()).unwrap();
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
fn only_existing_directories_can_be_opened_and_the_canonical_root_is_stored() {
    let dir = tempfile::tempdir().unwrap();
    let reg = Registry::default();
    assert!(matches!(
        reg.open(&dir.path().join("missing")),
        Err(AppError::NotFound(_))
    ));
    fs::write(dir.path().join("file"), "x").unwrap();
    assert!(matches!(
        reg.open(&dir.path().join("file")),
        Err(AppError::NotADirectory(_))
    ));
    // Who asks knows what it is relative to; Kodare's own folder is never it.
    assert!(matches!(
        reg.open(Path::new("some/dir")),
        Err(AppError::Invalid(_))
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

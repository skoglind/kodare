//! T-P10-02 — Claude Code's settings handled as carefully as Kodare's own files (§4G; gap assessment S-D2..S-D4):
//! whole-file backups, the user's text kept, explicit modes under umask 002, no lost update.
//!
//! Every test here runs under umask 002 (the umask is per process; all tests in this binary set the same one).

use std::fs;
use std::path::{Path, PathBuf};

use kodare_lib::statusline_install::{
    backup, backup_dir, backups, install, set_before_recheck, status, uninstall, BACKUPS_KEPT,
};

const EXE: &str = "/home/u/.local/opt/kodare/kodare";

fn umask_002() {
    // SAFETY: umask only sets the process's file mode creation mask. Windows has none.
    #[cfg(unix)]
    unsafe {
        libc::umask(0o002);
    }
}

fn mode(p: &Path) -> u32 {
    kodare_core::platform::os::mode_of(&fs::metadata(p).unwrap()) & 0o777
}

struct Setup {
    _t: tempfile::TempDir,
    claude: PathBuf,
    file: PathBuf,
    config: PathBuf,
}

fn setup(settings: Option<&str>) -> Setup {
    umask_002();
    let t = tempfile::tempdir().unwrap();
    let claude = t.path().join("claude-config");
    fs::create_dir(&claude).unwrap();
    let config = t.path().join("config");
    fs::create_dir(&config).unwrap();
    kodare_core::platform::os::set_mode(&config, 0o700).unwrap();
    let file = claude.join("settings.json");
    if let Some(s) = settings {
        fs::write(&file, s).unwrap();
    }
    Setup {
        _t: t,
        claude,
        file,
        config,
    }
}

fn version(s: &Setup) -> Option<String> {
    status(&s.file, Some(&s.config), Path::new(EXE)).version
}

fn leftovers(dir: &Path) -> Vec<String> {
    fs::read_dir(dir)
        .unwrap()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| n.starts_with('.'))
        .collect()
}

#[test]
fn install_and_remove_keep_the_users_text_byte_for_byte() {
    let before = "{\n\t\"model\":   \"opus\",\n\t\"statusLine\": {\"type\": \"command\", \"command\": \"mine\"},\n\t\"z\": [1,2]\n}\n";
    let s = setup(Some(before));
    install(&s.file, &s.config, Path::new(EXE), version(&s).as_deref()).unwrap();
    let now = fs::read_to_string(&s.file).unwrap();
    // Only the statusLine value changed, in the file's own indentation.
    assert!(now.starts_with(
        "{\n\t\"model\":   \"opus\",\n\t\"statusLine\": {\n\t\t\"type\": \"command\",\n"
    ));
    assert!(now.ends_with("\t},\n\t\"z\": [1,2]\n}\n"));
    uninstall(&s.file, &s.config, version(&s).as_deref()).unwrap();
    assert_eq!(fs::read_to_string(&s.file).unwrap(), before);
}

#[test]
fn an_added_key_is_taken_out_again_exactly() {
    let before = "{\n    \"a\": 1\n}";
    let s = setup(Some(before));
    install(&s.file, &s.config, Path::new(EXE), version(&s).as_deref()).unwrap();
    let now = fs::read_to_string(&s.file).unwrap();
    assert!(now.starts_with("{\n    \"a\": 1,\n    \"statusLine\": {\n        \"type\""));
    uninstall(&s.file, &s.config, version(&s).as_deref()).unwrap();
    assert_eq!(fs::read_to_string(&s.file).unwrap(), before);
}

#[test]
fn every_write_keeps_a_private_copy_of_the_whole_file_first() {
    let before = "{\"a\": 1}";
    let s = setup(Some(before));
    install(&s.file, &s.config, Path::new(EXE), version(&s).as_deref()).unwrap();
    let after_install = fs::read_to_string(&s.file).unwrap();
    uninstall(&s.file, &s.config, version(&s).as_deref()).unwrap();
    let dir = backup_dir(&s.config);
    assert_eq!(mode(&dir), 0o700);
    let copies = backups(&dir);
    assert_eq!(copies.len(), 2);
    assert_eq!(fs::read_to_string(&copies[0]).unwrap(), before);
    assert_eq!(fs::read_to_string(&copies[1]).unwrap(), after_install);
    for c in &copies {
        assert_eq!(mode(c), 0o600, "{}", c.display());
    }
}

#[test]
fn only_the_newest_backups_are_kept() {
    let s = setup(None);
    let dir = backup_dir(&s.config);
    for i in 0..BACKUPS_KEPT + 5 {
        backup(&dir, format!("{i}").as_bytes()).unwrap();
    }
    let copies = backups(&dir);
    assert_eq!(copies.len(), BACKUPS_KEPT);
    assert_eq!(
        fs::read_to_string(copies.last().unwrap()).unwrap(),
        format!("{}", BACKUPS_KEPT + 4)
    );
    assert_eq!(fs::read_to_string(&copies[0]).unwrap(), "5");
}

#[test]
fn modes_are_explicit_under_umask_002() {
    // A private file stays private; a new file is 0600, its new folder 0700 — never the umask's 0664 / 0775.
    let s = setup(Some("{}"));
    kodare_core::platform::os::set_mode(&s.file, 0o600).unwrap();
    install(&s.file, &s.config, Path::new(EXE), version(&s).as_deref()).unwrap();
    assert_eq!(mode(&s.file), 0o600);
    assert!(
        leftovers(&s.claude).is_empty(),
        "{:?}",
        leftovers(&s.claude)
    );
    assert_eq!(mode(&s.config.join("statusline.json")), 0o600);

    let fresh = setup(None);
    let file = fresh.claude.join("new").join("settings.json");
    install(&file, &fresh.config, Path::new(EXE), None).unwrap();
    assert_eq!(mode(&file), 0o600);
    assert_eq!(mode(file.parent().unwrap()), 0o700);
    // Nothing to copy for a file that did not exist; its removal is copied.
    assert!(backups(&backup_dir(&fresh.config)).is_empty());

    // A shared file keeps its own mode (0644), not the umask's (Unix modes).
    #[cfg(unix)]
    {
        let shared = setup(Some("{}"));
        kodare_core::platform::os::set_mode(&shared.file, 0o644).unwrap();
        install(
            &shared.file,
            &shared.config,
            Path::new(EXE),
            version(&shared).as_deref(),
        )
        .unwrap();
        assert_eq!(mode(&shared.file), 0o644);
    }
}

#[test]
fn a_change_by_claude_while_kodare_writes_is_not_overwritten() {
    let s = setup(Some("{\"a\": 1}"));
    let v = version(&s);
    set_before_recheck(Some(Box::new(|p: &Path| {
        fs::write(p, "{\"a\": 1, \"claude\": true}").unwrap();
    })));
    let r = install(&s.file, &s.config, Path::new(EXE), v.as_deref());
    set_before_recheck(None);
    let e = r.unwrap_err();
    assert!(e.to_string().contains("changed by another program"), "{e}");
    assert_eq!(
        fs::read_to_string(&s.file).unwrap(),
        "{\"a\": 1, \"claude\": true}"
    );
    assert!(leftovers(&s.claude).is_empty());
}

#[test]
fn no_backup_no_write() {
    let s = setup(Some("{\"a\": 1}"));
    // The backup folder cannot be made (a file is in its place): nothing is written.
    fs::create_dir_all(s.config.join("backups")).unwrap();
    fs::write(backup_dir(&s.config), "x").unwrap();
    assert!(install(&s.file, &s.config, Path::new(EXE), version(&s).as_deref()).is_err());
    assert_eq!(fs::read_to_string(&s.file).unwrap(), "{\"a\": 1}");
}

// PR-A-06: a settings.json that is a link to a missing file (a dotfiles checkout not there yet) is refused, not
// replaced by a file; a link to an existing file is written through and stays a link.
#[test]
fn a_dangling_link_is_never_replaced_by_a_file() {
    let s = setup(None);
    let target = s.claude.join("dotfiles-settings.json");
    kodare_core::platform::os::symlink(&target, &s.file).unwrap();
    let st = status(&s.file, Some(&s.config), Path::new(EXE));
    assert!(st.problem.unwrap().contains("does not exist"));
    assert!(install(&s.file, &s.config, Path::new(EXE), None).is_err());
    assert!(fs::symlink_metadata(&s.file)
        .unwrap()
        .file_type()
        .is_symlink());
    assert!(!target.exists());
    fs::write(&target, "{}\n").unwrap();
    install(&s.file, &s.config, Path::new(EXE), version(&s).as_deref()).unwrap();
    assert!(fs::symlink_metadata(&s.file)
        .unwrap()
        .file_type()
        .is_symlink());
    assert!(fs::read_to_string(&target).unwrap().contains("statusLine"));
}

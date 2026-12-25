//! The small config-folder stores (`aiws-trust.json`, `project-trust.json`, `jira-trust.json`,
//! `decision-tell.json`) share one locked update step. Each store still refuses what `load_app_state` refuses and
//! leaves a file it cannot replace alone; new files are 0600 in a 0700 folder. Hostile fixtures only in temp dirs.
#![cfg(unix)]

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::Duration;

use kodare_lib::error::{AppError, AppResult};
use kodare_lib::untold::{Kind, Untold, UntoldStore};
use kodare_lib::{jira_site, project_trust};

const ID: u128 = 7;

type Store = (
    &'static str,
    fn(&Path) -> PathBuf,
    fn(&Path) -> AppResult<()>,
);

fn root() -> PathBuf {
    PathBuf::from("/p/root")
}

fn stores() -> Vec<Store> {
    vec![
        ("aiws-trust", kodare_lib::aiws::trust::trust_path, |c| {
            kodare_lib::aiws::trust::confirm(c, &uuid::Uuid::from_u128(ID), &root(), &root())
        }),
        ("project-trust", project_trust::trust_path, |c| {
            project_trust::set(c, &uuid::Uuid::from_u128(ID), &root(), true)
        }),
        ("jira-trust", jira_site::trust_path, |c| {
            jira_site::confirm(
                c,
                &uuid::Uuid::from_u128(ID),
                &root(),
                "https://x.atlassian.net",
            )
        }),
        (
            "untold",
            |c| c.join("decision-tell.json"),
            |c| {
                let item = Untold::new("DEC-000001", 1);
                let store = UntoldStore::new(Some(c.to_owned()));
                let project = uuid::Uuid::from_u128(ID);
                store.write(Kind::Decision, &project, vec![item])
            },
        ),
    ]
}

/// Runs `f` on a thread and fails the test when it does not finish in 20 s (a FIFO must never hang a store).
fn with_timeout<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> T {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(f());
    });
    rx.recv_timeout(Duration::from_secs(20))
        .expect("store hung")
}

fn mode(p: &Path) -> u32 {
    fs::metadata(p).unwrap().permissions().mode() & 0o777
}

fn set_aside(cfg: &Path) -> usize {
    fs::read_dir(cfg)
        .unwrap()
        .filter(|e| {
            e.as_ref()
                .unwrap()
                .file_name()
                .to_string_lossy()
                .contains(".corrupt-")
        })
        .count()
}

#[test]
fn a_new_file_is_0600_in_a_0700_folder() {
    for (name, path, op) in stores() {
        let dir = tempfile::tempdir().unwrap();
        let cfg = dir.path().join("cfg");
        op(&cfg).unwrap();
        assert_eq!(mode(&cfg), 0o700, "{name}");
        assert_eq!(mode(&path(&cfg)), 0o600, "{name}");
    }
}

#[test]
fn a_fifo_is_not_read_and_does_not_hang() {
    for (name, path, op) in stores() {
        let dir = tempfile::tempdir().unwrap();
        let file = path(dir.path());
        kodare_testkit::fifo(&file);
        let cfg = dir.path().to_path_buf();
        with_timeout(move || op(&cfg)).unwrap();
        assert_eq!(set_aside(dir.path()), 1, "{name}");
        assert!(fs::metadata(&file).unwrap().is_file(), "{name}");
    }
}

#[test]
fn a_symlink_is_not_followed_into_a_write() {
    for (name, path, op) in stores() {
        let dir = tempfile::tempdir().unwrap();
        let file = path(dir.path());
        let target = dir.path().join("target");
        fs::write(&target, "{ not json").unwrap();
        std::os::unix::fs::symlink(&target, &file).unwrap();
        op(dir.path()).unwrap();
        // The unusable link is set aside and a regular file written; the target it pointed at is untouched.
        assert_eq!(fs::read_to_string(&target).unwrap(), "{ not json", "{name}");
        assert!(fs::symlink_metadata(&file).unwrap().is_file(), "{name}");
    }
}

#[test]
fn a_newer_file_is_kept_and_reported() {
    for (name, path, op) in stores() {
        let dir = tempfile::tempdir().unwrap();
        let file = path(dir.path());
        let newer = r#"{"version": 999, "future": true}"#;
        fs::write(&file, newer).unwrap();
        let err = op(dir.path()).unwrap_err();
        assert!(matches!(err, AppError::NotWritable(_)), "{name}: {err:?}");
        assert_eq!(fs::read_to_string(&file).unwrap(), newer, "{name}");
        assert_eq!(set_aside(dir.path()), 0, "{name}");
    }
}

#[test]
fn a_file_that_cannot_be_read_stays_and_is_reported() {
    for (name, path, op) in stores() {
        let dir = tempfile::tempdir().unwrap();
        let file = path(dir.path());
        fs::write(&file, "{}").unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o000)).unwrap();
        if fs::read(&file).is_ok() {
            continue; // running as root: permissions do not apply
        }
        let err = op(dir.path()).unwrap_err();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o600)).unwrap();
        assert!(matches!(err, AppError::NotWritable(_)), "{name}: {err:?}");
        assert_eq!(fs::read_to_string(&file).unwrap(), "{}", "{name}");
        assert_eq!(set_aside(dir.path()), 0, "{name}");
    }
}

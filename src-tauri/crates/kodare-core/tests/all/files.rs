//! Files outside the project guard, with hostile input.

use std::fs;
use std::io::ErrorKind;
use std::os::unix::fs::{symlink, MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::Duration;

use kodare_core::files::{self, Links, OTHERS};
use kodare_core::platform::os;
use kodare_testkit::fifo;

/// An open of a FIFO without a writer waits for ever.
#[test]
fn only_a_regular_file_is_read_and_nothing_else_is_waited_for() {
    let t = tempfile::tempdir().unwrap();
    let at = |name: &str| t.path().join(name);
    fifo(&at("fifo"));
    fs::write(at("file"), "x").unwrap();
    for (link, target) in [
        ("to-file", "file"),
        ("to-fifo", "fifo"),
        ("to-zero", "/dev/zero"),
    ] {
        symlink(target, at(link)).unwrap();
    }
    let read = |path: PathBuf, links| {
        let (tell, told) = mpsc::channel();
        std::thread::spawn(move || tell.send(files::read(&path, links, 100)));
        told.recv_timeout(Duration::from_secs(20))
            .expect("it waits")
    };
    assert_eq!(read(at("to-file"), Links::Follow).unwrap(), b"x");
    for (path, links) in [
        (at("fifo"), Links::Refuse),
        (at("fifo"), Links::Follow),
        (at("to-fifo"), Links::Follow),
        (at("to-zero"), Links::Follow),
        (at("to-file"), Links::Refuse),
        (t.path().to_owned(), Links::Refuse),
    ] {
        let e = read(path.clone(), links).unwrap_err();
        assert_eq!(e.kind(), ErrorKind::InvalidData, "{path:?}: {e}");
    }
}

#[test]
fn the_limit_holds_whatever_the_file_says_its_size_is() {
    let t = tempfile::tempdir().unwrap();
    let path = t.path().join("f");
    fs::write(&path, [b'x'; 100]).unwrap();
    assert_eq!(files::read(&path, Links::Refuse, 100).unwrap().len(), 100);
    let too_large = |path: &Path, max| {
        let e = files::read(path, Links::Refuse, max).unwrap_err();
        assert_eq!(e.kind(), ErrorKind::FileTooLarge);
    };
    too_large(&path, 99);
    // It says 0 bytes and holds more.
    #[cfg(target_os = "linux")]
    too_large(Path::new("/proc/self/status"), 100);
}

fn mode(path: &Path) -> u32 {
    fs::symlink_metadata(path).unwrap().permissions().mode() & 0o7777
}

fn set_mode(path: &Path, mode: u32) {
    fs::set_permissions(path, fs::Permissions::from_mode(mode)).unwrap();
}

#[test]
fn a_required_private_folder_is_real_closed_and_this_users() {
    let t = tempfile::tempdir().unwrap();
    let at = |name: &str| t.path().join(name);
    files::require_private_dir(&at("mine")).unwrap();
    files::require_private_dir(&at("mine")).unwrap();
    assert_eq!(mode(&at("mine")), 0o700);
    symlink("mine", at("link")).unwrap();
    symlink("nowhere", at("dangling")).unwrap();
    fs::write(at("file"), "").unwrap();
    let mut refused: Vec<PathBuf> = ["link", "dangling", "file"].map(at).into();
    for open in [0o750, 0o705, 0o710, 0o1777] {
        let dir = at(&format!("{open:o}"));
        fs::create_dir(&dir).unwrap();
        set_mode(&dir, open);
        refused.push(dir);
    }
    for dir in &refused {
        let before = mode(dir);
        for got in [
            files::require_private_dir(dir),
            files::check_private_dir(dir),
        ] {
            assert_eq!(got.unwrap_err().kind(), ErrorKind::InvalidData, "{dir:?}");
        }
        assert_eq!(mode(dir), before, "{dir:?} is not changed");
    }
    assert!(!at("nowhere").exists());
    let missing = files::check_private_dir(&at("missing")).unwrap_err();
    assert_eq!(missing.kind(), ErrorKind::NotFound);
}

#[test]
fn what_belongs_to_somebody_else_is_not_this_users_own() {
    let t = tempfile::tempdir().unwrap();
    let (mine, root) = (fs::metadata(t.path()).unwrap(), fs::metadata("/").unwrap());
    assert!(files::is_own(&mine, 0) && os::owned_by_me(t.path()));
    if root.uid() == mine.uid() {
        return; // run as root: nothing here is somebody else's
    }
    assert!(!files::is_own(&root, 0) && !os::owned_by_me(Path::new("/")));
    let etc = files::check_private_dir(Path::new("/etc")).unwrap_err();
    assert_eq!(etc.kind(), ErrorKind::InvalidData);
    let passwd = files::read_own(Path::new("/etc/passwd"), 0, 1 << 20).unwrap_err();
    assert_eq!(passwd.kind(), ErrorKind::InvalidData);
}

#[test]
fn an_own_file_is_read_only_as_closed_as_the_caller_asks_and_never_through_a_link() {
    let t = tempfile::tempdir().unwrap();
    let path = t.path().join("f");
    fs::write(&path, "x").unwrap();
    for (bits, private, not_writable) in [
        (0o600, true, true),
        (0o644, false, true),
        (0o620, false, false),
        (0o602, false, false),
    ] {
        set_mode(&path, bits);
        assert_eq!(
            files::read_own(&path, OTHERS, 1).is_ok(),
            private,
            "{bits:o}"
        );
        assert_eq!(
            files::read_own(&path, 0o022, 1).is_ok(),
            not_writable,
            "{bits:o}"
        );
    }
    set_mode(&path, 0o600);
    symlink("f", t.path().join("link")).unwrap();
    assert!(files::read_own(&t.path().join("link"), 0, 1).is_err());
}

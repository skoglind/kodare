//! Moves an entry to the desktop's trash (freedesktop.org Trash 1.0). Never deletes: when no trash
//! can be used the entry stays.
//! - The home trash on the same file system, else the file system's own: `$topdir/.Trash/$uid` when
//!   `.Trash` is a real folder with the sticky bit, else `$topdir/.Trash-$uid`.
//! - That one may lie inside an untrusted repository (a project at a drive's top): it, `files/` and
//!   `info/` must be real folders of the user's, never links, before anything is created in them.

use std::ffi::OsString;
use std::io::Write;
use std::os::fd::AsFd;
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use kodare_core::{files, time, xdg};

use crate::error::AppResult;
use crate::fs::guard::{refuse_kodare_dir, resolve_entry};
use crate::platform::trash_errors::{no_free_name, no_trash, not_moved, unwritable_trash};

/// Which trash to use.
pub enum Target<'a> {
    /// The home trash when on the same file system, else the file system's own.
    Auto { data_home: &'a Path },
    /// The trash of the file system with this top folder, for the tests.
    Topdir(&'a Path),
}

/// `data_home` is `$XDG_DATA_HOME`. A link is trashed as the link itself.
pub fn trash(root: &Path, rel: &Path, data_home: &Path) -> AppResult<()> {
    trash_to(root, rel, Target::Auto { data_home })
}

pub fn trash_to(root: &Path, rel: &Path, target: Target<'_>) -> AppResult<()> {
    let entry = resolve_entry(root, rel)?;
    refuse_kodare_dir(root, &entry)?;
    let dev = entry.meta.dev();
    let home = match target {
        Target::Auto { data_home } => {
            let home_trash = data_home.join("Trash");
            match ensure_home_trash(&home_trash) {
                Ok(()) if same_device(&home_trash, dev) => Some(home_trash),
                _ => None,
            }
        }
        Target::Topdir(_) => None,
    };
    let (trash_dir, info_path) = match home {
        Some(home_trash) => (home_trash, entry.path.clone()),
        None => {
            let top = match target {
                Target::Topdir(top) => top.to_path_buf(),
                Target::Auto { .. } => topdir(&entry.parent, dev),
            };
            let dir = topdir_trash(&top).map_err(|e| no_trash(rel, e))?;
            let relative = entry
                .path
                .strip_prefix(&top)
                .unwrap_or(&entry.path)
                .to_path_buf();
            (dir, relative)
        }
    };
    let info = trash_info(&info_path, &time::local_date_time(SystemTime::now()));
    // `NAME.N.trashinfo` must fit NAME_MAX (255 bytes).
    let mut name = entry.name.as_bytes().to_vec();
    name.truncate(MAX_TRASH_NAME);
    for n in 1..=10_000u32 {
        let mut candidate = name.clone();
        if n > 1 {
            candidate.extend_from_slice(format!(".{n}").as_bytes());
        }
        let candidate = OsString::from_vec(candidate);
        let mut info_name = candidate.clone();
        info_name.push(".trashinfo");
        let info_file = trash_dir.join("info").join(&info_name);
        let mut f = match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&info_file)
        {
            Ok(f) => f,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(unwritable_trash(rel, &trash_dir, e)),
        };
        if let Err(e) = f.write_all(info.as_bytes()).and_then(|()| f.sync_all()) {
            let _ = std::fs::remove_file(&info_file);
            return Err(unwritable_trash(rel, &trash_dir, e));
        }
        let dest = trash_dir.join("files").join(&candidate);
        // From the entry's folder opened beneath the root to the trash, by its path. Only the
        // open's EXDEV is an escape: the rename's own means another mount (a bind mount of the same
        // file system), not a path outside the root.
        let at = match crate::fs::beneath::open_dir(root, &entry.parent) {
            Ok(at) => at,
            Err(e) => {
                let _ = std::fs::remove_file(&info_file);
                return Err(crate::fs::guard::beneath_error(rel, e));
            }
        };
        let moved = crate::fs::beneath::move_new(
            at.as_fd(),
            &entry.name,
            crate::fs::beneath::cwd(),
            dest.as_os_str(),
        );
        match moved {
            Ok(()) => return Ok(()),
            Err(e) => {
                let _ = std::fs::remove_file(&info_file);
                if e.kind() == std::io::ErrorKind::AlreadyExists {
                    continue; // a stray file without info: try the next name
                }
                return Err(not_moved(rel, e));
            }
        }
    }
    Err(no_free_name(rel))
}

/// Leaves room for `.NNNNN.trashinfo`.
const MAX_TRASH_NAME: usize = 230;

/// `$XDG_DATA_HOME`, else `~/.local/share`.
pub fn data_home() -> Option<PathBuf> {
    xdg::base_dir("XDG_DATA_HOME", &[".local", "share"])
}

/// The home trash is the user's own: links there (dotfile setups) are followed.
fn ensure_home_trash(dir: &Path) -> std::io::Result<()> {
    files::create_private_dir(&dir.join("files"))?;
    files::create_private_dir(&dir.join("info"))
}

/// The folder and its `files/` and `info/`: created 0700 if missing, else required to be a real
/// folder of this user's, whatever its mode, before anything inside is touched.
fn ensure_strict_trash(dir: &Path) -> std::io::Result<()> {
    for d in [dir.to_path_buf(), dir.join("files"), dir.join("info")] {
        files::create_private_dir(&d)?;
        if !is_own_real_dir(&d) {
            return Err(std::io::Error::other(format!(
                "{} is not a directory owned by you",
                d.display()
            )));
        }
    }
    Ok(())
}

fn same_device(path: &Path, dev: u64) -> bool {
    std::fs::metadata(path).is_ok_and(|m| m.dev() == dev)
}

/// Of the file system holding `dir` (canonical).
fn topdir(dir: &Path, dev: u64) -> PathBuf {
    let mut top = dir.to_path_buf();
    while let Some(parent) = top.parent() {
        if !same_device(parent, dev) {
            break;
        }
        top = parent.to_path_buf();
    }
    top
}

/// `top`: the top folder of the file system.
pub fn topdir_trash(top: &Path) -> std::io::Result<PathBuf> {
    // SAFETY: getuid never fails.
    let uid = unsafe { libc::getuid() };
    let shared = top.join(".Trash");
    if let Ok(m) = std::fs::symlink_metadata(&shared) {
        if m.is_dir() && m.mode() & 0o1000 != 0 {
            let dir = shared.join(uid.to_string());
            if ensure_strict_trash(&dir).is_ok() {
                return Ok(dir);
            }
        }
    }
    let own = top.join(format!(".Trash-{uid}"));
    ensure_strict_trash(&own)?;
    Ok(own)
}

fn is_own_real_dir(dir: &Path) -> bool {
    std::fs::symlink_metadata(dir).is_ok_and(|m| m.is_dir() && files::is_own(&m, 0))
}

/// `Path` percent-encoded, but for the unreserved set and `/`; local time.
pub fn trash_info(path: &Path, deletion_date: &str) -> String {
    let encoded = crate::percent::encode(path.as_os_str().as_bytes(), |_, _| false);
    format!("[Trash Info]\nPath={encoded}\nDeletionDate={deletion_date}\n")
}

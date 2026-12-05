//! `fs_trash` (AC-M3-05): moves an entry to the desktop trash per the freedesktop.org Trash specification 1.0, so
//! Dolphin and other file managers can restore it (D-029). Never deletes: when no trash on the entry's file system can
//! be used, the operation fails and the entry stays.
//!
//! - The home trash `$XDG_DATA_HOME/Trash` is used when the entry is on the same file system.
//! - Otherwise the file system's own trash: `$topdir/.Trash/$uid` (only if `.Trash` is a real directory with the
//!   sticky bit), else `$topdir/.Trash-$uid` (created 0700; refused if it is a link or not ours).
//! - `info/NAME.trashinfo` is created exclusively first (reserving NAME), then the entry is renamed into `files/NAME`
//!   without replacing anything; on failure the info file is removed again.
//! - A file-system trash may lie inside an untrusted repository (a project opened at a drive's top): it, `files/` and
//!   `info/` must be real directories owned by the user — never links — before anything is created in them
//!   (F-T-M3-02-01). Names in the trash are shortened when needed (the original name is in `Path=`).
//!
//! A link is trashed as the link itself.

use std::ffi::OsString;
use std::io::Write;
use std::os::fd::AsFd;
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};

use crate::error::{AppError, AppResult};
use crate::fs::guard::{refuse_kodare_dir, resolve_entry, shown};

/// Which trash to use.
pub enum Target<'a> {
    /// The home trash under `$XDG_DATA_HOME` when on the same file system, else the file system's own trash.
    Auto { data_home: &'a Path },
    /// The trash of the file system whose top directory is this (tests).
    Topdir(&'a Path),
}

/// Moves `rel` of `root` to the trash. `data_home` is `$XDG_DATA_HOME` (absolute).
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
    let info = trash_info(&info_path, &local_time_now());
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
        // From the entry's directory opened beneath the root (J16) to the trash (outside it, by its path).
        // Only the open's EXDEV is an escape: the rename's own EXDEV means another mount (a bind mount of the same
        // file system), not a path outside the root (PR-A-03).
        let at = match crate::fs::beneath::open_dir(root, &entry.parent) {
            Ok(at) => at,
            Err(e) => {
                let _ = std::fs::remove_file(&info_file);
                return Err(crate::fs::guard::beneath_error(rel, e));
            }
        };
        let moved = crate::fs::beneath::rename_at(
            at.as_fd(),
            &entry.name,
            crate::fs::beneath::cwd(),
            dest.as_os_str(),
            true,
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

// What failed, each naming the entry once, first, as "<path>: <reason>; nothing was deleted": the notice around it
// ("Could not move a.md to the trash: …") names the operation and drops the leading path when it names the entry
// itself (F-T-M4-07-02).

/// The file system's own trash cannot be used.
pub(crate) fn no_trash(rel: &Path, e: std::io::Error) -> AppError {
    AppError::Io(format!(
        "{}: no usable trash on its file system ({e}); nothing was deleted",
        shown(rel)
    ))
}

/// The trash's record of the entry (`info/NAME.trashinfo`) could not be written; the trash folder is named, not the
/// record (whose name repeats the entry's).
pub(crate) fn unwritable_trash(rel: &Path, trash_dir: &Path, e: std::io::Error) -> AppError {
    AppError::Io(format!(
        "{}: the trash {} cannot be written ({e}); nothing was deleted",
        shown(rel),
        trash_dir.display()
    ))
}

/// The move into the trash failed (another mount, no permission).
pub(crate) fn not_moved(rel: &Path, e: std::io::Error) -> AppError {
    AppError::Io(format!("{}: {e}; nothing was deleted", shown(rel)))
}

pub(crate) fn no_free_name(rel: &Path) -> AppError {
    AppError::Io(format!(
        "{}: no free name in the trash; nothing was deleted",
        shown(rel)
    ))
}

/// Longest name used inside the trash (room for `.NNNNN.trashinfo`).
const MAX_TRASH_NAME: usize = 230;

/// `$XDG_DATA_HOME` (absolute), else `$HOME/.local/share`; the host's in a Flatpak (`crate::xdg::base_var`), so a file
/// goes to the user's own trash, not one inside `~/.var/app` (TASK-000045).
pub fn data_home() -> Option<PathBuf> {
    crate::xdg::base_var("XDG_DATA_HOME")
        .filter(|p| p.is_absolute())
        .or_else(|| {
            std::env::var_os("HOME")
                .map(PathBuf::from)
                .filter(|p| p.is_absolute())
                .map(|h| h.join(".local/share"))
        })
}

/// The home trash is the user's own: links there (dotfile setups) are followed.
fn ensure_home_trash(dir: &Path) -> std::io::Result<()> {
    let mut b = std::fs::DirBuilder::new();
    b.recursive(true).mode(0o700);
    b.create(dir.join("files"))?;
    b.create(dir.join("info"))
}

/// A file-system trash directory and its `files/` and `info/`: each created (0700) if missing, else required to be a
/// real directory owned by `uid` — checked before anything inside is touched.
fn ensure_strict_trash(dir: &Path, uid: u32) -> std::io::Result<()> {
    for d in [dir.to_path_buf(), dir.join("files"), dir.join("info")] {
        match std::fs::symlink_metadata(&d) {
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let mut b = std::fs::DirBuilder::new();
                b.mode(0o700);
                match b.create(&d) {
                    Ok(()) => {}
                    Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
                    Err(e) => return Err(e),
                }
            }
            Err(e) => return Err(e),
        }
        if !is_own_real_dir(&d, uid) {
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

/// The top directory of the file system holding `dir` (canonical).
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

/// The trash of the file system whose top directory is `top`: `.Trash/$uid` when `.Trash` is a real sticky
/// directory, else `.Trash-$uid`.
pub fn topdir_trash(top: &Path) -> std::io::Result<PathBuf> {
    // SAFETY: getuid never fails.
    let uid = unsafe { libc::getuid() };
    let shared = top.join(".Trash");
    if let Ok(m) = std::fs::symlink_metadata(&shared) {
        if m.is_dir() && m.mode() & 0o1000 != 0 {
            let dir = shared.join(uid.to_string());
            if ensure_strict_trash(&dir, uid).is_ok() {
                return Ok(dir);
            }
        }
    }
    let own = top.join(format!(".Trash-{uid}"));
    ensure_strict_trash(&own, uid)?;
    Ok(own)
}

fn is_own_real_dir(dir: &Path, uid: u32) -> bool {
    std::fs::symlink_metadata(dir).is_ok_and(|m| m.is_dir() && m.uid() == uid)
}

/// The `.trashinfo` content: `Path` percent-encoded (bytes outside the unreserved set and `/`), local time.
pub fn trash_info(path: &Path, deletion_date: &str) -> String {
    let mut encoded = String::new();
    for &b in path.as_os_str().as_bytes() {
        if b.is_ascii_alphanumeric() || b"-_.~/".contains(&b) {
            encoded.push(b as char);
        } else {
            encoded.push_str(&format!("%{b:02X}"));
        }
    }
    format!("[Trash Info]\nPath={encoded}\nDeletionDate={deletion_date}\n")
}

/// Local time as `YYYY-MM-DDThh:mm:ss`.
fn local_time_now() -> String {
    // SAFETY: time(NULL) and localtime_r with valid pointers.
    unsafe {
        let now = libc::time(std::ptr::null_mut());
        let mut tm: libc::tm = std::mem::zeroed();
        if libc::localtime_r(&now, &mut tm).is_null() {
            return "1970-01-01T00:00:00".into();
        }
        format!(
            "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}",
            tm.tm_year + 1900,
            tm.tm_mon + 1,
            tm.tm_mday,
            tm.tm_hour,
            tm.tm_min,
            tm.tm_sec
        )
    }
}

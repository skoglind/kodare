//! Backups before every save (REQ-DOC-25, T-M4-16, D-062, D-072): before Kodare replaces an existing file, the
//! backend copies the file as it was into a private folder under `/tmp`, so a write error or an IDE bug never costs a
//! file. A backup that cannot be made stops the save.
//!
//! Layout: `<base>/<scope>/<file>/<time>.bak`
//! - `<base>`: `$XDG_RUNTIME_DIR/kodare-backups` (the user's own tmpfs, 0700 by the system, emptied at logout and
//!   reboot), else `/tmp/kodare-backups-<uid>` (F-T-M4-16-01: in the shared `/tmp` another user could take the name
//!   first). Every folder is created 0700 and checked — when writing, listing and reading — to be a real folder owned
//!   by this user and closed to others, never a link (F-T-M4-16-02).
//! - `<scope>`: the first 16 hex digits of the SHA-256 of the project's canonical root (stable across sessions, not
//!   taken from the project's own files), or `global-settings`.
//! - `<file>`: the same hash of the file's path relative to the root; the folder holds `path` with that relative path.
//! - `<time>.bak`: the nanoseconds since the epoch when the backup was made (0600, created exclusively).
//!
//! The last [`KEEP_PER_FILE`] backups per file are kept, and at most [`MAX_TOTAL`] bytes in all (oldest first, never
//! the one just made). A file over [`MAX_ONE`] is not backed up (the save goes on; D-072), and a backup equal to the
//! newest one is not made again (F-T-M4-16-05).
//! `/tmp` is emptied at reboot: these are short-term backups, not history (Git is).
//!
//! Before the copy, the free space of the backup folder's file system is checked (D-072 triage, D-144): a backup that
//! would leave less than [`FREE_RESERVE`] free is not made (an error, like any other failed backup). A failed backup
//! stops the save; the caller turns it into `BackupFailed`, and the user may then save once without a backup (J15).

use std::fs::{self, DirBuilder, OpenOptions};
use std::io::{ErrorKind, Read, Write};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use sha2::{Digest, Sha256};

use crate::error::{AppError, AppResult};

pub const KEEP_PER_FILE: usize = 10;
pub const MAX_TOTAL: u64 = 200 * 1024 * 1024;
/// Files larger than this are not backed up (the editor reads at most 50 MB, F-T-M4-16-04).
pub const MAX_ONE: u64 = 50 * 1024 * 1024;
/// What a backup must leave free on its file system (the runtime folder is a small tmpfs shared with the session).
pub const FREE_RESERVE: u64 = 4 * 1024 * 1024;
const PATH_FILE: &str = "path";
const SUFFIX: &str = ".bak";

/// One backup of a file, newest first in a listing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupInfo {
    /// Its name (`<nanoseconds>.bak`), used to read it.
    pub name: String,
    /// When it was made, milliseconds since the epoch.
    pub time_ms: u64,
    pub size: u64,
}

/// Where backups are kept; tests use their own folder.
#[derive(Debug, Clone)]
pub struct Store {
    base: PathBuf,
}

fn hash16(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest[..8].iter().map(|b| format!("{b:02x}")).collect()
}

/// The scope of a project's backups (its canonical root).
pub fn project_scope(root: &Path) -> String {
    use std::os::unix::ffi::OsStrExt;
    hash16(root.as_os_str().as_bytes())
}

pub const GLOBAL_SETTINGS_SCOPE: &str = "global-settings";

fn io(what: &Path, e: std::io::Error) -> AppError {
    AppError::Io(format!("backup {}: {e}", what.display()))
}

/// The open file to back up could not be read. Not named here: the caller's message names it, so it is named once
/// (F-T-M4-07-02).
pub(crate) fn source_error(e: std::io::Error) -> AppError {
    AppError::Io(format!("the file could not be read ({e})"))
}

/// Creates `dir` (0700) if missing and checks it: a real folder owned by this user, not reachable by others.
fn private_dir(dir: &Path) -> AppResult<()> {
    match DirBuilder::new().mode(0o700).create(dir) {
        Ok(()) => {}
        Err(e) if e.kind() == ErrorKind::AlreadyExists => {}
        Err(e) => return Err(io(dir, e)),
    }
    check_private(dir)
}

/// Whether `meta` is this user's own (uid) and closed to others.
fn owned_private(meta: &fs::Metadata) -> bool {
    // SAFETY: getuid has no preconditions.
    let uid = unsafe { libc::getuid() };
    meta.uid() == uid && meta.mode() & 0o077 == 0
}

/// Checks an existing `dir`: a real folder (not a link) of this user, closed to others.
fn check_private(dir: &Path) -> AppResult<()> {
    let meta = fs::symlink_metadata(dir).map_err(|e| io(dir, e))?;
    if !meta.file_type().is_dir() || !owned_private(&meta) {
        return Err(AppError::Io(format!(
            "backup folder {} is not a private folder of this user; the file was not saved",
            dir.display()
        )));
    }
    Ok(())
}

impl Store {
    /// `$XDG_RUNTIME_DIR/kodare-backups` when that is an absolute path ([`crate::platform::runtime_dir`]), else
    /// `/tmp/kodare-backups-<uid>`: this store's own fallback, since a save cannot go on without a backup.
    pub fn system() -> Self {
        let base = match crate::platform::runtime_dir() {
            Some(dir) => dir.join("kodare-backups"),
            None => {
                // SAFETY: getuid has no preconditions.
                let uid = unsafe { libc::getuid() };
                PathBuf::from(format!("/tmp/kodare-backups-{uid}"))
            }
        };
        Store { base }
    }

    /// The folders leading to a file's backups exist and are private (for listing and reading); false when they are
    /// missing, an error when one is not this user's private folder.
    fn checked_chain(&self, scope: &str, rel: &Path) -> AppResult<bool> {
        for dir in [
            self.base.clone(),
            self.base.join(scope),
            self.file_dir(scope, rel),
        ] {
            match fs::symlink_metadata(&dir) {
                Err(e) if e.kind() == ErrorKind::NotFound => return Ok(false),
                _ => check_private(&dir)?,
            }
        }
        Ok(true)
    }

    pub fn at(base: PathBuf) -> Self {
        Store { base }
    }

    fn file_dir(&self, scope: &str, rel: &Path) -> PathBuf {
        use std::os::unix::ffi::OsStrExt;
        self.base
            .join(scope)
            .join(hash16(rel.as_os_str().as_bytes()))
    }

    /// Copies `file` (the existing file about to be replaced; `rel` names it within `scope`). An error means no
    /// backup: the caller must not save.
    pub fn backup(&self, scope: &str, rel: &Path, file: &Path) -> AppResult<()> {
        let source = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NONBLOCK)
            .open(file)
            .map_err(|e| io(file, e))?;
        self.backup_open(scope, rel, source)
    }

    /// [`Store::backup`] of a file already open (a project file is opened beneath its root, J16). An error reading it
    /// does not name it ([`source_error`]): the caller's message does.
    pub fn backup_open(&self, scope: &str, rel: &Path, source: std::fs::File) -> AppResult<()> {
        let dir = self.file_dir(scope, rel);
        private_dir(&self.base)?;
        private_dir(&self.base.join(scope))?;
        private_dir(&dir)?;
        let size = source.metadata().map_err(source_error)?.len();
        if size > MAX_ONE {
            return Ok(());
        }
        let mut bytes = Vec::new();
        source
            .take(MAX_ONE + 1)
            .read_to_end(&mut bytes)
            .map_err(source_error)?;
        if bytes.len() as u64 > MAX_ONE {
            return Ok(());
        }
        enough_space(&dir, bytes.len() as u64)?;
        // The same as the newest backup (a failed save, a setting written back): nothing new to keep.
        let mut existing = entries(&dir);
        existing.sort_by(|a, b| b.name.cmp(&a.name));
        if let Some(newest) = existing.first() {
            if newest.size == bytes.len() as u64
                && fs::read(dir.join(&newest.name)).is_ok_and(|old| old == bytes)
            {
                return Ok(());
            }
        }
        let path_file = dir.join(PATH_FILE);
        if fs::symlink_metadata(&path_file).is_err() {
            use std::os::unix::ffi::OsStrExt;
            write_new(&path_file, rel.as_os_str().as_bytes()).or_else(|e| {
                if e.kind() == ErrorKind::AlreadyExists {
                    Ok(())
                } else {
                    Err(io(&path_file, e))
                }
            })?;
        }
        let newest = existing.first().map(|b| b.name.clone());
        let mut nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        // Names order the backups: a clock set back still files the new one after the newest (F-T-M4-16-07).
        if let Some(n) = newest
            .as_deref()
            .and_then(|n| n.strip_suffix(SUFFIX))
            .and_then(|n| n.parse::<u128>().ok())
        {
            nanos = nanos.max(n + 1);
        }
        let made = loop {
            let name = format!("{nanos:020}{SUFFIX}");
            let target = dir.join(&name);
            match write_new(&target, &bytes) {
                Ok(()) => break target,
                Err(e) if e.kind() == ErrorKind::AlreadyExists => nanos += 1,
                Err(e) => {
                    let _ = fs::remove_file(&target);
                    return Err(io(&target, e));
                }
            }
        };
        self.prune_file(&dir);
        self.prune_total(&made);
        Ok(())
    }

    /// After `from` (a file or a folder, relative to the scope's root) was renamed or moved to `to`, its backups — and
    /// those of every file under a folder — follow (BL-12, F-M4-R-06): each file's backup folder is renamed to the new
    /// path's and its `path` file rewritten. A file whose new path already has backups keeps both sets apart (the old
    /// ones stay under the old name). Best effort: a failure leaves the backups under the old path; it never fails the
    /// rename. Returns how many files' backups moved.
    pub fn follow_rename(&self, scope: &str, from: &Path, to: &Path) -> usize {
        use std::os::unix::ffi::{OsStrExt, OsStringExt};
        let scope_dir = self.base.join(scope);
        if fs::symlink_metadata(&scope_dir).is_err() || check_private(&scope_dir).is_err() {
            return 0;
        }
        let Ok(entries) = fs::read_dir(&scope_dir) else {
            return 0;
        };
        let mut moved = 0;
        for entry in entries.flatten() {
            let dir = entry.path();
            if check_private(&dir).is_err() {
                continue;
            }
            // The `path` file: a few hundred bytes at most (a relative path).
            let Ok(bytes) = fs::read(dir.join(PATH_FILE)) else {
                continue;
            };
            if bytes.len() > 4096 {
                continue;
            }
            let old = PathBuf::from(std::ffi::OsString::from_vec(bytes));
            let Ok(rest) = old.strip_prefix(from) else {
                continue;
            };
            let new = if rest.as_os_str().is_empty() {
                to.to_path_buf()
            } else {
                to.join(rest)
            };
            let target = self.file_dir(scope, &new);
            if fs::symlink_metadata(&target).is_ok() || fs::rename(&dir, &target).is_err() {
                continue;
            }
            // The new path, written next to the old file and renamed over it.
            let tmp = target.join(format!(".{PATH_FILE}.new"));
            let _ = fs::remove_file(&tmp);
            if write_new(&tmp, new.as_os_str().as_bytes()).is_ok()
                && fs::rename(&tmp, target.join(PATH_FILE)).is_ok()
            {
                moved += 1;
            } else {
                let _ = fs::remove_file(&tmp);
                // The folder is under the new path's name but still says the old path: put it back.
                let _ = fs::rename(&target, &dir);
            }
        }
        moved
    }

    /// The backups of `rel` in `scope`, newest first.
    pub fn list(&self, scope: &str, rel: &Path) -> AppResult<Vec<BackupInfo>> {
        if !self.checked_chain(scope, rel)? {
            return Ok(Vec::new());
        }
        let dir = self.file_dir(scope, rel);
        let mut list = entries(&dir);
        list.sort_by(|a, b| b.name.cmp(&a.name));
        Ok(list)
    }

    /// The contents of backup `name` of `rel` in `scope`.
    pub fn read(&self, scope: &str, rel: &Path, name: &str) -> AppResult<Vec<u8>> {
        if !valid_name(name) {
            return Err(AppError::Invalid(format!("{name} is not a backup")));
        }
        if !self.checked_chain(scope, rel)? {
            return Err(AppError::NotFound(format!("the backup {name}")));
        }
        let path = self.file_dir(scope, rel).join(name);
        let file = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW)
            .open(&path)
            .map_err(|e| match e.kind() {
                ErrorKind::NotFound => AppError::NotFound(format!("the backup {name}")),
                _ => io(&path, e),
            })?;
        let meta = file.metadata().map_err(|e| io(&path, e))?;
        if !meta.is_file() || !owned_private(&meta) {
            return Err(AppError::Io(format!(
                "{} is not a backup of this user",
                path.display()
            )));
        }
        let mut bytes = Vec::new();
        file.take(MAX_ONE + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| io(&path, e))?;
        if bytes.len() as u64 > MAX_ONE {
            return Err(AppError::TooLarge(format!("the backup {name}")));
        }
        Ok(bytes)
    }

    fn prune_file(&self, dir: &Path) {
        let mut list = entries(dir);
        list.sort_by(|a, b| b.name.cmp(&a.name));
        for old in list.iter().skip(KEEP_PER_FILE) {
            let _ = fs::remove_file(dir.join(&old.name));
        }
    }

    /// Removes the oldest backups of all files until at most MAX_TOTAL bytes remain; never `keep` (just made).
    fn prune_total(&self, keep: &Path) {
        let mut all: Vec<(String, PathBuf, u64)> = Vec::new();
        for scope in read_dirs(&self.base) {
            for dir in read_dirs(&scope) {
                for b in entries(&dir) {
                    all.push((b.name.clone(), dir.join(&b.name), b.size));
                }
            }
        }
        let mut total: u64 = all.iter().map(|(_, _, s)| s).sum();
        if total <= MAX_TOTAL {
            return;
        }
        all.sort_by(|a, b| a.0.cmp(&b.0));
        for (_, path, size) in all {
            if total <= MAX_TOTAL {
                break;
            }
            if path == keep {
                continue;
            }
            if fs::remove_file(&path).is_ok() {
                total -= size;
            }
        }
    }
}

/// The bytes free for this user on the file system of `dir`.
pub(crate) fn free_bytes(dir: &Path) -> std::io::Result<u64> {
    use std::os::unix::ffi::OsStrExt;
    let c = std::ffi::CString::new(dir.as_os_str().as_bytes())
        .map_err(|_| std::io::Error::new(ErrorKind::InvalidInput, "a NUL in the path"))?;
    // SAFETY: statvfs is plain data; all zeroes is a valid value to be filled.
    let mut st: libc::statvfs = unsafe { std::mem::zeroed() };
    // SAFETY: `c` is a valid C string and `st` a valid statvfs to fill.
    if unsafe { libc::statvfs(c.as_ptr(), &mut st) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    #[allow(clippy::unnecessary_cast)]
    Ok((st.f_bavail as u64).saturating_mul(st.f_frsize as u64))
}

/// Refuses a backup of `size` bytes that would leave less than [`FREE_RESERVE`] free in `dir` (D-144).
fn enough_space(dir: &Path, size: u64) -> AppResult<()> {
    let free = free_bytes(dir).map_err(|e| io(dir, e))?;
    if free < size.saturating_add(FREE_RESERVE) {
        return Err(AppError::Io(format!(
            "not enough free space for a backup in {} ({} KiB free, {} KiB needed)",
            dir.display(),
            free / 1024,
            (size + FREE_RESERVE).div_ceil(1024)
        )));
    }
    Ok(())
}

fn valid_name(name: &str) -> bool {
    name.strip_suffix(SUFFIX)
        .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

fn write_new(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut f = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)?;
    f.write_all(bytes)?;
    f.sync_all()
}

fn read_dirs(dir: &Path) -> Vec<PathBuf> {
    fs::read_dir(dir)
        .map(|r| {
            r.flatten()
                .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
                .map(|e| e.path())
                .collect()
        })
        .unwrap_or_default()
}

/// The backups in one file's folder (regular files with a backup name).
fn entries(dir: &Path) -> Vec<BackupInfo> {
    let Ok(read) = fs::read_dir(dir) else {
        return Vec::new();
    };
    read.flatten()
        .filter_map(|e| {
            let name = e.file_name().into_string().ok()?;
            if !valid_name(&name) {
                return None;
            }
            let meta = e.metadata().ok().filter(|m| m.is_file())?;
            let nanos: u128 = name.strip_suffix(SUFFIX)?.parse().ok()?;
            Some(BackupInfo {
                time_ms: (nanos / 1_000_000) as u64,
                size: meta.len(),
                name,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn store() -> (tempfile::TempDir, Store) {
        let t = tempfile::tempdir().unwrap();
        let s = Store::at(t.path().join("b"));
        (t, s)
    }

    #[test]
    fn backs_up_privately_and_lists_newest_first() {
        let (t, s) = store();
        let f = t.path().join("a.txt");
        fs::write(&f, "one").unwrap();
        s.backup("p", Path::new("src/a.txt"), &f).unwrap();
        fs::write(&f, "two!").unwrap();
        s.backup("p", Path::new("src/a.txt"), &f).unwrap();
        let list = s.list("p", Path::new("src/a.txt")).unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].size, 4);
        assert_eq!(
            s.read("p", Path::new("src/a.txt"), &list[1].name).unwrap(),
            b"one"
        );
        let mode = |p: &Path| fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&t.path().join("b")), 0o700);
        let dir = s.file_dir("p", Path::new("src/a.txt"));
        assert_eq!(mode(&dir), 0o700);
        assert_eq!(mode(&dir.join(&list[0].name)), 0o600);
        assert_eq!(
            fs::read_to_string(dir.join(PATH_FILE)).unwrap(),
            "src/a.txt"
        );
        assert!(s.list("p", Path::new("other")).unwrap().is_empty());
    }

    #[test]
    fn keeps_ten_per_file_and_a_total_limit() {
        let (t, s) = store();
        let f = t.path().join("a");
        for i in 0..13 {
            fs::write(&f, format!("v{i}")).unwrap();
            s.backup("p", Path::new("a"), &f).unwrap();
        }
        let list = s.list("p", Path::new("a")).unwrap();
        assert_eq!(list.len(), KEEP_PER_FILE);
        assert_eq!(s.read("p", Path::new("a"), &list[0].name).unwrap(), b"v12");
        assert_eq!(s.read("p", Path::new("a"), &list[9].name).unwrap(), b"v3");
    }

    #[test]
    fn total_pruning_removes_the_oldest_first() {
        let (t, s) = store();
        let f = t.path().join("big");
        let chunk = vec![b'x'; 45 * 1024 * 1024];
        fs::write(&f, &chunk).unwrap();
        for name in ["a", "b", "c", "d", "e"] {
            s.backup("p", Path::new(name), &f).unwrap();
        }
        // 5 × 45 MB > 200 MB: the oldest (a) went, the newest stays.
        assert!(s.list("p", Path::new("a")).unwrap().is_empty());
        assert_eq!(s.list("p", Path::new("e")).unwrap().len(), 1);
    }

    #[test]
    fn skips_files_over_the_limit_and_repeats_of_the_newest() {
        let (t, s) = store();
        let big = t.path().join("big");
        fs::File::create(&big)
            .unwrap()
            .set_len(MAX_ONE + 1)
            .unwrap();
        s.backup("p", Path::new("big"), &big).unwrap();
        assert!(s.list("p", Path::new("big")).unwrap().is_empty());
        let f = t.path().join("a");
        fs::write(&f, "same").unwrap();
        s.backup("p", Path::new("a"), &f).unwrap();
        s.backup("p", Path::new("a"), &f).unwrap();
        assert_eq!(s.list("p", Path::new("a")).unwrap().len(), 1);
    }

    #[test]
    fn a_clock_set_back_still_files_the_new_backup_last() {
        let (t, s) = store();
        let f = t.path().join("a");
        fs::write(&f, "old").unwrap();
        s.backup("p", Path::new("a"), &f).unwrap();
        // A backup "from the future" (the clock was ahead when it was made).
        let dir = s.file_dir("p", Path::new("a"));
        fs::rename(
            dir.join(&s.list("p", Path::new("a")).unwrap()[0].name),
            dir.join(format!("{:020}{SUFFIX}", u64::MAX as u128 * 2)),
        )
        .unwrap();
        fs::write(&f, "new").unwrap();
        s.backup("p", Path::new("a"), &f).unwrap();
        let list = s.list("p", Path::new("a")).unwrap();
        assert_eq!(s.read("p", Path::new("a"), &list[0].name).unwrap(), b"new");
    }

    #[test]
    fn listing_and_reading_refuse_folders_open_to_others() {
        let (t, s) = store();
        let f = t.path().join("a");
        fs::write(&f, "x").unwrap();
        s.backup("p", Path::new("a"), &f).unwrap();
        let name = s.list("p", Path::new("a")).unwrap()[0].name.clone();
        let dir = s.file_dir("p", Path::new("a"));
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o777)).unwrap();
        assert!(s.list("p", Path::new("a")).is_err());
        assert!(s.read("p", Path::new("a"), &name).is_err());
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).unwrap();
        fs::set_permissions(dir.join(&name), fs::Permissions::from_mode(0o644)).unwrap();
        assert!(s.read("p", Path::new("a"), &name).is_err());
    }

    #[test]
    fn refuses_a_base_that_is_a_link_or_open_to_others() {
        let t = tempfile::tempdir().unwrap();
        let elsewhere = t.path().join("elsewhere");
        fs::create_dir(&elsewhere).unwrap();
        std::os::unix::fs::symlink(&elsewhere, t.path().join("b")).unwrap();
        let s = Store::at(t.path().join("b"));
        let f = t.path().join("a");
        fs::write(&f, "x").unwrap();
        assert!(s.backup("p", Path::new("a"), &f).is_err());
        assert!(fs::read_dir(&elsewhere).unwrap().next().is_none());

        let open = Store::at(t.path().join("open"));
        fs::create_dir(t.path().join("open")).unwrap();
        fs::set_permissions(t.path().join("open"), fs::Permissions::from_mode(0o755)).unwrap();
        assert!(open.backup("p", Path::new("a"), &f).is_err());
    }

    #[test]
    fn checks_free_space_before_copying() {
        let (t, _s) = store();
        // The temp folder's file system has some space; a backup larger than all of it is refused.
        let free = free_bytes(t.path()).unwrap();
        assert!(free > 0);
        assert!(enough_space(t.path(), 1).is_ok());
        let err = enough_space(t.path(), free).unwrap_err();
        assert!(err.to_string().contains("not enough free space"), "{err}");
    }

    #[test]
    fn reads_only_backup_names() {
        let (_t, s) = store();
        for bad in ["../x.bak", "path", "1.txt", ".bak", "a1.bak"] {
            assert!(matches!(
                s.read("p", Path::new("a"), bad),
                Err(AppError::Invalid(_))
            ));
        }
    }
}

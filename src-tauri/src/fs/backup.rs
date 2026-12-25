//! A copy of a file before Kodare replaces it; a backup that cannot be made stops the save.
//! - `<base>/<scope>/<file>/<nanoseconds>.bak`; `<scope>` and `<file>` are the first 16 hex digits
//!   of a SHA-256 (the project's canonical root, the path relative to it), and the file `path`
//!   names it.
//! - In the shared `/tmp` another user could take the names first, so every folder is checked, when
//!   writing, listing and reading: a real folder of this user, closed to others.
//! - Short-term copies: the runtime folder is a tmpfs, and Windows removes the old ones at start.

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use kodare_core::files::{self, Links, OTHERS};
use kodare_core::hex::sha256_hex;
use kodare_core::platform::os::free_bytes;
use kodare_core::time::{ms, nanos};
use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::os_bytes;
use crate::private_folder::PrivateFolders;

pub const KEEP_PER_FILE: usize = 10;
pub const MAX_TOTAL: u64 = 200 * 1024 * 1024;
/// The editor reads at most this much; the save of a larger file goes on without a backup.
const MAX_ONE: u64 = 50 * 1024 * 1024;
/// Left free for the session, which shares the small tmpfs.
pub const FREE_RESERVE: u64 = 4 * 1024 * 1024;
/// Used on Windows only, where the runtime folder is not a tmpfs.
pub const MAX_AGE: std::time::Duration = std::time::Duration::from_secs(14 * 24 * 60 * 60);
const PATH_FILE: &str = "path";
const SUFFIX: &str = ".bak";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupInfo {
    /// `<nanoseconds>.bak`, used to read it.
    pub name: String,
    pub time_ms: u64,
    pub size: u64,
}

#[derive(Debug, Clone)]
pub struct Store {
    base: PathBuf,
    /// [`MAX_TOTAL`]; less in a test.
    max_total: u64,
}

fn hash16(bytes: &[u8]) -> String {
    sha256_hex(bytes)[..16].to_owned()
}

/// On Windows both `\` and `/` separate components, so they are joined with `/`: one file, one
/// series of backups.
fn file_key(rel: &Path) -> std::borrow::Cow<'_, [u8]> {
    #[cfg(windows)]
    let key = {
        let mut joined = std::ffi::OsString::new();
        for (i, c) in rel.components().enumerate() {
            if i > 0 {
                joined.push("/");
            }
            joined.push(c.as_os_str());
        }
        std::borrow::Cow::Owned(os_bytes::bytes(&joined).to_vec())
    };
    #[cfg(not(windows))]
    let key = std::borrow::Cow::Borrowed(os_bytes::bytes(rel.as_os_str()));
    key
}

pub fn project_scope(root: &Path) -> String {
    hash16(os_bytes::bytes(root.as_os_str()))
}

pub const GLOBAL_SETTINGS_SCOPE: &str = "global-settings";

fn io(what: &Path, e: std::io::Error) -> AppError {
    AppError::Io(format!("backup {}: {e}", what.display()))
}

/// Without the file's name: the caller's message has it.
fn source_error(e: std::io::Error) -> AppError {
    AppError::Io(format!("the file could not be read ({e})"))
}

const PRIVATE: PrivateFolders = PrivateFolders {
    noun: "backup",
    folder: "backup folder",
    consequence: "; the file was not saved",
};

fn check_private(dir: &Path) -> AppResult<()> {
    PRIVATE.check(dir)
}

fn private_dir(dir: &Path) -> AppResult<()> {
    PRIVATE.create(dir)
}

impl Store {
    /// Falls back to the temporary folder: a save cannot go on without a backup.
    pub fn system() -> Self {
        let base = match crate::platform::runtime_dir() {
            Some(dir) => dir.join("kodare-backups"),
            #[cfg(unix)]
            None => {
                // SAFETY: getuid has no preconditions.
                let uid = unsafe { libc::getuid() };
                PathBuf::from(format!("/tmp/kodare-backups-{uid}"))
            }
            // In the user's profile, not shared.
            #[cfg(windows)]
            None => std::env::temp_dir().join("kodare-backups"),
        };
        Store {
            base,
            max_total: MAX_TOTAL,
        }
    }

    /// False when a folder is missing; an error when one is not this user's private folder.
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
        Store {
            base,
            max_total: MAX_TOTAL,
        }
    }

    fn file_dir(&self, scope: &str, rel: &Path) -> PathBuf {
        self.base.join(scope).join(hash16(&file_key(rel)))
    }

    /// `rel` names `file` within `scope`. On an error the caller must not save.
    pub fn backup(&self, scope: &str, rel: &Path, file: &Path) -> AppResult<()> {
        let source = files::open(file, Links::Follow).map_err(|e| io(file, e))?;
        self.backup_open(scope, rel, source)
    }

    /// An error reading the file does not name it: the caller's message does.
    pub fn backup_open(&self, scope: &str, rel: &Path, source: std::fs::File) -> AppResult<()> {
        let dir = self.file_dir(scope, rel);
        private_dir(&self.base)?;
        private_dir(&self.base.join(scope))?;
        private_dir(&dir)?;
        let size = source.metadata().map_err(source_error)?.len();
        if size > MAX_ONE {
            return Ok(());
        }
        let bytes = match files::read_rest(source, MAX_ONE) {
            Err(e) if e.kind() == ErrorKind::FileTooLarge => return Ok(()),
            read => read.map_err(source_error)?,
        };
        enough_space(&dir, bytes.len() as u64)?;
        // A failed save, or a setting written back: nothing new to keep.
        let mut existing = entries(&dir);
        existing.sort_by(|a, b| b.name.cmp(&a.name));
        if let Some(newest) = existing.first() {
            if newest.size == bytes.len() as u64
                && read_copy(&dir.join(&newest.name)).is_ok_and(|old| old == bytes)
            {
                return Ok(());
            }
        }
        let path_file = dir.join(PATH_FILE);
        if fs::symlink_metadata(&path_file).is_err() {
            write_new(&path_file, os_bytes::bytes(rel.as_os_str())).or_else(|e| {
                if e.kind() == ErrorKind::AlreadyExists {
                    Ok(())
                } else {
                    Err(io(&path_file, e))
                }
            })?;
        }
        let newest = existing.first().map(|b| b.name.clone());
        let mut nanos = nanos(SystemTime::now()).max(0).unsigned_abs();
        // The names order the backups: after a clock set back the new one is still the newest.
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

    /// The backups of a renamed or moved file, or of every file under a folder, follow it. A new
    /// path that has backups already keeps its own; the old ones stay under the old name. Best
    /// effort: it never fails the rename. Returns how many files' backups moved.
    pub fn follow_rename(&self, scope: &str, from: &Path, to: &Path) -> usize {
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
            // A relative path: a few hundred bytes at most.
            let Ok(bytes) = files::read(&dir.join(PATH_FILE), Links::Refuse, 4096) else {
                continue;
            };
            let old = PathBuf::from(os_bytes::os_string(bytes));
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
            let tmp = target.join(format!(".{PATH_FILE}.new"));
            let _ = fs::remove_file(&tmp);
            if write_new(&tmp, os_bytes::bytes(new.as_os_str())).is_ok()
                && fs::rename(&tmp, target.join(PATH_FILE)).is_ok()
            {
                moved += 1;
            } else {
                let _ = fs::remove_file(&tmp);
                // Under the new path's name but still saying the old path: put it back.
                let _ = fs::rename(&target, &dir);
            }
        }
        moved
    }

    /// Moves the copies an older Kodare left directly in `<scope>`
    /// (`<prefix>YYYY-MM-DDTHH-MM-SS.mmmZ-NNN.bak`) into `rel`'s folder. An original goes only
    /// after its copy is in place. Best effort; returns how many were moved.
    pub fn import_legacy(&self, scope: &str, rel: &Path, prefix: &str) -> usize {
        let scope_dir = self.base.join(scope);
        if check_private(&self.base).is_err() || check_private(&scope_dir).is_err() {
            return 0;
        }
        let Ok(read) = fs::read_dir(&scope_dir) else {
            return 0;
        };
        let mut found: Vec<(u128, PathBuf)> = read
            .flatten()
            .take(LEGACY_SCAN)
            .filter_map(|e| {
                let name = e.file_name().into_string().ok()?;
                let stamp = name.strip_prefix(prefix)?.strip_suffix(SUFFIX)?;
                Some((legacy_nanos(stamp)?, e.path()))
            })
            .collect();
        found.sort();
        let dir = self.file_dir(scope, rel);
        let mut moved = 0;
        for (nanos, path) in found.into_iter().rev().take(KEEP_PER_FILE) {
            let Ok(bytes) = read_copy(&path) else {
                continue;
            };
            if private_dir(&self.base).is_err()
                || private_dir(&scope_dir).is_err()
                || private_dir(&dir).is_err()
                || enough_space(&dir, bytes.len() as u64).is_err()
            {
                continue;
            }
            let path_file = dir.join(PATH_FILE);
            if fs::symlink_metadata(&path_file).is_err() {
                let _ = write_new(&path_file, os_bytes::bytes(rel.as_os_str()));
            }
            let mut n = nanos;
            let placed = loop {
                let target = dir.join(format!("{n:020}{SUFFIX}"));
                match write_new(&target, &bytes) {
                    Ok(()) => break true,
                    // Moved by an earlier run whose removal failed.
                    Err(e)
                        if e.kind() == ErrorKind::AlreadyExists
                            && read_copy(&target).is_ok_and(|old| old == bytes) =>
                    {
                        break true;
                    }
                    Err(e) if e.kind() == ErrorKind::AlreadyExists => n += 1,
                    Err(_) => {
                        let _ = fs::remove_file(&target);
                        break false;
                    }
                }
            };
            if placed && fs::remove_file(&path).is_ok() {
                moved += 1;
            }
        }
        moved
    }

    pub fn list(&self, scope: &str, rel: &Path) -> AppResult<Vec<BackupInfo>> {
        if !self.checked_chain(scope, rel)? {
            return Ok(Vec::new());
        }
        let dir = self.file_dir(scope, rel);
        let mut list = entries(&dir);
        list.sort_by(|a, b| b.name.cmp(&a.name));
        Ok(list)
    }

    pub fn read(&self, scope: &str, rel: &Path, name: &str) -> AppResult<Vec<u8>> {
        if !valid_name(name) {
            return Err(AppError::Invalid(format!("{name} is not a backup")));
        }
        if !self.checked_chain(scope, rel)? {
            return Err(AppError::NotFound(format!("the backup {name}")));
        }
        let path = self.file_dir(scope, rel).join(name);
        files::read_own(&path, OTHERS, MAX_ONE).map_err(|e| match e.kind() {
            ErrorKind::NotFound => AppError::NotFound(format!("the backup {name}")),
            ErrorKind::FileTooLarge => AppError::TooLarge(format!("the backup {name}")),
            ErrorKind::InvalidData => {
                AppError::Io(format!("{} is not a backup of this user", path.display()))
            }
            _ => io(&path, e),
        })
    }

    fn prune_file(&self, dir: &Path) {
        let mut list = entries(dir);
        list.sort_by(|a, b| b.name.cmp(&a.name));
        for old in list.iter().skip(KEEP_PER_FILE) {
            let _ = fs::remove_file(dir.join(&old.name));
        }
    }

    /// Also a file's folder once it holds no backup. Returns how many were removed.
    pub fn prune_older_than(&self, max_age: std::time::Duration, now: SystemTime) -> usize {
        let Some(cutoff) = now.checked_sub(max_age) else {
            return 0;
        };
        let cutoff_ms = ms(cutoff).unsigned_abs();
        if check_private(&self.base).is_err() {
            return 0;
        }
        let mut removed = 0;
        for scope in read_dirs(&self.base) {
            if check_private(&scope).is_err() {
                continue;
            }
            for dir in read_dirs(&scope) {
                if check_private(&dir).is_err() {
                    continue;
                }
                let list = entries(&dir);
                for old in list.iter().filter(|b| b.time_ms < cutoff_ms) {
                    if fs::remove_file(dir.join(&old.name)).is_ok() {
                        removed += 1;
                    }
                }
                if entries(&dir).is_empty() {
                    let _ = fs::remove_file(dir.join(PATH_FILE));
                    let _ = fs::remove_dir(&dir);
                }
            }
            let _ = fs::remove_dir(&scope);
        }
        removed
    }

    /// Oldest first, over all files; never `keep`, which was just made.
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
        if total <= self.max_total {
            return;
        }
        all.sort_by(|a, b| a.0.cmp(&b.0));
        for (_, path, size) in all {
            if total <= self.max_total {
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

/// An error when the backup would leave less than [`FREE_RESERVE`] free.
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

/// Names looked at by [`Store::import_legacy`].
const LEGACY_SCAN: usize = 1000;

/// `stamp`: `YYYY-MM-DDTHH-MM-SS.mmmZ-NNN`; the counter breaks ties.
fn legacy_nanos(stamp: &str) -> Option<u128> {
    let (time, n) = stamp.rsplit_once('-')?;
    let n: u128 = n.parse().ok().filter(|n| *n < 1000)?;
    let (date, clock) = time.strip_suffix('Z')?.split_once('T')?;
    let mut d = date.split('-').map(|v| v.parse::<i64>().ok());
    let (y, m, day) = (d.next()??, d.next()??, d.next()??);
    let (clock, ms) = clock.split_once('.')?;
    let mut c = clock.split('-').map(|v| v.parse::<i64>().ok());
    let (h, mi, sec) = (c.next()??, c.next()??, c.next()??);
    if d.next().is_some()
        || c.next().is_some()
        || !(1..=12).contains(&m)
        || !(1..=31).contains(&day)
    {
        return None;
    }
    let ms: i64 = ms.parse().ok()?;
    let days = kodare_core::time::days_from_civil(y, m, day);
    let total = u128::try_from(((days * 24 + h) * 60 + mi) * 60_000 + sec * 1000 + ms).ok()?;
    Some(total * 1_000_000 + n)
}

fn valid_name(name: &str) -> bool {
    name.strip_suffix(SUFFIX)
        .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

fn read_copy(path: &Path) -> std::io::Result<Vec<u8>> {
    files::read(path, Links::Refuse, MAX_ONE)
}

fn write_new(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    files::write_new(path, bytes, Some(0o600))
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
        let mode = |p: &Path| kodare_core::platform::os::mode_of(&fs::metadata(p).unwrap()) & 0o777;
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
    fn keeps_the_ten_newest_of_a_file() {
        let (t, s) = store();
        let f = t.path().join("a");
        for i in 0..13 {
            fs::write(&f, format!("v{i}")).unwrap();
            s.backup("p", Path::new("a"), &f).unwrap();
        }
        let list = s.list("p", Path::new("a")).unwrap();
        assert_eq!(list.len(), 10);
        assert_eq!(s.read("p", Path::new("a"), &list[0].name).unwrap(), b"v12");
        assert_eq!(s.read("p", Path::new("a"), &list[9].name).unwrap(), b"v3");
    }

    #[test]
    fn a_backup_over_the_total_limit_removes_the_oldest_never_itself() {
        let (t, mut s) = store();
        s.max_total = 10;
        let f = t.path().join("big");
        fs::write(&f, "1234").unwrap();
        let has = |s: &Store, name: &str| !s.list("p", Path::new(name)).unwrap().is_empty();
        for name in ["a", "b", "c"] {
            s.backup("p", Path::new(name), &f).unwrap();
        }
        assert_eq!(["a", "b", "c"].map(|n| has(&s, n)), [false, true, true]);
        // The clock was set back since: the new one looks the oldest.
        for name in ["b", "c"] {
            let old = s.list("p", Path::new(name)).unwrap().remove(0).name;
            let dir = s.file_dir("p", Path::new(name));
            fs::rename(dir.join(&old), dir.join(format!("9{old}"))).unwrap();
        }
        s.backup("p", Path::new("d"), &f).unwrap();
        assert!(has(&s, "d"));
        assert_eq!(["b", "c"].map(|n| has(&s, n)), [false, true]);
    }

    #[test]
    fn removes_backups_older_than_the_age_and_emptied_folders() {
        let (t, s) = store();
        let f = t.path().join("a");
        fs::write(&f, "old").unwrap();
        s.backup("p", Path::new("old"), &f).unwrap();
        s.backup("p", Path::new("both"), &f).unwrap();
        let day = std::time::Duration::from_secs(24 * 60 * 60);
        let later = SystemTime::now() + 15 * day;
        fs::write(&f, "new").unwrap();
        s.backup("p", Path::new("both"), &f).unwrap();
        let fresh = s.list("p", Path::new("both")).unwrap()[0].clone();
        // One day old at `later`.
        let dir = s.file_dir("p", Path::new("both"));
        let nanos = nanos(later - day);
        fs::rename(dir.join(&fresh.name), dir.join(format!("{nanos}.bak"))).unwrap();
        assert_eq!(s.prune_older_than(MAX_AGE, later), 2);
        assert!(!s.file_dir("p", Path::new("old")).exists());
        let left = s.list("p", Path::new("both")).unwrap();
        assert_eq!(left.len(), 1);
        assert_eq!(
            s.read("p", Path::new("both"), &left[0].name).unwrap(),
            b"new"
        );
    }

    #[test]
    #[cfg(unix)] // Windows keeps the folder's default ACL
    fn listing_and_reading_refuse_folders_open_to_others() {
        let (t, s) = store();
        let f = t.path().join("a");
        fs::write(&f, "x").unwrap();
        s.backup("p", Path::new("a"), &f).unwrap();
        let name = s.list("p", Path::new("a")).unwrap()[0].name.clone();
        let dir = s.file_dir("p", Path::new("a"));
        kodare_core::platform::os::set_mode(&dir, 0o777).unwrap();
        assert!(s.list("p", Path::new("a")).is_err());
        assert!(s.read("p", Path::new("a"), &name).is_err());
        kodare_core::platform::os::set_mode(&dir, 0o700).unwrap();
        kodare_core::platform::os::set_mode(dir.join(&name), 0o644).unwrap();
        assert!(s.read("p", Path::new("a"), &name).is_err());
    }

    #[test]
    fn refuses_a_base_that_is_a_link_or_open_to_others() {
        let t = tempfile::tempdir().unwrap();
        let elsewhere = t.path().join("elsewhere");
        fs::create_dir(&elsewhere).unwrap();
        kodare_core::platform::os::symlink(&elsewhere, t.path().join("b")).unwrap();
        let s = Store::at(t.path().join("b"));
        let f = t.path().join("a");
        fs::write(&f, "x").unwrap();
        assert!(s.backup("p", Path::new("a"), &f).is_err());
        assert!(fs::read_dir(&elsewhere).unwrap().next().is_none());

        #[cfg(unix)]
        {
            let open = Store::at(t.path().join("open"));
            fs::create_dir(t.path().join("open")).unwrap();
            kodare_core::platform::os::set_mode(t.path().join("open"), 0o755).unwrap();
            assert!(open.backup("p", Path::new("a"), &f).is_err());
        }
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

//! JSON persistence (REQ-PER-01, REQ-PER-08).
//!
//! Two kinds of files are handled differently:
//! - **App-written state** (`project.json`, `app.json`): [`load_app_state`] / [`save_versioned`]. Unusable files are
//!   moved aside as `<name>.corrupt-<unix-ms>-<rand>` and defaults are used. If a file can neither be read nor moved
//!   aside, the result is marked not writable so callers never overwrite it.
//! - **User-written files** (`settings.json`): [`load_user_json`]. Never renamed or rewritten by loading; problems
//!   produce a notice and defaults.
//!
//! Reads are bounded and refuse anything but regular files ([`read_json_file`]), so a hostile repository cannot
//! hang or exhaust Kodare with a FIFO, a device or a huge file. Files under a project ([`Source::Project`]) are
//! additionally never read through a symlink.
//!
//! [`atomic_write`] replaces the target by rename. A symlink at the target path is replaced by a regular file
//! (deliberate: a hostile repository cannot redirect Kodare's writes through `.kodare/` symlinks). The previous
//! file's permission bits are preserved.

use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{de::DeserializeOwned, Serialize};

use crate::error::{AppError, AppResult};

/// Writes `bytes` to `path` atomically: temp file in the same directory (exclusive create, fsync), rename over
/// `path`, then a best-effort directory fsync. Readers see either the old or the new file, never a mix.
pub fn atomic_write(path: &Path, bytes: &[u8]) -> AppResult<()> {
    let dir = path
        .parent()
        .ok_or_else(|| AppError::Invalid(format!("no parent directory: {}", path.display())))?;
    let name = path
        .file_name()
        .ok_or_else(|| AppError::Invalid(format!("no file name: {}", path.display())))?;
    let tmp = dir.join(format!(
        ".{}.tmp-{}",
        name.to_string_lossy(),
        uuid::Uuid::new_v4().simple()
    ));
    // Keep the permission bits of an existing regular file (not of a symlink's target).
    let mode = fs::symlink_metadata(path)
        .ok()
        .filter(|m| m.is_file())
        .map(|m| m.permissions().mode());

    let result = (|| -> std::io::Result<()> {
        let mut f = OpenOptions::new().write(true).create_new(true).open(&tmp)?;
        if let Some(mode) = mode {
            f.set_permissions(fs::Permissions::from_mode(mode))?;
        }
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        fs::rename(&tmp, path)
    })();
    if let Err(e) = result {
        let _ = fs::remove_file(&tmp);
        return Err(AppError::io_at(path, e));
    }
    // The new content is in place; a failed directory fsync (e.g. on some FUSE filesystems) only weakens
    // durability across power loss, so it is not reported as a failed write.
    if let Ok(d) = File::open(dir) {
        let _ = d.sync_all();
    }
    Ok(())
}

/// Where a file lives, which decides how far it is trusted.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    /// Kodare's own config directory. Symlinks are followed (users keep config files in dotfile repositories).
    Config,
    /// Inside a project directory: untrusted. A symlink at the path is refused, not followed.
    Project,
}

/// Upper bound for any JSON file Kodare reads.
pub const MAX_JSON_BYTES: u64 = 4 * 1024 * 1024;

/// Reads a JSON file: regular files only (checked on the open handle, so it cannot be swapped in between),
/// at most [`MAX_JSON_BYTES`]. Opening never blocks (FIFOs are opened non-blocking and then refused).
pub fn read_json_file(path: &Path, source: Source) -> std::io::Result<Vec<u8>> {
    read_bounded(path, source, MAX_JSON_BYTES)
}

/// [`read_json_file`] with a lower bound of `max` bytes (e.g. the AI workspace's owner record, T-M5-03).
pub fn read_bounded(path: &Path, source: Source, max: u64) -> std::io::Result<Vec<u8>> {
    use std::io::{Error, ErrorKind};
    let mut flags = libc::O_NONBLOCK;
    if source == Source::Project {
        flags |= libc::O_NOFOLLOW;
    }
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(flags)
        .open(path)
        .map_err(|e| {
            if e.raw_os_error() == Some(libc::ELOOP) {
                Error::new(ErrorKind::InvalidData, "it is a symbolic link")
            } else {
                e
            }
        })?;
    let meta = file.metadata()?;
    if !meta.is_file() {
        return Err(Error::new(
            ErrorKind::InvalidData,
            "it is not a regular file",
        ));
    }
    let mut bytes = Vec::new();
    file.take(max + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > max {
        let limit = if max >= 1024 * 1024 {
            format!("{} MiB", max / (1024 * 1024))
        } else {
            format!("{} KiB", max / 1024)
        };
        return Err(Error::new(
            ErrorKind::InvalidData,
            format!("it is larger than {limit}"),
        ));
    }
    Ok(bytes)
}

/// Versioned app-written state files.
pub trait Versioned {
    const VERSION: u32;
    fn version(&self) -> u32;
}

/// Result of loading a JSON file.
#[derive(Debug)]
pub struct Loaded<T> {
    pub value: T,
    /// Human-readable notice when defaults had to be used.
    pub notice: Option<String>,
    /// False when an existing file could neither be used nor preserved: callers must not write over it.
    pub writable: bool,
    /// For app state rejected after parsing (wrong version or format): the parsed JSON, so callers can recover
    /// values that must survive (e.g. the project UUID).
    pub salvage: Option<serde_json::Value>,
}

/// Saves app-written state as pretty JSON. Refuses values whose version is not the current one, so a save can
/// never produce a file the next load would reject.
pub fn save_versioned<T: Serialize + Versioned>(path: &Path, value: &T) -> AppResult<()> {
    if value.version() != T::VERSION {
        return Err(AppError::Invalid(format!(
            "refusing to save version {} (current is {})",
            value.version(),
            T::VERSION
        )));
    }
    let mut bytes =
        serde_json::to_vec_pretty(value).map_err(|e| AppError::Invalid(e.to_string()))?;
    bytes.push(b'\n');
    atomic_write(path, &bytes)
}

/// Loads an **app-written** state file. Missing → defaults. Unreadable, unparseable or wrong version → the file
/// is moved aside and defaults are used; if it cannot be moved aside, `writable` is false.
pub fn load_app_state<T>(path: &Path, source: Source) -> Loaded<T>
where
    T: DeserializeOwned + Default + Versioned,
{
    let mut salvage = None;
    let problem = match read_json_file(path, source) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Loaded::fresh(T::default()),
        Err(e) => format!("could not be read ({e})"),
        Ok(bytes) => match parse_versioned::<T>(&bytes) {
            Ok(value) => return Loaded::fresh(value),
            Err((problem, json)) => {
                salvage = json;
                problem
            }
        },
    };
    match preserve_corrupt(path) {
        Ok(saved) => Loaded {
            value: T::default(),
            notice: Some(format!(
                "{} {problem}. Using defaults; the old file was kept as {}.",
                path.display(),
                saved.display()
            )),
            writable: true,
            salvage,
        },
        Err(e) => Loaded {
            value: T::default(),
            notice: Some(format!(
                "{} {problem}. Using defaults; it could not be moved aside ({e}), so it will not be overwritten.",
                path.display()
            )),
            writable: false,
            salvage,
        },
    }
}

impl<T> Loaded<T> {
    fn fresh(value: T) -> Self {
        Self {
            value,
            notice: None,
            writable: true,
            salvage: None,
        }
    }
}

/// Checks the version before deserializing, so a schema change is reported as a version problem.
/// On failure returns the problem and, if the bytes were valid JSON, the parsed value.
fn parse_versioned<T: DeserializeOwned + Versioned>(
    bytes: &[u8],
) -> Result<T, (String, Option<serde_json::Value>)> {
    let value: serde_json::Value =
        serde_json::from_slice(bytes).map_err(|e| (format!("is not valid JSON ({e})"), None))?;
    let problem = match value.get("version").and_then(|v| v.as_u64()) {
        None => "has no version".to_string(),
        Some(v) if v != u64::from(T::VERSION) => {
            format!("has unsupported version {v} (expected {})", T::VERSION)
        }
        Some(_) => match serde_json::from_value(value.clone()) {
            Ok(t) => return Ok(t),
            Err(e) => format!("does not match the expected format ({e})"),
        },
    };
    Err((problem, Some(value)))
}

/// Loads a **user-written** JSON file. Never renames or modifies it. Missing → defaults without notice;
/// unreadable or invalid → defaults with a notice naming the file.
pub fn load_user_json<T: DeserializeOwned + Default>(path: &Path, source: Source) -> Loaded<T> {
    let problem = match read_json_file(path, source) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Loaded::fresh(T::default()),
        Err(e) => format!("could not be read ({e})"),
        Ok(bytes) => match serde_json::from_slice(&bytes) {
            Ok(value) => return Loaded::fresh(value),
            Err(e) => format!("is invalid ({e})"),
        },
    };
    Loaded {
        value: T::default(),
        notice: Some(format!(
            "{} {problem}. Using default settings.",
            path.display()
        )),
        // Not ours to overwrite blindly; writers (M5) re-read and baseline-check first.
        writable: false,
        salvage: None,
    }
}

fn preserve_corrupt(path: &Path) -> std::io::Result<PathBuf> {
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let mut target = path.as_os_str().to_owned();
    target.push(format!(
        ".corrupt-{ms}-{}",
        &uuid::Uuid::new_v4().simple().to_string()[..8]
    ));
    let target = PathBuf::from(target);
    fs::rename(path, &target)?;
    Ok(target)
}

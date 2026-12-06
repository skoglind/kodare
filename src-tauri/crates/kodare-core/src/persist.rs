//! JSON persistence (REQ-PER-01, REQ-PER-08).
//!
//! Two kinds of files are handled differently:
//! - **App-written state** (`project.json`, `app.json`): [`load_app_state`] / [`save_versioned`]. Unusable files are
//!   moved aside as `<name>.corrupt-<unix-ms>-<rand>` and defaults are used. If a file can neither be read nor moved
//!   aside, the result is marked not writable so callers never overwrite it.
//! - **Versions** (T-INV-21, STAB-06, SET-10, D-199; the policy is in `.kodare/workspace/project/architecture.md`,
//!   "State files and migrations"): an older version is migrated forward by [`Versioned::migrate`] (none: unusable, moved aside); a
//!   newer one is never moved, renamed or overwritten — it is read as far as [`Versioned::READ_NEWER`] allows, the
//!   result is not writable, the notice says so, and [`save_versioned`] refuses to replace it.
//! - **User-written files** (`settings.json`): [`load_user_json`]. Never renamed or rewritten by loading; problems
//!   produce a notice and defaults.
//!
//! Reads are bounded and refuse anything but regular files ([`read_json_file`]), so a hostile repository cannot
//! hang or exhaust Kodare with a FIFO, a device or a huge file. Files under a project ([`Source::Project`]) are
//! additionally never read through a symlink.
//!
//! [`atomic_write`] replaces the target by rename. A symlink at the target path is replaced by a regular file
//! (deliberate: a hostile repository cannot redirect Kodare's writes through `.kodare/` symlinks). The previous
//! file's permission bits are preserved; a new file in Kodare's config folder is created 0600
//! ([`atomic_write_private`], [`save_versioned_private`]; SEC-09).

use crate::platform::os;
use crate::platform::sys;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{de::DeserializeOwned, Serialize};

use crate::error::{AppError, AppResult};

/// Writes `bytes` to `path` atomically: temp file in the same directory (exclusive create, fsync), rename over
/// `path`, then a best-effort directory fsync. Readers see either the old or the new file, never a mix. A new file
/// gets the umask's mode.
pub fn atomic_write(path: &Path, bytes: &[u8]) -> AppResult<()> {
    write_atomically(path, bytes, false)
}

/// [`atomic_write`] for Kodare's config folder (SEC-09): a new file is created 0600; an existing file keeps its mode.
pub fn atomic_write_private(path: &Path, bytes: &[u8]) -> AppResult<()> {
    write_atomically(path, bytes, true)
}

/// Temporary files of [`atomic_write`] left by a crash (BL-12, F-T-M1-01-07): `.<name>.tmp-<32 hex>` directly in
/// `dir`, regular files (not links) older than `older_than`, are removed; returns how many. Only Kodare's own folders
/// are swept (its config and state folders) — never a project's.
pub fn remove_stale_temps(dir: &Path, older_than: std::time::Duration) -> usize {
    let Ok(entries) = fs::read_dir(dir) else {
        return 0;
    };
    let now = SystemTime::now();
    let mut removed = 0;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        let Some(rest) = name.strip_prefix('.') else {
            continue;
        };
        let Some((_, suffix)) = rest.rsplit_once(".tmp-") else {
            continue;
        };
        if suffix.len() != 32 || !suffix.bytes().all(|b| b.is_ascii_hexdigit()) {
            continue;
        }
        let Ok(meta) = entry.path().symlink_metadata() else {
            continue;
        };
        let old = meta
            .modified()
            .ok()
            .and_then(|m| now.duration_since(m).ok())
            .is_some_and(|age| age >= older_than);
        if meta.is_file() && old && fs::remove_file(entry.path()).is_ok() {
            removed += 1;
        }
    }
    removed
}

fn write_atomically(path: &Path, bytes: &[u8], private: bool) -> AppResult<()> {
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
        .map(|m| os::mode_of(&m))
        .or(private.then_some(0o600));

    let result = (|| -> std::io::Result<()> {
        // A private file is never readable by others, not even for a moment before `set_permissions`.
        let new_mode = if private { 0o600 } else { 0o666 };
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, new_mode);
        #[cfg(windows)]
        let _ = new_mode;
        let mut f = options.open(&tmp)?;
        if let Some(mode) = mode {
            os::set_file_mode(&f, mode)?;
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
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        let mut flags = sys::O_NONBLOCK;
        if source == Source::Project {
            flags |= sys::O_NOFOLLOW;
        }
        std::os::unix::fs::OpenOptionsExt::custom_flags(&mut options, flags);
    }
    // Windows: a link in a project is opened itself, which the regular-file check below refuses.
    #[cfg(windows)]
    if source == Source::Project {
        os::nofollow(&mut options, 0);
    }
    let file = options.open(path).map_err(|e| {
        if e.raw_os_error() == Some(sys::ELOOP) {
            Error::new(ErrorKind::InvalidData, "it is a symbolic link")
        } else {
            e
        }
    })?;
    let meta = file.metadata()?;
    // Windows: the link itself, opened above (Unix refuses it at the open, ELOOP).
    if meta.file_type().is_symlink() {
        return Err(Error::new(ErrorKind::InvalidData, "it is a symbolic link"));
    }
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
    /// Whether a file of a **newer** version is used as far as it deserializes (T-INV-21, D-199). False (the default):
    /// it counts as the defaults — right for files whose entries grant or decide something (trust, confirmations,
    /// auto answers), where a newer format may mean something else by the same fields. Either way the file is kept
    /// as it is and nothing is written to it.
    const READ_NEWER: bool = false;
    fn version(&self) -> u32;
    /// The file of the older version `from` (parsed JSON) in the current format, or None when it cannot be migrated
    /// (then it is unusable: moved aside, defaults used). The loader sets the current `version` on the result.
    /// Default: no migration (every format is still at its first version, except `aiws-trust.json`, whose version 1
    /// cannot be migrated).
    fn migrate(from: u32, value: serde_json::Value) -> Option<serde_json::Value> {
        let _ = (from, value);
        None
    }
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
/// never produce a file the next load would reject, and never replaces a file of a newer version (D-199).
pub fn save_versioned<T: Serialize + Versioned>(path: &Path, value: &T) -> AppResult<()> {
    let bytes = versioned_bytes(value)?;
    refuse_newer::<T>(path)?;
    atomic_write(path, &bytes)
}

/// [`save_versioned`] into Kodare's config folder: a new file is created 0600 (SEC-09).
pub fn save_versioned_private<T: Serialize + Versioned>(path: &Path, value: &T) -> AppResult<()> {
    let bytes = versioned_bytes(value)?;
    refuse_newer::<T>(path)?;
    atomic_write_private(path, &bytes)
}

/// The `version` the file at `path` declares, when it is a readable JSON object with a numeric one.
pub fn declared_version(path: &Path) -> Option<u64> {
    let bytes = read_json_file(path, Source::Config).ok()?;
    serde_json::from_slice::<serde_json::Value>(&bytes)
        .ok()?
        .get("version")?
        .as_u64()
}

/// Err when the file at `path` is of a newer version than `T`'s (T-INV-21, D-199): an older Kodare never replaces
/// what a newer one wrote, whatever its caller loaded before.
fn refuse_newer<T: Versioned>(path: &Path) -> AppResult<()> {
    match declared_version(path) {
        Some(v) if v > u64::from(T::VERSION) => Err(AppError::NotWritable(format!(
            "{} was written by a newer Kodare (format version {v}; this one knows {}); it is kept and not overwritten",
            path.display(),
            T::VERSION
        ))),
        _ => Ok(()),
    }
}

fn versioned_bytes<T: Serialize + Versioned>(value: &T) -> AppResult<Vec<u8>> {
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
    Ok(bytes)
}

/// Loads an **app-written** state file. Missing → defaults. An older version is migrated ([`Versioned::migrate`]).
/// Unreadable, unparseable, an older version without a migration, or not the expected format → the file is moved
/// aside and defaults are used; if it cannot be moved aside, `writable` is false. A **newer** version (D-199) → the
/// file stays where it is, untouched; its value is used when `T::READ_NEWER` and it deserializes (else the
/// defaults), `writable` is false and the notice says so.
pub fn load_app_state<T>(path: &Path, source: Source) -> Loaded<T>
where
    T: DeserializeOwned + Default + Versioned,
{
    let mut salvage = None;
    let problem = match read_json_file(path, source) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Loaded::fresh(T::default()),
        Err(e) => format!("could not be read ({e})"),
        Ok(bytes) => match parse_versioned::<T>(&bytes) {
            Parsed::Usable(value) => return Loaded::fresh(value),
            Parsed::Newer {
                version,
                value,
                json,
            } => {
                let used = if value.is_some() {
                    "what this Kodare understands of it is used"
                } else {
                    "defaults are used"
                };
                return Loaded {
                    value: value.unwrap_or_default(),
                    notice: Some(format!(
                        "{} was written by a newer Kodare (format version {version}; this one knows {}). It is kept \
                         as it is and not written to; {used}.",
                        path.display(),
                        T::VERSION
                    )),
                    writable: false,
                    salvage: Some(json),
                };
            }
            Parsed::Unusable(problem, json) => {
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

/// What [`parse_versioned`] made of a file.
enum Parsed<T> {
    /// The current version, or an older one migrated forward.
    Usable(T),
    /// A newer version (D-199): its value when `T::READ_NEWER` and it deserializes.
    Newer {
        version: u64,
        value: Option<T>,
        json: serde_json::Value,
    },
    /// The problem and, if the bytes were valid JSON, the parsed value.
    Unusable(String, Option<serde_json::Value>),
}

/// Checks the version before deserializing, so a schema change is reported as a version problem; an older version
/// is migrated forward first (T-INV-21).
fn parse_versioned<T: DeserializeOwned + Versioned>(bytes: &[u8]) -> Parsed<T> {
    let value: serde_json::Value = match serde_json::from_slice(bytes) {
        Ok(v) => v,
        Err(e) => return Parsed::Unusable(format!("is not valid JSON ({e})"), None),
    };
    let current = u64::from(T::VERSION);
    let problem = match value.get("version").and_then(|v| v.as_u64()) {
        None => "has no version".to_string(),
        Some(v) if v > current => {
            let read = if T::READ_NEWER {
                serde_json::from_value(value.clone()).ok()
            } else {
                None
            };
            return Parsed::Newer {
                version: v,
                value: read,
                json: value,
            };
        }
        Some(v) if v < current => {
            let migrated = u32::try_from(v)
                .ok()
                .and_then(|from| T::migrate(from, value.clone()));
            match migrated {
                None => format!(
                    "has unsupported version {v} (expected {current}; there is no migration from it)"
                ),
                Some(mut m) => {
                    if let Some(o) = m.as_object_mut() {
                        o.insert("version".into(), current.into());
                    }
                    match serde_json::from_value(m) {
                        Ok(t) => return Parsed::Usable(t),
                        Err(e) => format!(
                            "of version {v} does not match the expected format after its migration ({e})"
                        ),
                    }
                }
            }
        }
        Some(_) => match serde_json::from_value(value.clone()) {
            Ok(t) => return Parsed::Usable(t),
            Err(e) => format!("does not match the expected format ({e})"),
        },
    };
    Parsed::Unusable(problem, Some(value))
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

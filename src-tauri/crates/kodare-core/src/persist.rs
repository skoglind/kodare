//! JSON persistence. App-written state that cannot be used is moved aside as `<name>.corrupt-…`; a
//! file of a newer version is never moved or overwritten; user-written files are never touched by
//! loading. Reads are bounded and take regular files only, a project's never through a link: a
//! repository is untrusted.

use crate::files::{self, Links};
use crate::platform::os;
use std::fs::{self, File};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use serde::{de::DeserializeOwned, Serialize};

use crate::error::{AppError, AppResult};
use crate::hex::sha256_hex;

/// Readers see either the old or the new file. A link at `path` is replaced by a regular file, so a
/// repository cannot redirect Kodare's writes. A new file gets the umask's mode; an existing one
/// keeps its own.
pub fn atomic_write(path: &Path, bytes: &[u8]) -> AppResult<()> {
    write_atomically(path, bytes, Mode::Umask, || Ok(()))
}

/// A new file is created 0600; an existing file keeps its mode.
pub fn atomic_write_private(path: &Path, bytes: &[u8]) -> AppResult<()> {
    write_atomically(path, bytes, Mode::Private, || Ok(()))
}

/// `unchanged` is asked just before the rename, and its error refuses the write: for a file other
/// programs write too.
pub fn atomic_write_private_if(
    path: &Path,
    bytes: &[u8],
    unchanged: impl FnOnce() -> AppResult<()>,
) -> AppResult<()> {
    write_atomically(path, bytes, Mode::Private, unchanged)
}

/// As [`atomic_write_private_if`], with the mode of [`atomic_write`].
pub fn atomic_write_if(
    path: &Path,
    bytes: &[u8],
    unchanged: impl FnOnce() -> AppResult<()>,
) -> AppResult<()> {
    write_atomically(path, bytes, Mode::Umask, unchanged)
}

#[cfg(any(test, feature = "test-support"))]
type Hook = Box<dyn Fn(&Path)>;

#[cfg(any(test, feature = "test-support"))]
thread_local! {
    static BEFORE_RECHECK: std::cell::RefCell<Option<Hook>> = const { std::cell::RefCell::new(None) };
}

/// Tests only: runs `hook` on this thread after the temporary file is written and before the file
/// is read again, in the place of Claude Code writing it then.
#[cfg(any(test, feature = "test-support"))]
pub fn set_before_recheck(hook: Option<Hook>) {
    BEFORE_RECHECK.with(|h| *h.borrow_mut() = hook);
}

/// Refuses when the file at `path` is no longer the one with the SHA-256 `version`. For the moment before a rename.
pub fn unchanged_since(path: &Path, version: Option<&str>) -> AppResult<()> {
    #[cfg(any(test, feature = "test-support"))]
    BEFORE_RECHECK.with(|h| {
        if let Some(h) = h.borrow().as_ref() {
            h(path);
        }
    });
    let now = match read_json_file(path, Source::Config) {
        Ok(bytes) => Some(bytes),
        Err(e) if e.kind() == ErrorKind::NotFound => None,
        Err(e) => return Err(AppError::io_at(path, e)),
    };
    if now.as_deref().map(sha256_hex).as_deref() == version {
        return Ok(());
    }
    Err(AppError::Changed(format!(
        "{} was changed by another program while Kodare was writing it; nothing was written. Try again",
        path.display()
    )))
}

/// 0600 afterwards, also when it replaces a file with another mode.
pub fn atomic_write_owner_only(path: &Path, bytes: &[u8]) -> AppResult<()> {
    write_atomically(path, bytes, Mode::OwnerOnly, || Ok(()))
}

#[derive(Clone, Copy, PartialEq)]
enum Mode {
    Umask,
    Private,
    OwnerOnly,
}

/// Temporary files of [`atomic_write`] left by a crash. Only for Kodare's own folders, never a
/// project's.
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

fn write_atomically(
    path: &Path,
    bytes: &[u8],
    kind: Mode,
    unchanged: impl FnOnce() -> AppResult<()>,
) -> AppResult<()> {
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
    // Not of a symlink's target.
    let mode = fs::symlink_metadata(path)
        .ok()
        .filter(|m| m.is_file() && kind != Mode::OwnerOnly)
        .map(|m| os::mode_of(&m))
        .or((kind != Mode::Umask).then_some(0o600));

    let at = |e| AppError::io_at(path, e);
    let result = files::write_new(&tmp, bytes, mode)
        .map_err(at)
        .and_then(|()| unchanged())
        .and_then(|()| fs::rename(&tmp, path).map_err(at));
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
        return result;
    }
    // A failed directory fsync (some FUSE filesystems) only weakens durability across power loss:
    // the content is in place.
    if let Ok(d) = File::open(dir) {
        let _ = d.sync_all();
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    /// Symlinks are followed: users keep config files in dotfile repositories.
    Config,
    /// Untrusted: a symlink at the path is refused.
    Project,
}

pub const MAX_JSON_BYTES: u64 = 4 * 1024 * 1024;

pub fn read_json_file(path: &Path, source: Source) -> std::io::Result<Vec<u8>> {
    let links = match source {
        Source::Config => Links::Follow,
        Source::Project => Links::Refuse,
    };
    files::read(path, links, MAX_JSON_BYTES)
}

pub trait Versioned {
    const VERSION: u32;
    /// Whether a file of a newer version is used as far as it deserializes. False is right for
    /// files that grant or decide something, where a newer format may mean something else by the
    /// same fields. Nothing is written to it either way.
    const READ_NEWER: bool = false;
    fn version(&self) -> u32;
    /// The older version `from` in the current format; None when it cannot be migrated (then moved
    /// aside). The loader sets the current `version` on the result.
    fn migrate(from: u32, value: serde_json::Value) -> Option<serde_json::Value> {
        let _ = (from, value);
        None
    }
}

#[derive(Debug)]
pub struct Loaded<T> {
    pub value: T,
    pub notice: Option<String>,
    /// False when an existing file could neither be used nor preserved: callers must not write over
    /// it.
    pub writable: bool,
    /// The parsed JSON of a rejected file, so callers can recover values that must survive (the
    /// project UUID).
    pub salvage: Option<serde_json::Value>,
}

/// Refuses a value whose version is not the current one, and never replaces a file of a newer
/// version.
pub fn save_versioned<T: Serialize + Versioned>(path: &Path, value: &T) -> AppResult<()> {
    let bytes = versioned_bytes(value)?;
    refuse_newer::<T>(path)?;
    atomic_write(path, &bytes)
}

pub fn save_versioned_private<T: Serialize + Versioned>(path: &Path, value: &T) -> AppResult<()> {
    let bytes = versioned_bytes(value)?;
    refuse_newer::<T>(path)?;
    atomic_write_private(path, &bytes)
}

/// For a value that is changed and written back: [`AppError::NotWritable`] when the file is there but could not be read, or
/// is of a newer version.
pub fn load_to_change<T>(file: &Path) -> AppResult<T>
where
    T: DeserializeOwned + Default + Versioned,
{
    let loaded = load_app_state::<T>(file, Source::Config);
    if loaded.writable {
        return Ok(loaded.value);
    }
    Err(AppError::NotWritable(loaded.notice.unwrap_or_else(|| {
        format!("{} cannot be replaced", file.display())
    })))
}

/// `change` returning false writes nothing. [`AppError::NotWritable`] when the file cannot be
/// replaced.
pub fn update_private<T>(
    config_dir: &Path,
    file: &Path,
    lock: &std::sync::Mutex<()>,
    change: impl FnOnce(&mut T) -> bool,
) -> AppResult<()>
where
    T: DeserializeOwned + Default + Versioned + Serialize,
{
    let _guard = crate::sync::lock(lock);
    let mut value = load_to_change::<T>(file)?;
    if !change(&mut value) {
        return Ok(());
    }
    files::create_private_dir(config_dir).map_err(|e| AppError::io_at(config_dir, e))?;
    save_versioned_private(file, &value)
}

pub fn declared_version(path: &Path) -> Option<u64> {
    let bytes = read_json_file(path, Source::Config).ok()?;
    serde_json::from_slice::<serde_json::Value>(&bytes)
        .ok()?
        .get("version")?
        .as_u64()
}

/// An older Kodare never replaces what a newer one wrote, whatever its caller loaded before.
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

/// For one who only asks: the defaults when it cannot be used, and nothing is moved.
pub fn peek_app_state<T>(path: &Path, source: Source) -> T
where
    T: DeserializeOwned + Default + Versioned,
{
    let read = read_json_file(path, source).map(|bytes| parse_versioned::<T>(&bytes));
    match read {
        Ok(Parsed::Usable(value)) => value,
        Ok(Parsed::Newer { value, .. }) => value.unwrap_or_default(),
        Ok(Parsed::Unusable(..)) | Err(_) => T::default(),
    }
}

/// An unusable file is moved aside. One that cannot be read (permissions, EIO, EMFILE), moved, or
/// is of a newer version stays, and `writable` is false.
pub fn load_app_state<T>(path: &Path, source: Source) -> Loaded<T>
where
    T: DeserializeOwned + Default + Versioned,
{
    let mut salvage = None;
    let problem = match read_json_file(path, source) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Loaded::fresh(T::default()),
        Err(e) if !matches!(e.kind(), ErrorKind::InvalidData | ErrorKind::FileTooLarge) => {
            return Loaded {
                value: T::default(),
                notice: Some(format!(
                    "{} could not be read ({e}). Using defaults; the file is left as it is and will not be overwritten.",
                    path.display()
                )),
                writable: false,
                salvage: None,
            };
        }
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

enum Parsed<T> {
    Usable(T),
    /// Its value when `T::READ_NEWER` and it deserializes.
    Newer {
        version: u64,
        value: Option<T>,
        json: serde_json::Value,
    },
    /// The problem and, if the bytes were valid JSON, the parsed value.
    Unusable(String, Option<serde_json::Value>),
}

/// The version is checked before deserializing, so a schema change is reported as a version
/// problem.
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

/// Never renames or modifies it. Unreadable or invalid: defaults with a notice naming the file.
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
        // Not ours to overwrite blindly: writers read it again and check their baseline first.
        writable: false,
        salvage: None,
    }
}

fn preserve_corrupt(path: &Path) -> std::io::Result<PathBuf> {
    let ms = crate::time::now_ms();
    let mut target = path.as_os_str().to_owned();
    target.push(format!(
        ".corrupt-{ms}-{}",
        &uuid::Uuid::new_v4().simple().to_string()[..8]
    ));
    let target = PathBuf::from(target);
    fs::rename(path, &target)?;
    Ok(target)
}

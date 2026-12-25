//! The small private files that Kodare's processes share in the runtime folder: written whole, and changed under a lock
//! beside them, since each hook of Claude Code is a process of its own.

use std::path::{Path, PathBuf};
use std::time::Duration;

use kodare_core::files::{self, OTHERS};
use serde::Serialize;

/// Creates `dir` 0700 when missing. It and its parent must be the user's own, closed to others and
/// no links.
pub fn private_dir(dir: &Path) -> std::io::Result<()> {
    let parent = dir
        .parent()
        .ok_or_else(|| std::io::Error::other("no parent folder"))?;
    files::check_private_dir(parent)?;
    files::require_private_dir(dir)
}

/// Atomic, 0600, in a folder [`private_dir`] accepts.
pub fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let dir = path
        .parent()
        .ok_or_else(|| std::io::Error::other("no folder"))?;
    private_dir(dir)?;
    kodare_core::persist::atomic_write_owner_only(path, bytes)
        .map_err(|e| std::io::Error::other(e.to_string()))
}

/// [`write_private`], as JSON.
pub fn write_json(path: &Path, value: &impl Serialize) -> std::io::Result<()> {
    let bytes = serde_json::to_vec(value).map_err(std::io::Error::other)?;
    write_private(path, &bytes)
}

/// Only a regular file of this user's, closed to others, not through a link, no FIFO to block on,
/// at most `max` bytes, in a private folder.
pub fn read_private(path: &Path, max: u64) -> Option<Vec<u8>> {
    files::check_private_dir(path.parent()?).ok()?;
    files::read_own(path, OTHERS, max).ok()
}

/// The lock file beside a private file (`.<name>.lock`), removed with it when the terminal goes.
pub fn lock_file(path: &Path) -> Option<PathBuf> {
    let name = path.file_name()?.to_string_lossy();
    Some(path.with_file_name(format!(".{name}.lock")))
}

/// How long to wait for a lock.
#[derive(Debug, Clone, Copy)]
pub(crate) enum Wait {
    /// For a hook, which Claude Code ends at its own time limit.
    Hook,
    /// Then it is given up (an error): for the app, which must not hang on a hook process.
    AtMost(Duration),
}

/// Runs `f` under the exclusive lock beside the private file `path` ([`lock_file`]).
pub(crate) fn locked<T>(
    path: &Path,
    wait: Wait,
    f: impl FnOnce() -> std::io::Result<T>,
) -> std::io::Result<T> {
    use kodare_core::platform::os::OpenOptionsExt;
    let dir = path
        .parent()
        .ok_or_else(|| std::io::Error::other("no folder"))?;
    private_dir(dir)?;
    let lock_path = lock_file(path).ok_or_else(|| std::io::Error::other("no file name"))?;
    let lock = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .custom_flags(kodare_core::platform::sys::O_NOFOLLOW)
        .open(lock_path)?;
    match wait {
        Wait::Hook => lock_exclusive(&lock),
        Wait::AtMost(wait) => lock_until(&lock, wait),
    }?;
    let result = f();
    // Windows releases a closed handle's locks only "eventually": at once here, for the next hook process.
    kodare_core::platform::os::unlock(&lock);
    result
}

/// Takes `step` over what `read` gives, and writes what it changed, under the lock beside `lock`. Most events of Claude
/// Code's change nothing: that is seen without the lock, so a turn's many tools do not wait for each other.
pub(crate) fn change<T: Clone + PartialEq, R>(
    lock: &Path,
    wait: Wait,
    read: impl Fn() -> T,
    step: impl Fn(&mut T) -> R,
    write: impl FnOnce(&T) -> std::io::Result<()>,
) -> std::io::Result<R> {
    let stepped = || {
        let old = read();
        let mut new = old.clone();
        let result = step(&mut new);
        (result, (new != old).then_some(new))
    };
    if let (result, None) = stepped() {
        return Ok(result);
    }
    locked(lock, wait, || {
        let (result, changed) = stepped();
        if let Some(new) = changed {
            write(&new)?;
        }
        Ok(result)
    })
}

/// Waits for the exclusive lock on `lock`, released when the file is closed: `flock(2)` on Unix.
#[cfg(unix)]
fn lock_exclusive(lock: &std::fs::File) -> std::io::Result<()> {
    use std::os::unix::io::AsRawFd;
    // SAFETY: flock on a descriptor the caller owns; released when `lock` is dropped (closed).
    if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

/// [`lock_exclusive`] on Windows: for at most the hook's own time limit, as Claude Code would end the
/// hook there anyway.
#[cfg(windows)]
fn lock_exclusive(lock: &std::fs::File) -> std::io::Result<()> {
    lock_until(
        lock,
        Duration::from_secs(crate::claude_hooks::HOOK_TIMEOUT_SECS),
    )
}

/// Pause between two tries for a lock: short, as a hook holds it for a moment only.
const LOCK_RETRY: Duration = Duration::from_millis(2);

/// Tries for the exclusive lock every [`LOCK_RETRY`] for at most `wait`; then it is given up (an error).
fn lock_until(lock: &std::fs::File, wait: Duration) -> std::io::Result<()> {
    let until = std::time::Instant::now() + wait;
    while !kodare_core::platform::os::try_lock(lock, true)? {
        if std::time::Instant::now() >= until {
            return Err(std::io::Error::new(
                std::io::ErrorKind::TimedOut,
                "the file's lock was held too long",
            ));
        }
        std::thread::sleep(LOCK_RETRY);
    }
    Ok(())
}

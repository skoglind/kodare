//! `fs_trash` on Windows (TASK-000132; AC-M3-05): moves an entry to the Recycle Bin with the shell's own move
//! (`SHFileOperationW`, `FO_DELETE` with `FOF_ALLOWUNDO`), so Explorer's "Restore" brings it back. Never deletes:
//!
//! - an entry on a network drive is refused before anything happens (the Recycle Bin holds no files from a share; the
//!   shell would delete them);
//! - where the shell cannot recycle (a removable drive without a Recycle Bin, a file larger than the bin) it would
//!   delete for good: `FOF_WANTNUKEWARNING` makes it ask the user first instead of `FOF_NOCONFIRMATION`'s silence, and
//!   a "No" leaves the entry ("it was not moved to the Recycle Bin").
//!
//! The Linux module renames from a directory handle opened beneath the root (J16). The shell takes a path, so here, as
//! on macOS, the entry's folder is opened beneath the root first (`kodare_core`'s walk over NT handles), its path is
//! read back from that handle (`GetFinalPathNameByHandleW`) and must still lie inside the root, and the entry at that
//! path must be the one reached beneath the root (same volume and file ID). What is left: a swap in the moment between
//! that check and the shell's move — narrowed, not closed (the stage-1 report says the same of macOS). The guard's
//! checks before it are the same as on Linux.
//!
//! A link (a symbolic link or a junction) is recycled as the link itself (the shell does not follow it).

use std::path::{Path, PathBuf};

use kodare_core::platform::sys::AsFd;

use super::win::{from_wide, raw, wide, Com};
use crate::error::{AppError, AppResult};
use crate::fs::guard::{refuse_kodare_dir, resolve_entry, shown};

/// Moves `rel` of `root` to the Recycle Bin. `_home` is the user's home folder ([`data_home`]); the shell finds the
/// Recycle Bin of the entry's drive itself.
pub fn trash(root: &Path, rel: &Path, _home: &Path) -> AppResult<()> {
    let entry = resolve_entry(root, rel)?;
    refuse_kodare_dir(root, &entry)?;
    if let Some(kind) = super::filesystem::network_fs(&entry.parent) {
        return Err(no_trash(
            rel,
            std::io::Error::other(format!(
                "the Recycle Bin does not hold files from a network drive ({kind})"
            )),
        ));
    }
    let dir = crate::fs::beneath::open_dir(root, &entry.parent)
        .map_err(|e| crate::fs::guard::beneath_error(rel, e))?;
    let folder = handle_path(&dir).map_err(|e| not_moved(rel, e))?;
    if !inside(&folder, root) {
        return Err(not_moved(
            rel,
            std::io::Error::other("its folder is no longer inside the project"),
        ));
    }
    let path = folder.join(&entry.name);
    let reached =
        crate::fs::beneath::lstat_at(dir.as_fd(), &entry.name).map_err(|e| not_moved(rel, e))?;
    let changed = || {
        not_moved(
            rel,
            std::io::Error::other("it changed while it was being moved"),
        )
    };
    match kodare_core::platform::os::identity(&path) {
        Some((dev, ino)) if dev == reached.st_dev && ino == reached.st_ino => {}
        _ => return Err(changed()),
    }
    recycle(&path).map_err(|e| not_moved(rel, e))
}

/// The path the directory handle `dir` names now, without the `\\?\` prefix where a plain path names the same.
fn handle_path(dir: &kodare_core::platform::sys::OwnedFd) -> std::io::Result<PathBuf> {
    use windows_sys::Win32::Storage::FileSystem::{
        GetFinalPathNameByHandleW, FILE_NAME_NORMALIZED, VOLUME_NAME_DOS,
    };
    let mut buf = vec![0u16; 32_768];
    // SAFETY: a directory handle we own and a writable buffer of `buf.len()` characters.
    let n = unsafe {
        GetFinalPathNameByHandleW(
            raw(dir),
            buf.as_mut_ptr(),
            buf.len() as u32,
            FILE_NAME_NORMALIZED | VOLUME_NAME_DOS,
        )
    } as usize;
    if n == 0 || n >= buf.len() {
        return Err(std::io::Error::last_os_error());
    }
    buf.truncate(n);
    let text = from_wide(&buf).to_string_lossy().into_owned();
    Ok(PathBuf::from(
        kodare_core::platform::os::simplify_verbatim(&text).unwrap_or(text),
    ))
}

/// A path for comparing: the plain form of a verbatim one (`\\?\C:\` → `C:\`, `\\?\UNC\` → `\\`), `/` as `\`, no
/// trailing separator, in lower case (Windows compares names without case).
pub fn comparable(path: &Path) -> String {
    let text = path.to_string_lossy().replace('/', "\\");
    let text = if let Some(unc) = text.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{unc}")
    } else {
        text.strip_prefix(r"\\?\")
            .map_or(text.clone(), str::to_owned)
    };
    text.trim_end_matches('\\').to_lowercase()
}

/// Whether `path` is `root` or lies inside it ([`comparable`] forms).
pub fn inside(path: &Path, root: &Path) -> bool {
    let (path, root) = (comparable(path), comparable(root));
    path == root || path.starts_with(&format!("{root}\\"))
}

/// The shell's move of `path` to the Recycle Bin (see the module).
fn recycle(path: &Path) -> std::io::Result<()> {
    use windows_sys::Win32::UI::Shell::{
        SHFileOperationW, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT,
        FOF_WANTNUKEWARNING, FO_DELETE, SHFILEOPSTRUCTW,
    };
    let text = path.as_os_str();
    if path.to_string_lossy().starts_with(r"\\?\") {
        return Err(std::io::Error::other(
            "its path is too long for the Recycle Bin",
        ));
    }
    // A list of paths, each NUL-terminated, the list ended by a second NUL.
    let mut from = wide(text);
    from.push(0);
    let _com = Com::init();
    // SAFETY: an all-zero SHFILEOPSTRUCTW is valid plain data; the fields used are set below.
    let mut op: SHFILEOPSTRUCTW = unsafe { std::mem::zeroed() };
    op.wFunc = FO_DELETE;
    op.pFrom = from.as_ptr();
    op.fFlags =
        (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_WANTNUKEWARNING | FOF_NOERRORUI | FOF_SILENT)
            as u16;
    // SAFETY: a filled operation whose list lives until the call returns.
    let rc = unsafe { SHFileOperationW(&mut op) };
    if rc != 0 {
        return Err(shell_error(rc));
    }
    if op.fAnyOperationsAborted != 0 {
        return Err(std::io::Error::other("it was not moved to the Recycle Bin"));
    }
    Ok(())
}

/// `SHFileOperationW`'s result as an error: its own codes (`DE_*`, 0x71–0x88 and a few others) are not Win32 errors.
pub fn shell_error(rc: i32) -> std::io::Error {
    match rc {
        0x71..=0x88 | 0x402 | 0x10000 | 0x10074 => {
            std::io::Error::other(format!("the shell refused the move (code 0x{rc:X})"))
        }
        code => std::io::Error::from_raw_os_error(code),
    }
}

// The messages, worded as the Linux module's ("<path>: <reason>; nothing was deleted", F-T-M4-07-02).

/// The entry's drive has no usable Recycle Bin.
pub(crate) fn no_trash(rel: &Path, e: std::io::Error) -> AppError {
    AppError::Io(format!(
        "{}: no usable trash on its file system ({e}); nothing was deleted",
        shown(rel)
    ))
}

/// The trash folder cannot be written.
#[cfg_attr(not(test), allow(dead_code))] // the messages' tests word every one
pub(crate) fn unwritable_trash(rel: &Path, trash_dir: &Path, e: std::io::Error) -> AppError {
    AppError::Io(format!(
        "{}: the trash {} cannot be written ({e}); nothing was deleted",
        shown(rel),
        trash_dir.display()
    ))
}

/// The move into the trash failed.
pub(crate) fn not_moved(rel: &Path, e: std::io::Error) -> AppError {
    AppError::Io(format!("{}: {e}; nothing was deleted", shown(rel)))
}

#[cfg_attr(not(test), allow(dead_code))]
pub(crate) fn no_free_name(rel: &Path) -> AppError {
    AppError::Io(format!(
        "{}: no free name in the trash; nothing was deleted",
        shown(rel)
    ))
}

/// The user's home folder (`%USERPROFILE%`, through `kodare_core::xdg::home`; absolute).
pub fn data_home() -> Option<PathBuf> {
    kodare_core::xdg::home().filter(|p| p.is_absolute())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_folder_must_still_be_inside_the_root() {
        let root = Path::new(r"C:\Users\a\p");
        assert!(inside(Path::new(r"C:\Users\a\p"), root));
        assert!(inside(Path::new(r"c:\users\A\P\src"), root));
        assert!(inside(Path::new(r"\\?\C:\Users\a\p\src"), root));
        assert!(!inside(Path::new(r"C:\Users\a\project2"), root));
        assert!(!inside(Path::new(r"C:\Users\a"), root));
        assert!(inside(
            Path::new(r"\\?\UNC\nas\share\p\x"),
            Path::new(r"\\nas\share\p")
        ));
    }

    #[test]
    fn the_shells_own_codes_are_not_win32_errors() {
        assert!(shell_error(0x78).to_string().contains("0x78"));
        assert_eq!(shell_error(5).raw_os_error(), Some(5));
    }
}

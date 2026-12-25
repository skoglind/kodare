//! Whether a folder is on a share or a mapped network drive. The file system's own name
//! (`GetVolumeInformationW`) does not tell: a share reports the server's (`NTFS`).

use std::path::Path;

use super::win::wide;

/// SMB or WebDAV: the watcher sees another computer's changes only as the server reports them.
/// None: local, or unknown.
pub fn network_fs(path: &Path) -> Option<&'static str> {
    let text = path.to_str()?;
    if let Some(kind) = share_kind(text) {
        return Some(kind);
    }
    let volume = volume_root(path)?;
    // SAFETY: a NUL-terminated root path.
    let kind = unsafe { windows_sys::Win32::Storage::FileSystem::GetDriveTypeW(volume.as_ptr()) };
    (kind == windows_sys::Win32::System::WindowsProgramming::DRIVE_REMOTE).then_some("SMB")
}

/// `\\server\share` or `\\?\UNC\server\share` is SMB, or WebDAV in the WebClient's forms
/// (`\\host@SSL\…`, `\\host@8080\…`, `…\DavWWWRoot\…`). None for a drive path.
pub fn share_kind(path: &str) -> Option<&'static str> {
    let share = path.strip_prefix(r"\\?\UNC\").or_else(|| {
        path.strip_prefix(r"\\")
            .filter(|p| !p.starts_with(r"?\") && !p.starts_with(r".\"))
    })?;
    let host = share.split('\\').next().unwrap_or_default();
    let webdav = host.contains('@')
        || share
            .split('\\')
            .any(|c| c.eq_ignore_ascii_case("DavWWWRoot"));
    Some(if webdav { "WebDAV" } else { "SMB" })
}

/// `C:\`, or a mounted folder; NUL-terminated.
fn volume_root(path: &Path) -> Option<Vec<u16>> {
    let input = wide(path);
    let mut buf = vec![0u16; 1024];
    // SAFETY: a NUL-terminated input and a writable buffer of `buf.len()` characters.
    let ok = unsafe {
        windows_sys::Win32::Storage::FileSystem::GetVolumePathNameW(
            input.as_ptr(),
            buf.as_mut_ptr(),
            buf.len() as u32,
        )
    };
    (ok != 0).then_some(buf)
}

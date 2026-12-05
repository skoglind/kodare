//! What kind of file system a folder is on, on Windows (TASK-000132; the Linux reading is `platform/filesystem.rs`): a
//! share path (`\\server\share\…`) or a folder on a mapped network drive (`GetDriveTypeW` of its volume says
//! `DRIVE_REMOTE`). Windows' network file systems are SMB, and WebDAV through the WebClient service (its share paths
//! carry `@SSL` or `DavWWWRoot`). The file system's own name (`GetVolumeInformationW`) does not tell: a share reports
//! the server's (`NTFS`).

use std::path::Path;

use super::win::wide;

/// The kind of network file system `path` is on (BL-12, gap M4-09): SMB or WebDAV. There the file watcher sees this
/// machine's changes reliably but another computer's only as the server reports them, so Documents and the Explorer
/// may miss what another computer changes. None: a local file system, or unknown.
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

/// [`network_fs`] for a path's text: a share path (`\\server\share`, `\\?\UNC\server\share`) is SMB, or WebDAV when it
/// names the WebClient's forms (`\\host@SSL\…`, `\\host@8080\…`, `…\DavWWWRoot\…`). None for a drive path.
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

/// The root of the volume `path` is on (`C:\`, or a mounted folder), NUL-terminated.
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn network_shares_by_their_path() {
        assert_eq!(share_kind(r"\\nas\projects\kodare"), Some("SMB"));
        assert_eq!(share_kind(r"\\?\UNC\nas\projects"), Some("SMB"));
        assert_eq!(share_kind(r"\\cloud@SSL\DavWWWRoot\p"), Some("WebDAV"));
        assert_eq!(share_kind(r"\\host\DavWWWRoot\p"), Some("WebDAV"));
        assert_eq!(share_kind(r"C:\Users\a"), None);
        assert_eq!(share_kind(r"\\?\C:\Users\a"), None);
        assert_eq!(network_fs(Path::new(r"C:\")), None);
    }
}

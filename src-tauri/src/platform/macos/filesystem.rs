//! What kind of file system a folder is on, on macOS (TASK-000023, PLAT-13): `statfs`'s `f_fstypename` (macOS has no
//! stable type numbers; the Linux reading is `platform/filesystem.rs`).

/// The kind of network or user-space file system `path` is on (BL-12, gap M4-09): NFS, SMB, AFP, WebDAV or FUSE
/// (macFUSE, FUSE-T: sshfs, rclone …). There FSEvents sees only this machine's own changes, so Documents and the
/// Explorer may miss what another computer changes. None: a local file system, or unknown.
pub fn network_fs(path: &std::path::Path) -> Option<&'static str> {
    use std::os::unix::ffi::OsStrExt;
    let c = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
    let mut st = std::mem::MaybeUninit::<libc::statfs>::uninit();
    // SAFETY: `c` is a valid NUL-terminated path; `st` is written by statfs on success.
    if unsafe { libc::statfs(c.as_ptr(), st.as_mut_ptr()) } != 0 {
        return None;
    }
    // SAFETY: statfs returned 0, so `st` is initialised.
    let st = unsafe { st.assume_init() };
    let name: Vec<u8> = st
        .f_fstypename
        .iter()
        .take_while(|c| **c != 0)
        .map(|c| *c as u8)
        .collect();
    network_fs_name(&String::from_utf8_lossy(&name))
}

/// [`network_fs`] for a `statfs` type name.
pub fn network_fs_name(name: &str) -> Option<&'static str> {
    match name {
        "nfs" => Some("NFS"),
        "smbfs" => Some("SMB"),
        "afpfs" => Some("AFP"),
        "webdav" => Some("WebDAV"),
        n if n.contains("fuse") => Some("FUSE (for example sshfs)"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn network_file_systems_by_their_type_names() {
        assert_eq!(network_fs_name("nfs"), Some("NFS"));
        assert_eq!(network_fs_name("smbfs"), Some("SMB"));
        assert_eq!(network_fs_name("macfuse"), Some("FUSE (for example sshfs)"));
        assert_eq!(network_fs_name("apfs"), None);
        assert_eq!(network_fs(std::path::Path::new("/")), None);
    }
}

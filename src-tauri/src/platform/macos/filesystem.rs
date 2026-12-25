//! What kind of file system a folder is on, by `statfs`'s type name: macOS has no stable type
//! numbers.

/// A network or user-space file system (NFS, SMB, AFP, WebDAV, FUSE): FSEvents sees only this
/// machine's own changes there. None: local, or unknown.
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

/// `name`: `statfs`'s type name.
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

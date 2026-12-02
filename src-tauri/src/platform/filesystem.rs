//! What kind of file system a folder is on (T-INV-84, PLAT-01): Linux's `statfs` type numbers. A macOS port reads
//! `statfs`'s `f_fstypename` instead.

/// The kind of network or user-space file system `path` is on, by `statfs`'s type (BL-12, gap M4-09): NFS, SMB /
/// CIFS, 9p, Ceph, AFS or FUSE (sshfs, rclone, gvfs …). There inotify sees only this machine's own changes, so
/// Documents and the Explorer may miss what another computer changes. None: a local file system, or unknown.
pub fn network_fs(path: &std::path::Path) -> Option<&'static str> {
    use std::os::unix::ffi::OsStrExt;
    let c = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
    let mut st = std::mem::MaybeUninit::<libc::statfs>::uninit();
    // SAFETY: `c` is a valid NUL-terminated path; `st` is written by statfs on success.
    if unsafe { libc::statfs(c.as_ptr(), st.as_mut_ptr()) } != 0 {
        return None;
    }
    // SAFETY: statfs returned 0, so `st` is initialised.
    let kind = unsafe { st.assume_init() }.f_type as u64;
    network_fs_kind(kind)
}

/// [`network_fs`] for a `statfs` type number.
pub fn network_fs_kind(kind: u64) -> Option<&'static str> {
    match kind {
        0x6969 => Some("NFS"),
        0xFF53_4D42 | 0xFE53_4D42 | 0x517B => Some("SMB"),
        0x0102_1997 => Some("9p"),
        0x00C3_6400 => Some("Ceph"),
        0x5346_414F => Some("AFS"),
        0x6573_5546 => Some("FUSE (for example sshfs)"),
        _ => None,
    }
}

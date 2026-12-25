//! Locks, processes, and the owner and mode of files, per platform. Windows has no owner or mode
//! check: Kodare's private folders lie under the user's profile, which its ACL keeps private.

use std::fs::{File, Metadata, OpenOptions};
use std::io;
use std::time::Duration;

use super::sys::BorrowedFd;

pub mod bytes;

/// Never waits: `Ok(false)` when another holder has a conflicting one.
pub fn try_lock(file: &File, exclusive: bool) -> io::Result<bool> {
    imp::try_lock(file, exclusive)
}

/// All copies of the handle at once.
pub fn unlock(file: &File) {
    imp::unlock(file)
}

/// Held while it lives.
#[must_use]
pub struct DirLock<'a>(#[allow(dead_code)] imp::DirLock<'a>);

/// Waits up to `wait` for another holder to release it, then fails with [`io::ErrorKind::TimedOut`].
pub fn lock_dir(dir: BorrowedFd<'_>, wait: Duration) -> io::Result<DirLock<'_>> {
    imp::lock_dir(dir, wait).map(DirLock)
}

/// Also true when it belongs to another user.
pub fn process_alive(pid: u32) -> bool {
    imp::process_alive(pid)
}

/// Never through a link: the open fails at one (Unix), or opens the link itself, which a caller's
/// `metadata().is_file()` check then refuses (Windows). `mode` counts where the file is created, on
/// Unix.
pub fn nofollow(options: &mut OpenOptions, mode: u32) -> &mut OpenOptions {
    imp::nofollow(options, mode)
}

/// Belongs to this user. Always on Windows.
pub fn private_owner_ok(meta: &Metadata) -> bool {
    imp::private_owner_ok(meta)
}

/// On Windows `0o600` for a file and `0o700` for a folder.
pub fn mode_of(meta: &Metadata) -> u32 {
    imp::mode_of(meta)
}

/// Does nothing on Windows.
pub fn set_mode(path: impl AsRef<std::path::Path>, mode: u32) -> io::Result<()> {
    imp::set_mode(path.as_ref(), mode)
}

/// Does nothing on Windows.
pub fn set_file_mode(file: &File, mode: u32) -> io::Result<()> {
    imp::set_file_mode(file, mode)
}

/// (device, inode), a link not followed; on Windows the volume's serial number and the file ID,
/// which `std::fs::Metadata` does not give.
pub fn identity(p: &std::path::Path) -> Option<(u64, u64)> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        std::fs::symlink_metadata(p)
            .ok()
            .map(|m| (m.dev(), m.ino()))
    }
    #[cfg(windows)]
    {
        use super::beneath;
        use super::sys::{self, AsFd};
        let fd = beneath::open_path(p, beneath::O_PATH | sys::O_NOFOLLOW).ok()?;
        beneath::fstat(fd.as_fd())
            .ok()
            .map(|st| (st.st_dev, st.st_ino))
    }
}

/// `std::fs::canonicalize` without Windows' `\\?\` form: a verbatim path joined with `a/b` is one
/// name `a/b`, and cannot be compared with what the user typed.
pub fn canonicalize(path: impl AsRef<std::path::Path>) -> io::Result<std::path::PathBuf> {
    let c = std::fs::canonicalize(path)?;
    #[cfg(windows)]
    let c = simplify_verbatim(c.as_os_str().to_str().unwrap_or_default())
        .map_or(c, std::path::PathBuf::from);
    Ok(c)
}

/// As a method, where a chain reads better.
pub trait Canonical {
    fn canonical(&self) -> io::Result<std::path::PathBuf>;
}

impl Canonical for std::path::Path {
    fn canonical(&self) -> io::Result<std::path::PathBuf> {
        canonicalize(self)
    }
}

/// `\\?\C:\a\b` as `C:\a\b`, `\\?\UNC\server\share\a` as `\\server\share\a`. None when a plain path
/// would read differently: a reserved name, one ending in `.` or a space, a `/`, `.` or `..`, or
/// 260 characters or more. The logic of the `dunce` crate.
pub fn simplify_verbatim(path: &str) -> Option<String> {
    let (plain, rest) = if let Some(unc) = path.strip_prefix(r"\\?\UNC\") {
        (format!(r"\\{unc}"), unc)
    } else {
        let rest = path.strip_prefix(r"\\?\")?;
        let b = rest.as_bytes();
        let drive = b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && b[2] == b'\\';
        if !drive {
            return None;
        }
        (rest.to_owned(), &rest[3..])
    };
    let ok = plain.len() < 260
        && !rest.contains('/')
        && rest.split('\\').filter(|n| !n.is_empty()).all(|n| {
            n != "." && n != ".." && !n.ends_with('.') && !n.ends_with(' ') && !reserved_name(n)
        });
    ok.then_some(plain)
}

/// Win32 reads such a name as a device, in any case and with any extension and trailing spaces
/// (`nul.txt`, `CON .md`); `COM0`, `LPT0` and the superscript digits too.
pub fn reserved_name(name: &str) -> bool {
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || ((stem.starts_with("COM") || stem.starts_with("LPT"))
        && stem.chars().count() == 4
        && stem
            .chars()
            .nth(3)
            .is_some_and(|c| c.is_ascii_digit() || "¹²³".contains(c)))
}

/// For tests. Windows removes a directory link as a directory.
#[doc(hidden)]
pub fn remove_symlink(link: impl AsRef<std::path::Path>) -> io::Result<()> {
    let link = link.as_ref();
    #[cfg(windows)]
    if std::fs::remove_dir(link).is_ok() {
        return Ok(());
    }
    std::fs::remove_file(link)
}

/// For tests. Windows has a link type of its own for directories, needs a privilege or Developer
/// Mode, and resolves a link's text only with `\` between names.
#[doc(hidden)]
pub fn symlink(
    target: impl AsRef<std::path::Path>,
    link: impl AsRef<std::path::Path>,
) -> io::Result<()> {
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(target, link)
    }
    #[cfg(windows)]
    {
        let target = std::path::PathBuf::from(
            target
                .as_ref()
                .as_os_str()
                .to_string_lossy()
                .replace('/', "\\"),
        );
        let (target, link) = (target.as_path(), link.as_ref());
        let resolved = link
            .parent()
            .map_or_else(|| target.to_path_buf(), |dir| dir.join(target));
        if resolved.is_dir() {
            std::os::windows::fs::symlink_dir(target, link)
        } else {
            std::os::windows::fs::symlink_file(target, link)
        }
    }
}

/// Free for this user.
#[cfg(unix)]
pub fn free_bytes(dir: &std::path::Path) -> io::Result<u64> {
    use std::os::unix::ffi::OsStrExt;
    let c = std::ffi::CString::new(dir.as_os_str().as_bytes())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "a NUL in the path"))?;
    // SAFETY: statvfs is plain data; all zeroes is a valid value to be filled.
    let mut st: libc::statvfs = unsafe { std::mem::zeroed() };
    // SAFETY: `c` is a valid C string and `st` a valid statvfs to fill.
    if unsafe { libc::statvfs(c.as_ptr(), &mut st) } != 0 {
        return Err(io::Error::last_os_error());
    }
    #[allow(clippy::unnecessary_cast)]
    Ok((st.f_bavail as u64).saturating_mul(st.f_frsize as u64))
}

/// Free for this user: quotas count, as `f_bavail` does on Unix.
#[cfg(windows)]
pub fn free_bytes(dir: &std::path::Path) -> io::Result<u64> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let wide: Vec<u16> = dir.as_os_str().encode_wide().chain([0]).collect();
    if wide[..wide.len() - 1].contains(&0) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "a NUL in the path",
        ));
    }
    let mut free = 0u64;
    // SAFETY: a NUL-terminated path; the two totals are not asked for.
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            wide.as_ptr(),
            &mut free,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(free)
}

/// A link is not followed. False when it cannot be read.
#[cfg(unix)]
pub fn owned_by_me(path: &std::path::Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|m| private_owner_ok(&m))
}

/// A link is not followed. The process's user, or the Administrators group while this process is a
/// member (elevated), as Git's own check of a repository's owner accepts. False when it cannot be
/// read.
#[cfg(windows)]
pub fn owned_by_me(path: &std::path::Path) -> bool {
    use std::os::windows::fs::OpenOptionsExt as WinOpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::{CloseHandle, LocalFree, ERROR_SUCCESS, HANDLE};
    use windows_sys::Win32::Security::Authorization::{GetSecurityInfo, SE_FILE_OBJECT};
    use windows_sys::Win32::Security::{
        CheckTokenMembership, EqualSid, GetTokenInformation, IsWellKnownSid, TokenUser,
        WinBuiltinAdministratorsSid, OWNER_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID,
        TOKEN_QUERY, TOKEN_USER,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, READ_CONTROL,
    };
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    let mut options = OpenOptions::new();
    WinOpenOptionsExt::access_mode(&mut options, READ_CONTROL);
    WinOpenOptionsExt::custom_flags(
        &mut options,
        FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
    );
    let Ok(file) = options.open(path) else {
        return false;
    };
    let mut owner: PSID = std::ptr::null_mut();
    let mut descriptor: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
    // SAFETY: a valid handle; the owner points into the descriptor, which LocalFree releases below.
    let got = unsafe {
        GetSecurityInfo(
            file.as_raw_handle(),
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION,
            &mut owner,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut descriptor,
        )
    };
    if got != ERROR_SUCCESS || owner.is_null() {
        return false;
    }
    let mut mine = false;
    let mut token: HANDLE = std::ptr::null_mut();
    // SAFETY: the pseudo handle of this process; the token handle is closed below.
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } != 0 {
        let mut len = 0u32;
        // SAFETY: a size query (fails with the size needed), then the call with a buffer of that size, u64-aligned.
        unsafe { GetTokenInformation(token, TokenUser, std::ptr::null_mut(), 0, &mut len) };
        let mut buf = vec![0u64; (len as usize).div_ceil(8)];
        let into = buf.as_mut_ptr().cast();
        // SAFETY: as above.
        if len > 0 && unsafe { GetTokenInformation(token, TokenUser, into, len, &mut len) } != 0 {
            // SAFETY: the buffer holds a TOKEN_USER now.
            let user = unsafe { &*buf.as_ptr().cast::<TOKEN_USER>() };
            // SAFETY: two valid SIDs.
            mine = unsafe { EqualSid(owner, user.User.Sid) } != 0;
        }
        // SAFETY: the token handle OpenProcessToken returned.
        unsafe { CloseHandle(token) };
    }
    // SAFETY: a valid SID; a null token is this thread's (or process's) own.
    if !mine && unsafe { IsWellKnownSid(owner, WinBuiltinAdministratorsSid) } != 0 {
        let mut member = 0;
        // SAFETY: as above, and a local to answer in.
        mine = unsafe { CheckTokenMembership(std::ptr::null_mut(), owner, &mut member) } != 0
            && member != 0;
    }
    // SAFETY: the descriptor GetSecurityInfo allocated.
    unsafe { LocalFree(descriptor) };
    mine
}

/// The kernel's own check: ACLs, read-only mounts and capabilities count.
#[cfg(unix)]
pub fn access(path: &std::path::Path, mode: super::sys::c_int) -> bool {
    use std::os::unix::ffi::OsStrExt;
    let Ok(c) = std::ffi::CString::new(path.as_os_str().as_bytes()) else {
        return false;
    };
    // SAFETY: `c` is a valid NUL-terminated string that outlives the call; faccessat only reads it.
    unsafe { libc::faccessat(libc::AT_FDCWD, c.as_ptr(), mode, 0) == 0 }
}

/// Only for a folder: one that can be listed is readable and enterable, and writable unless it is
/// on a read-only volume or marked read-only. Its ACL's verdict on a write shows at the first
/// write.
#[cfg(windows)]
pub fn access(path: &std::path::Path, mode: super::sys::c_int) -> bool {
    use super::sys::{R_OK, W_OK, X_OK};
    if mode & (R_OK | X_OK) != 0 && std::fs::read_dir(path).is_err() {
        return false;
    }
    mode & W_OK == 0 || std::fs::metadata(path).is_ok_and(|m| !m.permissions().readonly())
}

/// `std::os::unix::fs::OpenOptionsExt` on every platform. On Windows `mode` does nothing and of the
/// flags only `O_NOFOLLOW` means something: a link at the name is opened itself, which the callers'
/// `metadata().is_file()` checks then refuse.
pub trait OpenOptionsExt {
    fn mode(&mut self, mode: u32) -> &mut Self;
    fn custom_flags(&mut self, flags: super::sys::c_int) -> &mut Self;
}

impl OpenOptionsExt for OpenOptions {
    fn mode(&mut self, mode: u32) -> &mut Self {
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(self, mode);
        #[cfg(windows)]
        let _ = mode;
        self
    }

    fn custom_flags(&mut self, flags: super::sys::c_int) -> &mut Self {
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::custom_flags(self, flags);
        #[cfg(windows)]
        if flags & super::sys::O_NOFOLLOW != 0 {
            std::os::windows::fs::OpenOptionsExt::custom_flags(
                self,
                windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT,
            );
        }
        self
    }
}

/// `std::os::unix::fs::DirBuilderExt` on every platform; nothing on Windows.
pub trait DirBuilderExt {
    fn mode(&mut self, mode: u32) -> &mut Self;
}

impl DirBuilderExt for std::fs::DirBuilder {
    fn mode(&mut self, mode: u32) -> &mut Self {
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(self, mode);
        #[cfg(windows)]
        let _ = mode;
        self
    }
}

/// The Windows stand-in for a process group: a job object. Its processes end together at
/// [`ProcessTree::kill`] and when the tree is dropped, also when Kodare itself ends. A process is
/// added once it runs, so what it started in the first microseconds before that is not in the job.
#[cfg(windows)]
pub struct ProcessTree {
    job: std::os::windows::io::OwnedHandle,
}

#[cfg(windows)]
impl ProcessTree {
    /// Kills its processes when its last handle closes.
    pub fn new() -> io::Result<Self> {
        use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
        use windows_sys::Win32::System::JobObjects::{
            CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        };
        // SAFETY: no attributes, no name; a null result is an error.
        let h = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if h.is_null() {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: a handle CreateJobObjectW just returned, owned from here on.
        let job = unsafe { OwnedHandle::from_raw_handle(h) };
        // SAFETY: plain data; all zero is "no limits".
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        // SAFETY: a valid job handle and a structure of the size given.
        let ok = unsafe {
            SetInformationJobObject(
                job.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                std::ptr::addr_of!(info).cast(),
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(Self { job })
    }

    /// With what it starts from now on.
    pub fn add(&self, pid: u32) -> io::Result<()> {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::JobObjects::AssignProcessToJobObject;
        use windows_sys::Win32::System::Threading::{
            OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE,
        };
        // SAFETY: plain call; a null result is an error.
        let process = unsafe { OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid) };
        if process.is_null() {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: valid job and process handles; the process handle is closed once below.
        let ok = unsafe { AssignProcessToJobObject(self.job.as_raw_handle(), process) };
        let err = (ok == 0).then(io::Error::last_os_error);
        // SAFETY: the handle OpenProcess returned, closed once.
        unsafe { CloseHandle(process) };
        err.map_or(Ok(()), Err)
    }

    /// Exit code 1.
    pub fn kill(&self) {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::System::JobObjects::TerminateJobObject;
        // SAFETY: a valid job handle.
        unsafe { TerminateJobObject(self.job.as_raw_handle(), 1) };
    }
}

/// A command and what it starts, ended together. Cheap to copy into the threads that kill it.
#[derive(Clone)]
pub(crate) struct Group {
    #[cfg(unix)]
    pgid: libc::pid_t,
    #[cfg(windows)]
    tree: std::sync::Arc<ProcessTree>,
}

impl Group {
    /// Harmless when they are gone already.
    pub fn kill(&self) {
        #[cfg(unix)]
        // SAFETY: a negative pid names the process group the child leads (`process_group(0)`).
        unsafe {
            libc::kill(-self.pgid, libc::SIGKILL);
        }
        #[cfg(windows)]
        self.tree.kill();
    }
}

/// As the leader of its own group; on Windows without a console window. An error from the job
/// object ends the child and has kind `Other`.
pub(crate) fn spawn_grouped(
    command: &mut std::process::Command,
) -> io::Result<(std::process::Child, Group)> {
    #[cfg(unix)]
    {
        std::os::unix::process::CommandExt::process_group(command, 0);
        let child = command.spawn()?;
        let pgid = child.id() as libc::pid_t;
        Ok((child, Group { pgid }))
    }
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::os::windows::process::CommandExt::creation_flags(command, CREATE_NO_WINDOW);
        let mut child = command.spawn()?;
        match ProcessTree::new().and_then(|t| t.add(child.id()).map(|()| t)) {
            Ok(tree) => Ok((
                child,
                Group {
                    tree: std::sync::Arc::new(tree),
                },
            )),
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                Err(io::Error::other(format!("no job object for it: {e}")))
            }
        }
    }
}

/// [`spawn_grouped`], also with a session of its own, and nothing of this process's open but its stdio.
pub(crate) fn spawn_in_session(
    command: &mut std::process::Command,
) -> io::Result<(std::process::Child, Group)> {
    #[cfg(unix)]
    {
        // SAFETY: both calls are async-signal-safe.
        unsafe {
            std::os::unix::process::CommandExt::pre_exec(command, || {
                if libc::setsid() == -1 {
                    return Err(io::Error::last_os_error());
                }
                crate::process::close_the_rest_at_exec();
                Ok(())
            });
        }
        let child = command.spawn()?;
        let pgid = child.id() as libc::pid_t;
        Ok((child, Group { pgid }))
    }
    #[cfg(windows)]
    spawn_grouped(command)
}

#[cfg(unix)]
mod imp {
    use super::super::sys::BorrowedFd;
    use std::fs::{File, Metadata, OpenOptions};
    use std::io;
    use std::os::fd::AsRawFd;
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
    use std::time::{Duration, Instant};

    pub fn try_lock(file: &File, exclusive: bool) -> io::Result<bool> {
        let op = if exclusive {
            libc::LOCK_EX
        } else {
            libc::LOCK_SH
        };
        // SAFETY: the descriptor is open and owned by `file` for the call.
        if unsafe { libc::flock(file.as_raw_fd(), op | libc::LOCK_NB) } == 0 {
            return Ok(true);
        }
        let e = io::Error::last_os_error();
        if e.raw_os_error() == Some(libc::EWOULDBLOCK) {
            Ok(false)
        } else {
            Err(e)
        }
    }

    pub fn unlock(file: &File) {
        // SAFETY: the descriptor is open and owned by `file` for the call.
        unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_UN) };
    }

    pub struct DirLock<'a>(BorrowedFd<'a>);

    impl Drop for DirLock<'_> {
        fn drop(&mut self) {
            // SAFETY: the descriptor outlives the lock (borrowed for its lifetime).
            unsafe { libc::flock(self.0.as_raw_fd(), libc::LOCK_UN) };
        }
    }

    pub fn lock_dir(dir: BorrowedFd<'_>, wait: Duration) -> io::Result<DirLock<'_>> {
        let until = Instant::now() + wait;
        loop {
            // SAFETY: the descriptor is open for the borrow.
            if unsafe { libc::flock(dir.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0 {
                return Ok(DirLock(dir));
            }
            let e = io::Error::last_os_error();
            match e.raw_os_error() {
                Some(libc::EINTR) => {}
                Some(libc::EWOULDBLOCK) if Instant::now() < until => {
                    std::thread::sleep(Duration::from_millis(10));
                }
                Some(libc::EWOULDBLOCK) => return Err(io::ErrorKind::TimedOut.into()),
                _ => return Err(e),
            }
        }
    }

    pub fn process_alive(pid: u32) -> bool {
        let Some(pid) = libc::pid_t::try_from(pid).ok().filter(|p| *p > 0) else {
            return false;
        };
        // SAFETY: signal 0 only checks that the process exists.
        let sent = unsafe { libc::kill(pid, 0) } == 0;
        sent || io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
    }

    pub fn nofollow(options: &mut OpenOptions, mode: u32) -> &mut OpenOptions {
        // A link in its place is refused; std opens close-on-exec.
        options
            .mode(mode)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
    }

    pub fn private_owner_ok(meta: &Metadata) -> bool {
        // SAFETY: geteuid cannot fail.
        meta.uid() == unsafe { libc::geteuid() }
    }

    pub fn mode_of(meta: &Metadata) -> u32 {
        meta.mode() & 0o7777
    }

    pub fn set_mode(path: &std::path::Path, mode: u32) -> io::Result<()> {
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode))
    }

    pub fn set_file_mode(file: &File, mode: u32) -> io::Result<()> {
        file.set_permissions(std::fs::Permissions::from_mode(mode))
    }
}

#[cfg(windows)]
mod imp {
    use super::super::beneath;
    use super::super::sys::{AsFd, BorrowedFd};
    use std::fs::{File, Metadata, OpenOptions};
    use std::io;
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::time::Duration;
    use windows_sys::Win32::Foundation::{
        CloseHandle, ERROR_LOCK_VIOLATION, STILL_ACTIVE, WAIT_ABANDONED, WAIT_OBJECT_0,
        WAIT_TIMEOUT,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        LockFileEx, UnlockFileEx, FILE_FLAG_OPEN_REPARSE_POINT, LOCKFILE_EXCLUSIVE_LOCK,
        LOCKFILE_FAIL_IMMEDIATELY,
    };
    use windows_sys::Win32::System::Threading::{
        CreateMutexW, GetExitCodeProcess, OpenProcess, ReleaseMutex, WaitForSingleObject, INFINITE,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows_sys::Win32::System::IO::OVERLAPPED;

    /// Far past any real end of file: Windows locks are mandatory for the bytes they cover, and
    /// other processes must still read the holder record in the lock file.
    fn overlapped() -> OVERLAPPED {
        // SAFETY: plain data; all zero is "offset 0, no event".
        let mut o: OVERLAPPED = unsafe { std::mem::zeroed() };
        o.Anonymous.Anonymous.OffsetHigh = 0x8000_0000;
        o
    }

    pub fn try_lock(file: &File, exclusive: bool) -> io::Result<bool> {
        let mut o = overlapped();
        let flags = LOCKFILE_FAIL_IMMEDIATELY
            | if exclusive {
                LOCKFILE_EXCLUSIVE_LOCK
            } else {
                0
            };
        // SAFETY: a valid handle and OVERLAPPED; the handle is synchronous, so the call completes before returning.
        if unsafe { LockFileEx(file.as_raw_handle(), flags, 0, 1, 0, &mut o) } != 0 {
            return Ok(true);
        }
        let e = io::Error::last_os_error();
        if e.raw_os_error() == Some(ERROR_LOCK_VIOLATION as i32) {
            Ok(false)
        } else {
            Err(e)
        }
    }

    pub fn unlock(file: &File) {
        let mut o = overlapped();
        // SAFETY: as above.
        unsafe { UnlockFileEx(file.as_raw_handle(), 0, 1, 0, &mut o) };
    }

    pub struct DirLock<'a> {
        mutex: OwnedHandle,
        _dir: std::marker::PhantomData<BorrowedFd<'a>>,
    }

    impl Drop for DirLock<'_> {
        fn drop(&mut self) {
            // SAFETY: a mutex this thread owns (taken in lock_dir); the handle closes after.
            unsafe { ReleaseMutex(self.mutex.as_raw_handle()) };
        }
    }

    pub fn lock_dir(dir: BorrowedFd<'_>, wait: Duration) -> io::Result<DirLock<'_>> {
        let st = beneath::fstat(dir.as_fd())?;
        let name: Vec<u16> = format!("Local\\kodare-dirlock-{:x}-{:x}", st.st_dev, st.st_ino)
            .encode_utf16()
            .chain([0])
            .collect();
        // SAFETY: a NUL-terminated name; the handle, when not null, is ours.
        let h = unsafe { CreateMutexW(std::ptr::null(), 0, name.as_ptr()) };
        if h.is_null() {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: a handle CreateMutexW just returned.
        let mutex = unsafe { OwnedHandle::from_raw_handle(h) };
        let ms = u32::try_from(wait.as_millis()).unwrap_or(INFINITE);
        // SAFETY: a valid mutex handle.
        match unsafe { WaitForSingleObject(mutex.as_raw_handle(), ms) } {
            // Abandoned: its last holder ended without releasing it; the lock is ours now.
            WAIT_OBJECT_0 | WAIT_ABANDONED => Ok(DirLock {
                mutex,
                _dir: std::marker::PhantomData,
            }),
            WAIT_TIMEOUT => Err(io::ErrorKind::TimedOut.into()),
            _ => Err(io::Error::last_os_error()),
        }
    }

    pub fn process_alive(pid: u32) -> bool {
        if pid == 0 {
            return false;
        }
        // SAFETY: plain call; a null result means no such process (or no right to ask, then it exists).
        let h = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if h.is_null() {
            return io::Error::last_os_error().raw_os_error() == Some(5); // ERROR_ACCESS_DENIED: it exists
        }
        let mut code = 0u32;
        // SAFETY: a valid process handle.
        let ok = unsafe { GetExitCodeProcess(h, &mut code) } != 0;
        // SAFETY: the handle OpenProcess gave, closed once.
        unsafe { CloseHandle(h) };
        ok && code == STILL_ACTIVE as u32
    }

    pub fn nofollow(options: &mut OpenOptions, _mode: u32) -> &mut OpenOptions {
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
    }

    pub fn private_owner_ok(_meta: &Metadata) -> bool {
        true
    }

    pub fn mode_of(meta: &Metadata) -> u32 {
        if meta.is_dir() {
            0o700
        } else {
            0o600
        }
    }

    pub fn set_mode(_path: &std::path::Path, _mode: u32) -> io::Result<()> {
        Ok(())
    }

    pub fn set_file_mode(_file: &File, _mode: u32) -> io::Result<()> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::simplify_verbatim as s;

    #[test]
    fn verbatim_paths_are_simplified_only_when_the_plain_path_reads_the_same() {
        assert_eq!(s(r"\\?\C:\Users\u\p").as_deref(), Some(r"C:\Users\u\p"));
        assert_eq!(s(r"\\?\c:\").as_deref(), Some(r"c:\"));
        assert_eq!(s(r"\\?\UNC\srv\share\a").as_deref(), Some(r"\\srv\share\a"));
        for keep in [
            r"\\?\Volume{0b1d}\a",
            r"\\?\C:",
            r"\\?\C:\a\CON",
            r"\\?\C:\a\nul.txt",
            r"\\?\C:\a\com1",
            r"\\?\C:\a\LPT²",
            r"\\?\C:\a\dot.",
            r"\\?\C:\a\space ",
            r"\\?\C:\a\..\b",
            r"\\?\C:\a/b",
        ] {
            assert_eq!(s(keep), None, "{keep}");
        }
        assert_eq!(
            s(r"\\?\C:\a\console\com10").as_deref(),
            Some(r"C:\a\console\com10")
        );
        let long = format!(r"\\?\C:\{}", "a".repeat(260));
        assert_eq!(s(&long), None);
    }
}

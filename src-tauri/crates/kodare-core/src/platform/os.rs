//! The core crate's other system calls, per platform (TASK-000132): advisory locks, a process's liveness, the owner
//! and permission checks of Kodare's private files, and opening a file without following a link.
//!
//! Unix: `flock(2)`, `kill(pid, 0)`, `geteuid` and the mode bits — the calls the callers made before, moved here.
//! Windows:
//! - a file lock is `LockFileEx` on one byte far past the end of the file (offset 2^63), not on its contents: Windows
//!   locks are mandatory for the bytes they cover, and other processes must still read the holder record in the lock
//!   file. A directory cannot be locked: [`lock_dir`] takes a named mutex for the directory's identity (volume serial
//!   and file ID) instead, released by the thread that took it or when its process ends;
//! - liveness is `OpenProcess` + `GetExitCodeProcess`;
//! - owner and mode checks pass: Kodare's private folders are under the user's own profile (`%LOCALAPPDATA%`), which
//!   its ACL keeps private ([`private_owner_ok`] says so for every file);
//! - a process group (killed as one with `kill(-pgid, …)`) is a job object, [`ProcessTree`]: its processes, and every
//!   process they start, end together, at a kill or when the last handle to the job closes (Kodare's end too).

use std::fs::{File, Metadata, OpenOptions};
use std::io;

use super::sys::BorrowedFd;

/// Takes a lock on `file` without waiting: `Ok(false)` when another holder has a conflicting one.
pub fn try_lock(file: &File, exclusive: bool) -> io::Result<bool> {
    imp::try_lock(file, exclusive)
}

/// Releases this file's lock (all copies of the handle at once).
pub fn unlock(file: &File) {
    imp::unlock(file)
}

/// An exclusive lock on a directory, held while it lives.
#[must_use]
pub struct DirLock<'a>(#[allow(dead_code)] imp::DirLock<'a>);

/// Takes the exclusive lock on directory `dir`, waiting for another holder to release it.
pub fn lock_dir(dir: BorrowedFd<'_>) -> io::Result<DirLock<'_>> {
    imp::lock_dir(dir).map(DirLock)
}

/// Whether process `pid` still runs (also when it belongs to another user).
pub fn process_alive(pid: u32) -> bool {
    imp::process_alive(pid)
}

/// Options for a private file that is never opened through a link: a link at the name makes the open fail (Unix,
/// `O_NOFOLLOW`) or opens the link itself, which a caller's `metadata().is_file()` check then refuses (Windows).
/// `mode` is the file's permission bits where it is created (Unix).
pub fn nofollow(options: &mut OpenOptions, mode: u32) -> &mut OpenOptions {
    imp::nofollow(options, mode)
}

/// Whether `meta` (of a file or folder Kodare keeps private) belongs to this user. Always on Windows.
pub fn private_owner_ok(meta: &Metadata) -> bool {
    imp::private_owner_ok(meta)
}

/// The permission bits of `meta` (`0o600` …); on Windows `0o600` for a file and `0o700` for a folder (private).
pub fn mode_of(meta: &Metadata) -> u32 {
    imp::mode_of(meta)
}

/// Sets the permission bits of `path` (Unix); nothing on Windows.
pub fn set_mode(path: impl AsRef<std::path::Path>, mode: u32) -> io::Result<()> {
    imp::set_mode(path.as_ref(), mode)
}

/// Sets the permission bits of an open file (Unix); nothing on Windows.
pub fn set_file_mode(file: &File, mode: u32) -> io::Result<()> {
    imp::set_file_mode(file, mode)
}

/// The (device, inode) of `p` itself, a link not followed: the file's identity on its volume (Windows: the volume's
/// serial number and the file ID, which `std::fs::Metadata` does not give there).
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

/// `std::fs::canonicalize`, with Windows' `\\?\` form simplified ([`simplify_verbatim`]): everything else in Kodare
/// joins `/`-separated values onto its paths, compares them with paths the user typed, and shows them, none of which
/// works with a verbatim path (`\\?\C:\p` joined with `a/b` is one name `a/b`).
pub fn canonicalize(path: impl AsRef<std::path::Path>) -> io::Result<std::path::PathBuf> {
    let c = std::fs::canonicalize(path)?;
    #[cfg(windows)]
    let c = simplify_verbatim(c.as_os_str().to_str().unwrap_or_default())
        .map_or(c, std::path::PathBuf::from);
    Ok(c)
}

/// [`canonicalize`] as a method, where a chain reads better (`path.parent()?.canonical()`).
pub trait Canonical {
    /// [`canonicalize`] of this path.
    fn canonical(&self) -> io::Result<std::path::PathBuf>;
}

impl Canonical for std::path::Path {
    fn canonical(&self) -> io::Result<std::path::PathBuf> {
        canonicalize(self)
    }
}

/// A verbatim Windows path (`\\?\C:\a\b`, `\\?\UNC\server\share\a`) as the plain path that names the same file
/// (`C:\a\b`, `\\server\share\a`), or None when there is none: it is not one of those forms, or a plain path would
/// read differently (a name Windows reserves such as `CON` or `nul.txt`, a name ending in `.` or a space, a `/`, a
/// `.` or `..` name, or 260 characters or more). The logic of the `dunce` crate. Pure text: tested on every platform.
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

/// Whether Win32 reads `name` (one path component) as a device rather than a file: `CON`, `PRN`, `AUX`, `NUL`,
/// `CONIN$`, `CONOUT$`, `COM1`–`COM9`, `LPT1`–`LPT9` (also `COM0`/`LPT0` and the superscript digits), with any
/// extension and trailing spaces (`nul.txt`, `CON .md`), in any case. Pure text: tested on every platform.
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

/// Removes the symbolic link `link` itself — for tests (Windows removes a directory link as a directory).
#[doc(hidden)]
pub fn remove_symlink(link: impl AsRef<std::path::Path>) -> io::Result<()> {
    let link = link.as_ref();
    #[cfg(windows)]
    if std::fs::remove_dir(link).is_ok() {
        return Ok(());
    }
    std::fs::remove_file(link)
}

/// Makes `link` a symbolic link to `target` — for tests (Windows: a directory link when `target`, resolved from the
/// link's folder, is a directory, else a file link; creating one needs the privilege a GitHub runner's admin has, or
/// Developer Mode). Windows resolves a link's text only with `\` between names, so a `/` in `target` (as the tests
/// write relative targets, `store/real`) is stored as `\`.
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

/// The bytes free for this user on the volume of folder `dir` (`GetDiskFreeSpaceExW`: quotas count, as `f_bavail`
/// does on Unix, where the app asks `statvfs` itself).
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

/// Whether `path` itself (a link not followed) is owned by the user this process runs as — on Windows its owner SID is
/// the process's user, or the Administrators group while this process is a member (elevated), as Git's own check of a
/// repository's owner accepts (`is_path_owned_by_current_sid`). False when it cannot be read.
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
        // SAFETY: as above.
        if len > 0
            && unsafe {
                GetTokenInformation(token, TokenUser, buf.as_mut_ptr().cast(), len, &mut len)
            } != 0
        {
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
        mine = unsafe { CheckTokenMembership(std::ptr::null_mut(), owner, &mut member) } != 0
            && member != 0;
    }
    // SAFETY: the descriptor GetSecurityInfo allocated.
    unsafe { LocalFree(descriptor) };
    mine
}

/// `std::os::unix::fs::OpenOptionsExt` on every platform (TASK-000132), for the files Kodare opens with a mode and
/// `O_*` flags of [`super::sys`]: on Unix the standard trait's own calls, unchanged. On Windows `mode` does nothing
/// (Kodare's private files are under the user's profile, which its ACL keeps private) and of the flags only
/// `O_NOFOLLOW` means something: `FILE_FLAG_OPEN_REPARSE_POINT`, so a link at the name is opened itself, never followed
/// (the callers' `metadata().is_file()` checks then refuse it where they read; a create with `create_new` fails at a
/// link as at any file). `O_NONBLOCK` (no FIFO can stand in a Windows folder), `O_CLOEXEC` (std's handles are not
/// inherited) and the rest are ignored.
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

/// `std::os::unix::fs::DirBuilderExt` on every platform: the standard call on Unix; nothing on Windows (as
/// [`OpenOptionsExt::mode`]).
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

/// The Windows stand-in for a process group (TASK-000132): a job object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`.
/// A process added with [`ProcessTree::add`] and every process it starts afterwards (they join their parent's job)
/// end at [`ProcessTree::kill`], or when the tree is dropped — also when Kodare itself ends, however it ends (the
/// system closes its handles), as `PR_SET_PDEATHSIG` ends a child on Linux.
///
/// One difference from a group: a process is added once it runs (std starts it, then hands over its id), so what it
/// started in the first microseconds before that is not in the job. A process started with
/// `CREATE_BREAKAWAY_FROM_JOB` leaves it only where the job allows that, which this one does not.
#[cfg(windows)]
pub struct ProcessTree {
    job: std::os::windows::io::OwnedHandle,
}

#[cfg(windows)]
impl ProcessTree {
    /// A new, empty job that kills its processes when its last handle closes.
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

    /// Puts process `pid` (and what it starts from now on) into the job.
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

    /// Ends every process in the job at once (exit code 1), as `SIGKILL` to a group.
    pub fn kill(&self) {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::System::JobObjects::TerminateJobObject;
        // SAFETY: a valid job handle.
        unsafe { TerminateJobObject(self.job.as_raw_handle(), 1) };
    }
}

#[cfg(unix)]
mod imp {
    use super::super::sys::BorrowedFd;
    use std::fs::{File, Metadata, OpenOptions};
    use std::io;
    use std::os::fd::AsRawFd;
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};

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

    pub fn lock_dir(dir: BorrowedFd<'_>) -> io::Result<DirLock<'_>> {
        loop {
            // SAFETY: the descriptor is open for the borrow.
            if unsafe { libc::flock(dir.as_raw_fd(), libc::LOCK_EX) } == 0 {
                return Ok(DirLock(dir));
            }
            let e = io::Error::last_os_error();
            if e.raw_os_error() != Some(libc::EINTR) {
                return Err(e);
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
    use windows_sys::Win32::Foundation::{
        CloseHandle, ERROR_LOCK_VIOLATION, STILL_ACTIVE, WAIT_ABANDONED, WAIT_OBJECT_0,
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

    /// The byte the lock covers: far past any real end of file, so the file's contents stay readable.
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

    pub fn lock_dir(dir: BorrowedFd<'_>) -> io::Result<DirLock<'_>> {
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
        // SAFETY: a valid mutex handle.
        match unsafe { WaitForSingleObject(mutex.as_raw_handle(), INFINITE) } {
            // Abandoned: its last holder ended without releasing it; the lock is ours now.
            WAIT_OBJECT_0 | WAIT_ABANDONED => Ok(DirLock {
                mutex,
                _dir: std::marker::PhantomData,
            }),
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
        // SAFETY: a valid process handle, closed once below.
        let ok = unsafe { GetExitCodeProcess(h, &mut code) } != 0;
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
            r"C:\plain",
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
        for name in [
            "CON",
            "con.txt",
            "Nul",
            "aux.tar.gz",
            "COM1",
            "lpt9.log",
            "COM¹",
            "CON .md",
        ] {
            assert!(super::reserved_name(name), "{name}");
        }
        for name in ["CONSOLE", "com10", "nully", "LPT", "a.con", "kodare"] {
            assert!(!super::reserved_name(name), "{name}");
        }
        let long = format!(r"\\?\C:\{}", "a".repeat(260));
        assert_eq!(s(&long), None);
    }
}

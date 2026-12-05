//! Opening paths beneath a root directory descriptor (REQ-SEC-01, REQ-SEC-02, J16, D-146; in the core crate's platform
//! seam since TASK-000063, reached as `crate::fs::beneath`).
//!
//! The guard ([`crate::fs::guard`]) checks a path and names its canonical location; this module is what then reaches it.
//! Every open is made relative to a descriptor of the canonical root, and every resolution is confined to it:
//!
//! - **`openat2(2)`** with `RESOLVE_BENEATH | RESOLVE_NO_MAGICLINKS` where the kernel offers it (Linux 5.6+, not
//!   blocked by a seccomp filter): the kernel refuses (`EXDEV`) any step that would leave the root — `..` above it,
//!   an absolute path or an absolute link — and `/proc` magic links. Links that stay inside the root are followed, as
//!   the guard always allowed.
//! - **Fallback, the component walk**, where `openat2` is missing: each component is opened with
//!   `openat(dir, name, O_PATH | O_NOFOLLOW)` from the directory descriptor before it, a link is read from its own
//!   descriptor and its (relative) target resolved the same way (at most 40 links), `..` returns to the descriptor it
//!   came from and never above the root, an absolute link is refused with `EXDEV`. The same guarantee as `openat2`, by
//!   construction rather than by a path-string check; which one runs is detected once ([`resolver`]) and logged, and
//!   the tests run both.
//!
//! A directory swapped for a link between the guard's check and the open therefore cannot carry an operation out of
//! the root: the open fails (`EXDEV`, or `ELOOP` where the last component must not be a link). Operations on a name
//! (create, mkdir, rename, unlink, symlink) take the descriptor of the name's directory opened beneath the root
//! ([`parent`]) and use the `*at` calls on it, so the directory they act in is the one that was resolved.

use std::cell::Cell;
use std::ffi::{CStr, CString, OsStr, OsString};
use std::fs::File;
use std::io;
use std::os::fd::{AsFd, AsRawFd, BorrowedFd, FromRawFd, IntoRawFd, OwnedFd};
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::path::{Component, Path};
use std::sync::OnceLock;

/// How paths beneath a root are resolved.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Resolver {
    /// The kernel's `openat2(RESOLVE_BENEATH | RESOLVE_NO_MAGICLINKS)`.
    Openat2,
    /// The component walk (no `openat2`): the same guarantee, enforced here.
    Walk,
}

/// The "resolve only" open flag: Linux's `O_PATH`; on macOS a flag of Kodare's own that the walk turns into an open
/// by the entry's type (`beneath_macos`). Callers pass it wherever they mean `O_PATH`.
#[cfg(target_os = "linux")]
pub const O_PATH: libc::c_int = libc::O_PATH;
#[cfg(target_os = "macos")]
pub use super::beneath_macos::O_PATH;

/// Links followed while resolving one path (the kernel's own limit is 40).
const MAX_LINK_HOPS: u32 = 40;
/// `openat2` answers `EAGAIN` when a rename raced a `..` step; it is retried this many times.
#[cfg(target_os = "linux")]
const MAX_EAGAIN: u32 = 16;

static DETECTED: OnceLock<Resolver> = OnceLock::new();

thread_local! {
    static FORCED: Cell<Option<Resolver>> = const { Cell::new(None) };
}

/// The resolver in use: `openat2` when the probe succeeded at the first use, else the walk (logged once, with the
/// reason). A test may force either for its own thread with [`with_resolver`].
pub fn resolver() -> Resolver {
    if let Some(forced) = FORCED.with(Cell::get) {
        return forced;
    }
    *DETECTED.get_or_init(|| {
        // Debug builds only: `KODARE_FS_RESOLVER=walk cargo test` runs every suite with the fallback.
        #[cfg(debug_assertions)]
        if std::env::var_os("KODARE_FS_RESOLVER").is_some_and(|v| v == "walk") {
            return Resolver::Walk;
        }
        let (resolver, why) = detect(probe_openat2);
        // macOS has no openat2: the walk is its resolver, not a fallback worth a line.
        if let Some(why) = why.filter(|_| cfg!(target_os = "linux")) {
            eprintln!(
                "kodare: openat2(RESOLVE_BENEATH) is not available ({why}); paths inside a project are resolved \
                 component by component with O_NOFOLLOW instead (the same confinement to the root)"
            );
        }
        resolver
    })
}

/// Runs `f` with `resolver` forced on this thread (tests: both resolvers must behave the same).
#[doc(hidden)]
pub fn with_resolver<T>(resolver: Resolver, f: impl FnOnce() -> T) -> T {
    struct Reset(Option<Resolver>);
    impl Drop for Reset {
        fn drop(&mut self) {
            FORCED.with(|c| c.set(self.0));
        }
    }
    let _reset = Reset(FORCED.with(|c| c.replace(Some(resolver))));
    f()
}

/// The resolver a probe's result selects: any error (`ENOSYS` on a kernel before 5.6, `EPERM` or `ENOSYS` from a
/// seccomp filter, `EINVAL` for unknown flags) selects the walk, with the error as the reason.
pub fn detect(probe: impl FnOnce() -> io::Result<()>) -> (Resolver, Option<io::Error>) {
    match probe() {
        Ok(()) => (Resolver::Openat2, None),
        Err(e) => (Resolver::Walk, Some(e)),
    }
}

/// Opens `/` and then `.` beneath it with the flags the module uses.
#[cfg(target_os = "linux")]
fn probe_openat2() -> io::Result<()> {
    let root = open_path(Path::new("/"), O_PATH | libc::O_DIRECTORY)?;
    openat2(root.as_fd(), c".", O_PATH | libc::O_DIRECTORY, 0).map(drop)
}

/// macOS has no `openat2`.
#[cfg(target_os = "macos")]
fn probe_openat2() -> io::Result<()> {
    Err(io::Error::from_raw_os_error(libc::ENOSYS))
}

/// The error for a resolution that would leave the root.
fn escape() -> io::Error {
    io::Error::from_raw_os_error(libc::EXDEV)
}

/// Whether `e` is the refusal of a resolution leaving the root.
pub fn is_escape(e: &io::Error) -> bool {
    e.raw_os_error() == Some(libc::EXDEV)
}

/// The `cwd` pseudo-descriptor, for the absolute side of a rename that leaves the root on purpose (the trash).
pub fn cwd() -> BorrowedFd<'static> {
    // SAFETY: AT_FDCWD is the kernel's name for the working directory, valid for the whole process; it is never
    // closed (a BorrowedFd does not close).
    unsafe { BorrowedFd::borrow_raw(libc::AT_FDCWD) }
}

fn cstr(name: &OsStr) -> io::Result<CString> {
    CString::new(name.as_bytes()).map_err(|_| io::Error::from_raw_os_error(libc::EINVAL))
}

fn check(rc: libc::c_int) -> io::Result<libc::c_int> {
    if rc < 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(rc)
    }
}

/// Opens an absolute or working-directory path as it is (the root itself, a dropped item's folder).
pub fn open_path(path: &Path, flags: libc::c_int) -> io::Result<OwnedFd> {
    let c = cstr(path.as_os_str())?;
    #[cfg(target_os = "macos")]
    if flags & O_PATH != 0 {
        return super::beneath_macos::open_path_like(libc::AT_FDCWD, &c, flags);
    }
    // SAFETY: a valid NUL-terminated path; the result is a new descriptor we own.
    let fd = check(unsafe { libc::open(c.as_ptr(), flags | libc::O_CLOEXEC) })?;
    // SAFETY: `fd` was just returned by open(2) and is owned by nobody else.
    Ok(unsafe { OwnedFd::from_raw_fd(fd) })
}

fn openat(
    dir: BorrowedFd,
    name: &CStr,
    flags: libc::c_int,
    mode: libc::mode_t,
) -> io::Result<OwnedFd> {
    #[cfg(target_os = "macos")]
    if flags & O_PATH != 0 {
        return super::beneath_macos::open_path_like(dir.as_raw_fd(), name, flags);
    }
    loop {
        // SAFETY: valid descriptor and NUL-terminated name; mode is read only with O_CREAT / O_TMPFILE.
        let rc = unsafe {
            libc::openat(
                dir.as_raw_fd(),
                name.as_ptr(),
                flags | libc::O_CLOEXEC,
                libc::c_uint::from(mode),
            )
        };
        match check(rc) {
            // SAFETY: a new descriptor owned by nobody else.
            Ok(fd) => return Ok(unsafe { OwnedFd::from_raw_fd(fd) }),
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }
}

#[cfg(target_os = "linux")]
fn creates(flags: libc::c_int) -> bool {
    flags & libc::O_CREAT != 0 || flags & libc::O_TMPFILE == libc::O_TMPFILE
}

/// macOS has no `O_TMPFILE`.
#[cfg(target_os = "macos")]
fn creates(flags: libc::c_int) -> bool {
    flags & libc::O_CREAT != 0
}

/// macOS has no `openat2` ([`resolver`] never selects it there; a test forcing it gets `ENOSYS`).
#[cfg(target_os = "macos")]
fn openat2(_: BorrowedFd, _: &CStr, _: libc::c_int, _: libc::mode_t) -> io::Result<OwnedFd> {
    Err(io::Error::from_raw_os_error(libc::ENOSYS))
}

#[cfg(target_os = "linux")]
fn openat2(
    dir: BorrowedFd,
    path: &CStr,
    flags: libc::c_int,
    mode: libc::mode_t,
) -> io::Result<OwnedFd> {
    // SAFETY: open_how is plain data; all-zero is its documented "nothing set".
    let mut how: libc::open_how = unsafe { std::mem::zeroed() };
    how.flags = (flags | libc::O_CLOEXEC) as u64;
    // openat2 refuses a mode without O_CREAT / O_TMPFILE.
    how.mode = if creates(flags) { u64::from(mode) } else { 0 };
    how.resolve = libc::RESOLVE_BENEATH | libc::RESOLVE_NO_MAGICLINKS;
    let mut again = 0;
    loop {
        // SAFETY: valid descriptor, NUL-terminated path, `how` lives across the call and its size is passed.
        let rc = unsafe {
            libc::syscall(
                libc::SYS_openat2,
                dir.as_raw_fd(),
                path.as_ptr(),
                &how as *const libc::open_how,
                std::mem::size_of::<libc::open_how>(),
            )
        };
        if rc >= 0 {
            // SAFETY: a new descriptor owned by nobody else.
            return Ok(unsafe { OwnedFd::from_raw_fd(rc as libc::c_int) });
        }
        let e = io::Error::last_os_error();
        match e.raw_os_error() {
            Some(libc::EINTR) => continue,
            Some(libc::EAGAIN) if again < MAX_EAGAIN => again += 1,
            _ => return Err(e),
        }
    }
}

/// The names of `rel` in order; an absolute path (or a prefix) is an escape.
fn names(rel: &Path) -> io::Result<Vec<OsString>> {
    rel.components()
        .map(|c| match c {
            Component::Normal(n) => Ok(n.to_owned()),
            Component::CurDir => Ok(OsString::from(".")),
            Component::ParentDir => Ok(OsString::from("..")),
            Component::RootDir | Component::Prefix(_) => Err(escape()),
        })
        .collect()
}

/// Opens `rel` (relative) beneath directory `root` with open(2) `flags` and `mode`, never leaving `root`. With
/// `O_NOFOLLOW` a link at the last component is not followed (with `O_PATH` it is opened itself); links before it,
/// and at it without `O_NOFOLLOW`, are followed while they stay inside `root`.
pub fn open_at(
    root: BorrowedFd,
    rel: &Path,
    flags: libc::c_int,
    mode: libc::mode_t,
) -> io::Result<OwnedFd> {
    match resolver() {
        Resolver::Openat2 => {
            if rel.is_absolute() {
                return Err(escape());
            }
            let path = if rel.as_os_str().is_empty() {
                c".".to_owned()
            } else {
                cstr(rel.as_os_str())?
            };
            openat2(root, &path, flags, mode)
        }
        Resolver::Walk => walk(root, rel, flags, mode),
    }
}

/// The fallback: resolves `rel` one component at a time from `root`, holding a descriptor for every directory
/// entered (so `..` returns to where it came from and cannot climb above `root`).
fn walk(
    root: BorrowedFd,
    rel: &Path,
    flags: libc::c_int,
    mode: libc::mode_t,
) -> io::Result<OwnedFd> {
    let mut todo: std::collections::VecDeque<OsString> = names(rel)?.into();
    let mut stack: Vec<OwnedFd> = Vec::new();
    let mut hops = 0u32;
    let nofollow = flags & libc::O_NOFOLLOW != 0;
    loop {
        let cur = stack.last().map_or(root, AsFd::as_fd);
        let Some(name) = todo.pop_front() else {
            // Resolved to a directory already held (`""`, `a/..`).
            return openat(cur, c".", flags & !libc::O_NOFOLLOW, mode);
        };
        if name == "." {
            continue;
        }
        if name == ".." {
            if stack.pop().is_none() {
                return Err(escape());
            }
            continue;
        }
        let last = todo.is_empty();
        let c = cstr(&name)?;
        let entry = match openat(cur, &c, O_PATH | libc::O_NOFOLLOW, 0) {
            Ok(fd) => fd,
            Err(e) if last && e.kind() == io::ErrorKind::NotFound && creates(flags) => {
                // Created here, never through a link: one that appears meanwhile fails the call (EEXIST/ELOOP).
                return openat(cur, &c, flags | libc::O_NOFOLLOW, mode);
            }
            Err(e) => return Err(e),
        };
        // `O_CREAT | O_EXCL` fails on anything at the name, a link included (never followed), as open(2) does.
        if last && flags & (libc::O_CREAT | libc::O_EXCL) == libc::O_CREAT | libc::O_EXCL {
            return Err(io::Error::from_raw_os_error(libc::EEXIST));
        }
        let st = fstat(entry.as_fd())?;
        let kind = st.st_mode & libc::S_IFMT;
        if kind == libc::S_IFLNK && !(last && nofollow) {
            hops += 1;
            if hops > MAX_LINK_HOPS {
                return Err(io::Error::from_raw_os_error(libc::ELOOP));
            }
            // Read from the link's own descriptor: the link that was looked at, not one swapped in since.
            let target = readlink_at(entry.as_fd(), OsStr::new(""))?;
            if target.as_os_str().is_empty() {
                return Err(io::Error::from_raw_os_error(libc::ENOENT));
            }
            let mut next: std::collections::VecDeque<OsString> = names(&target)?.into();
            next.extend(todo);
            todo = next;
            continue;
        }
        if !last {
            if kind != libc::S_IFDIR {
                return Err(io::Error::from_raw_os_error(libc::ENOTDIR));
            }
            stack.push(entry);
            continue;
        }
        if flags & O_PATH != 0 && (nofollow || kind != libc::S_IFLNK) {
            // `entry` is already this open (O_PATH, not following); recheck O_DIRECTORY on it.
            if flags & libc::O_DIRECTORY != 0 && kind != libc::S_IFDIR {
                return Err(io::Error::from_raw_os_error(libc::ENOTDIR));
            }
            return Ok(entry);
        }
        match openat(cur, &c, flags | libc::O_NOFOLLOW, mode) {
            // Swapped for a link since it was looked at: look again (it counts as a link followed).
            Err(e)
                if !nofollow && e.raw_os_error() == Some(libc::ELOOP) && hops < MAX_LINK_HOPS =>
            {
                hops += 1;
                todo.push_front(name);
            }
            result => return result,
        }
    }
}

/// `fstat` of an open descriptor (also an `O_PATH` one).
pub fn fstat(fd: BorrowedFd) -> io::Result<libc::stat> {
    // SAFETY: plain data; filled by fstat.
    let mut st: libc::stat = unsafe { std::mem::zeroed() };
    // SAFETY: valid descriptor and a valid out pointer.
    check(unsafe { libc::fstat(fd.as_raw_fd(), &mut st) })?;
    Ok(st)
}

/// `lstat` of `name` in directory `dir` (a link is described itself).
pub fn lstat_at(dir: BorrowedFd, name: &OsStr) -> io::Result<libc::stat> {
    let c = cstr(name)?;
    // SAFETY: plain data; filled by fstatat.
    let mut st: libc::stat = unsafe { std::mem::zeroed() };
    // SAFETY: valid descriptor, NUL-terminated name, valid out pointer.
    check(unsafe {
        libc::fstatat(
            dir.as_raw_fd(),
            c.as_ptr(),
            &mut st,
            libc::AT_SYMLINK_NOFOLLOW,
        )
    })?;
    Ok(st)
}

/// `rel` of `path`: `path` itself when relative, else its part below `root` (an absolute path elsewhere is an escape).
fn rel_of<'a>(root: &Path, path: &'a Path) -> io::Result<&'a Path> {
    if path.is_absolute() {
        path.strip_prefix(root).map_err(|_| escape())
    } else {
        Ok(path)
    }
}

/// A descriptor of the canonical `root` (a directory, `O_PATH`).
pub fn open_root(root: &Path) -> io::Result<OwnedFd> {
    open_path(root, O_PATH | libc::O_DIRECTORY)
}

/// Opens `path` — relative to `root`, or absolute below it (the guard's canonical result) — beneath `root`.
pub fn open(
    root: &Path,
    path: &Path,
    flags: libc::c_int,
    mode: libc::mode_t,
) -> io::Result<OwnedFd> {
    let rel = rel_of(root, path)?;
    let root_fd = open_root(root)?;
    open_at(root_fd.as_fd(), rel, flags, mode)
}

/// [`open`] as a [`File`].
pub fn open_file(root: &Path, path: &Path, flags: libc::c_int) -> io::Result<File> {
    open(root, path, flags, 0).map(File::from)
}

/// A directory beneath `root` (`O_PATH`, usable for the `*at` calls).
pub fn open_dir(root: &Path, path: &Path) -> io::Result<OwnedFd> {
    open(root, path, O_PATH | libc::O_DIRECTORY, 0)
}

/// The directory of an entry, opened beneath the root, and the entry's name in it.
#[derive(Debug)]
pub struct Parent {
    pub dir: OwnedFd,
    pub name: OsString,
}

/// The directory holding `path` (relative to `root`, or absolute below it) opened beneath `root`, and the last
/// component's name. The last component must be a plain name (not `.` or `..`, and `path` not the root itself).
pub fn parent(root: &Path, path: &Path) -> io::Result<Parent> {
    let rel = rel_of(root, path)?;
    let Some(Component::Normal(name)) = rel.components().next_back() else {
        return Err(io::Error::from_raw_os_error(libc::EINVAL));
    };
    let dir = open_dir(root, rel.parent().unwrap_or(Path::new("")))?;
    Ok(Parent {
        dir,
        name: name.to_owned(),
    })
}

/// Opens `name` in `dir` without following a link there (a child of a directory already held).
pub fn open_child(dir: BorrowedFd, name: &OsStr, flags: libc::c_int) -> io::Result<OwnedFd> {
    openat(dir, &cstr(name)?, flags | libc::O_NOFOLLOW, 0)
}

/// Creates file `name` in `dir` exclusively (never through a link), with `flags` (e.g. `O_WRONLY`) and `mode` (the
/// umask applies).
pub fn create_new(
    dir: BorrowedFd,
    name: &OsStr,
    flags: libc::c_int,
    mode: libc::mode_t,
) -> io::Result<File> {
    openat(
        dir,
        &cstr(name)?,
        flags | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW,
        mode,
    )
    .map(File::from)
}

/// `mkdirat(dir, name, mode)`.
pub fn mkdir_at(dir: BorrowedFd, name: &OsStr, mode: libc::mode_t) -> io::Result<()> {
    let c = cstr(name)?;
    // SAFETY: valid descriptor and NUL-terminated name.
    check(unsafe { libc::mkdirat(dir.as_raw_fd(), c.as_ptr(), mode) }).map(drop)
}

/// Renames `from` in `from_dir` to `to` in `to_dir`; `noreplace` never replaces an existing `to`
/// (`RENAME_NOREPLACE`; `EINVAL` where the file system lacks it). `to` may be absolute with [`cwd`].
pub fn rename_at(
    from_dir: BorrowedFd,
    from: &OsStr,
    to_dir: BorrowedFd,
    to: &OsStr,
    noreplace: bool,
) -> io::Result<()> {
    let (from, to) = (cstr(from)?, cstr(to)?);
    #[cfg(target_os = "macos")]
    return super::beneath_macos::rename(from_dir, &from, to_dir, &to, noreplace);
    #[cfg(target_os = "linux")]
    let flags = if noreplace { libc::RENAME_NOREPLACE } else { 0 };
    #[cfg(target_os = "linux")]
    // SAFETY: valid descriptors and NUL-terminated names.
    check(unsafe {
        libc::renameat2(
            from_dir.as_raw_fd(),
            from.as_ptr(),
            to_dir.as_raw_fd(),
            to.as_ptr(),
            flags,
        )
    })
    .map(drop)
}

/// Makes `to` in `to_dir` a hard link to `from` in `from_dir` (`linkat` without `AT_SYMLINK_FOLLOW`: a link at
/// `from` is linked itself). Never replaces: an existing `to` — a file, a folder, also a dangling link — is `EEXIST`.
/// A file system without hard links answers `EPERM`, `EOPNOTSUPP` or `ENOSYS`.
pub fn link_at(
    from_dir: BorrowedFd,
    from: &OsStr,
    to_dir: BorrowedFd,
    to: &OsStr,
) -> io::Result<()> {
    let (from, to) = (cstr(from)?, cstr(to)?);
    // SAFETY: valid descriptors and NUL-terminated names.
    check(unsafe {
        libc::linkat(
            from_dir.as_raw_fd(),
            from.as_ptr(),
            to_dir.as_raw_fd(),
            to.as_ptr(),
            0,
        )
    })
    .map(drop)
}

/// Removes file (or link) `name` in `dir`.
pub fn unlink_at(dir: BorrowedFd, name: &OsStr) -> io::Result<()> {
    remove_at(dir, name, false)
}

/// Removes `name` in `dir`: an empty directory when `is_dir`, else a file or link.
pub fn remove_at(dir: BorrowedFd, name: &OsStr, is_dir: bool) -> io::Result<()> {
    let c = cstr(name)?;
    let flags = if is_dir { libc::AT_REMOVEDIR } else { 0 };
    // SAFETY: valid descriptor and NUL-terminated name.
    check(unsafe { libc::unlinkat(dir.as_raw_fd(), c.as_ptr(), flags) }).map(drop)
}

/// Creates directory `path` (relative to `root`, or absolute below it) in its directory opened beneath `root`.
pub fn mkdir(root: &Path, path: &Path, mode: libc::mode_t) -> io::Result<()> {
    let p = parent(root, path)?;
    mkdir_at(p.dir.as_fd(), &p.name, mode)
}

/// Removes `path` (an empty directory when `is_dir`) in its directory opened beneath `root`.
pub fn remove(root: &Path, path: &Path, is_dir: bool) -> io::Result<()> {
    let p = parent(root, path)?;
    remove_at(p.dir.as_fd(), &p.name, is_dir)
}

/// Creates link `name` in `dir` with the text `target`.
pub fn symlink_at(target: &Path, dir: BorrowedFd, name: &OsStr) -> io::Result<()> {
    let (t, n) = (cstr(target.as_os_str())?, cstr(name)?);
    // SAFETY: valid descriptor and NUL-terminated strings.
    check(unsafe { libc::symlinkat(t.as_ptr(), dir.as_raw_fd(), n.as_ptr()) }).map(drop)
}

/// The text of link `name` in `dir` (`""` with the link's own `O_PATH` descriptor).
pub fn readlink_at(dir: BorrowedFd, name: &OsStr) -> io::Result<std::path::PathBuf> {
    let c = cstr(name)?;
    let mut buf = vec![0u8; 256];
    loop {
        // macOS cannot read a link through `readlinkat(fd, "")`: the link's own descriptor (`O_SYMLINK`) is read.
        #[cfg(target_os = "macos")]
        let n = if name.is_empty() {
            super::beneath_macos::freadlink(dir, &mut buf)
        } else {
            // SAFETY: valid descriptor, NUL-terminated name, `buf` writable for its length.
            unsafe {
                libc::readlinkat(
                    dir.as_raw_fd(),
                    c.as_ptr(),
                    buf.as_mut_ptr().cast(),
                    buf.len(),
                )
            }
        };
        #[cfg(target_os = "linux")]
        // SAFETY: valid descriptor, NUL-terminated name, `buf` writable for its length.
        let n = unsafe {
            libc::readlinkat(
                dir.as_raw_fd(),
                c.as_ptr(),
                buf.as_mut_ptr().cast(),
                buf.len(),
            )
        };
        if n < 0 {
            return Err(io::Error::last_os_error());
        }
        let n = n as usize;
        if n < buf.len() {
            buf.truncate(n);
            return Ok(OsString::from_vec(buf).into());
        }
        if buf.len() >= 1 << 16 {
            return Err(io::Error::from_raw_os_error(libc::ENAMETOOLONG));
        }
        buf.resize(buf.len() * 2, 0);
    }
}

/// The names in directory `dir` (without `.` and `..`), in the directory's order.
pub fn list(dir: BorrowedFd) -> io::Result<Vec<OsString>> {
    let listing = entries(dir, usize::MAX, &|| false)?;
    Ok(listing.entries.into_iter().map(|e| e.name).collect())
}

/// One name read from a directory, with its type as the directory reported it.
#[derive(Debug)]
pub struct Entry {
    pub name: OsString,
    /// `S_IFDIR`, `S_IFREG`, `S_IFLNK`, … (the `S_IFMT` bits); `None` where the file system does not say (ask
    /// [`lstat_at`]).
    pub kind: Option<libc::mode_t>,
}

/// What [`entries`] read.
#[derive(Debug, Default)]
pub struct Entries {
    pub entries: Vec<Entry>,
    /// More than `max` names were there (only the first `max` are returned).
    pub more: bool,
    /// `stop` answered true (the names read so far are returned).
    pub stopped: bool,
}

/// The type bits a `d_type` stands for.
fn kind_of_dtype(d_type: u8) -> Option<libc::mode_t> {
    Some(match d_type {
        libc::DT_DIR => libc::S_IFDIR,
        libc::DT_REG => libc::S_IFREG,
        libc::DT_LNK => libc::S_IFLNK,
        libc::DT_FIFO => libc::S_IFIFO,
        libc::DT_SOCK => libc::S_IFSOCK,
        libc::DT_CHR => libc::S_IFCHR,
        libc::DT_BLK => libc::S_IFBLK,
        _ => return None,
    })
}

/// At most `max` entries of directory `dir` (a descriptor opened beneath the root; without `.` and `..`), in the
/// directory's order, with their types. `stop` is polled every 1024 names (cancellation of a long listing).
pub fn entries(dir: BorrowedFd, max: usize, stop: &dyn Fn() -> bool) -> io::Result<Entries> {
    let fd = openat(dir, c".", libc::O_RDONLY | libc::O_DIRECTORY, 0)?.into_raw_fd();
    // SAFETY: fdopendir takes over `fd` on success (released below by closedir).
    let stream = unsafe { libc::fdopendir(fd) };
    if stream.is_null() {
        let e = io::Error::last_os_error();
        // SAFETY: `fd` is ours and still open (fdopendir failed).
        unsafe { libc::close(fd) };
        return Err(e);
    }
    let mut out = Entries::default();
    let mut read = 0usize;
    let result = loop {
        if read % 1024 == 1023 && stop() {
            out.stopped = true;
            break Ok(());
        }
        // readdir signals the end and errors both with NULL; errno tells them apart.
        // SAFETY: errno location of this thread.
        #[cfg(target_os = "linux")]
        unsafe {
            *libc::__errno_location() = 0
        };
        #[cfg(target_os = "macos")]
        // SAFETY: as above (`__error` is macOS's errno location).
        unsafe {
            *super::beneath_macos::errno() = 0
        };
        // SAFETY: `stream` is a valid open directory stream.
        let item = unsafe { libc::readdir(stream) };
        if item.is_null() {
            let e = io::Error::last_os_error();
            break if e.raw_os_error() == Some(0) {
                Ok(())
            } else {
                Err(e)
            };
        }
        read += 1;
        // SAFETY: d_name is NUL-terminated inside the entry readdir returned.
        let name = unsafe { CStr::from_ptr((*item).d_name.as_ptr()) }.to_bytes();
        if name == b"." || name == b".." {
            continue;
        }
        if out.entries.len() == max {
            out.more = true;
            break Ok(());
        }
        out.entries.push(Entry {
            name: OsString::from_vec(name.to_vec()),
            // SAFETY: the entry readdir returned stays valid until the next readdir on `stream`.
            kind: kind_of_dtype(unsafe { (*item).d_type }),
        });
    };
    // SAFETY: `stream` is open and closed exactly once (this closes the descriptor too).
    unsafe { libc::closedir(stream) };
    result.map(|()| out)
}

/// The type bits of `entry` in `dir`: as the directory reported it, else from `lstat` (a link is described itself).
pub fn kind_at(dir: BorrowedFd, entry: &Entry) -> io::Result<libc::mode_t> {
    match entry.kind {
        Some(kind) => Ok(kind),
        None => lstat_at(dir, &entry.name).map(|st| st.st_mode & libc::S_IFMT),
    }
}

/// `fsync` of directory `dir` (after a rename in it); errors are the caller's to ignore.
pub fn sync_dir(dir: BorrowedFd) -> io::Result<()> {
    File::from(openat(dir, c".", libc::O_RDONLY | libc::O_DIRECTORY, 0)?).sync_all()
}

/// `fchmod` of an open (not `O_PATH`) descriptor.
pub fn fchmod(fd: BorrowedFd, mode: libc::mode_t) -> io::Result<()> {
    // SAFETY: valid descriptor.
    check(unsafe { libc::fchmod(fd.as_raw_fd(), mode) }).map(drop)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    fn both(f: impl Fn(Resolver)) {
        for r in [Resolver::Openat2, Resolver::Walk] {
            if r == Resolver::Openat2 && detect(probe_openat2).0 != Resolver::Openat2 {
                eprintln!("openat2 unavailable here; its half of the test is skipped");
                continue;
            }
            with_resolver(r, || f(r));
        }
    }

    fn setup() -> (tempfile::TempDir, std::path::PathBuf, std::path::PathBuf) {
        let t = tempfile::tempdir().unwrap();
        let base = t.path().canonicalize().unwrap();
        let root = base.join("root");
        let out = base.join("out");
        std::fs::create_dir_all(root.join("a/b")).unwrap();
        std::fs::create_dir_all(&out).unwrap();
        std::fs::write(root.join("a/b/f.txt"), "in").unwrap();
        std::fs::write(out.join("f.txt"), "out").unwrap();
        (t, root, out)
    }

    fn read(root: &Path, rel: &str) -> io::Result<String> {
        let mut s = String::new();
        io::Read::read_to_string(
            &mut open_file(root, Path::new(rel), libc::O_RDONLY)?,
            &mut s,
        )?;
        Ok(s)
    }

    #[test]
    fn plain_paths_and_links_inside_the_root_open() {
        both(|r| {
            let (_t, root, _) = setup();
            symlink("a/b", root.join("lb")).unwrap();
            symlink("../a/b/f.txt", root.join("a/lf")).unwrap();
            assert_eq!(read(&root, "a/b/f.txt").unwrap(), "in", "{r:?}");
            assert_eq!(read(&root, "lb/f.txt").unwrap(), "in", "{r:?}");
            assert_eq!(read(&root, "a/lf").unwrap(), "in", "{r:?}");
            assert_eq!(read(&root, "a/../a/./b/f.txt").unwrap(), "in", "{r:?}");
            assert_eq!(
                read(&root, &root.join("a/b/f.txt").to_string_lossy()).unwrap(),
                "in"
            );
        });
    }

    #[test]
    fn escapes_are_refused_with_exdev() {
        both(|r| {
            let (_t, root, out) = setup();
            symlink(&out, root.join("abs")).unwrap();
            symlink("../out", root.join("rel")).unwrap();
            symlink("../../out/f.txt", root.join("a/lf")).unwrap();
            for rel in [
                "../out/f.txt",
                "a/../../out/f.txt",
                "abs/f.txt",
                "rel/f.txt",
                "a/lf",
                "/etc/passwd",
            ] {
                let e = read(&root, rel).unwrap_err();
                assert!(is_escape(&e), "{r:?} {rel}: {e}");
            }
            // An absolute path that is not below the root.
            assert!(is_escape(
                &read(&root, &out.join("f.txt").to_string_lossy()).unwrap_err()
            ));
        });
    }

    #[test]
    fn nofollow_and_creation_never_go_through_a_link() {
        both(|r| {
            let (_t, root, out) = setup();
            symlink(out.join("new.txt"), root.join("dangling")).unwrap();
            symlink("a/b/f.txt", root.join("lf")).unwrap();
            // The last component with O_NOFOLLOW: a link is refused (ELOOP), or opened itself with O_PATH.
            let e = open(&root, Path::new("lf"), libc::O_RDONLY | libc::O_NOFOLLOW, 0).unwrap_err();
            assert_eq!(e.raw_os_error(), Some(libc::ELOOP), "{r:?}");
            let fd = open(&root, Path::new("lf"), O_PATH | libc::O_NOFOLLOW, 0).unwrap();
            assert_eq!(
                fstat(fd.as_fd()).unwrap().st_mode & libc::S_IFMT,
                libc::S_IFLNK
            );
            // O_CREAT through a dangling link leading out: refused, nothing created outside.
            let e = open(
                &root,
                Path::new("dangling"),
                libc::O_WRONLY | libc::O_CREAT,
                0o644,
            )
            .unwrap_err();
            assert!(is_escape(&e), "{r:?}: {e}");
            assert!(!out.join("new.txt").exists());
            // O_CREAT | O_EXCL on a link (here a dangling one inside the root): EEXIST, its target not created
            // (PR-A-05: the walk followed it).
            symlink("a/made.txt", root.join("inside")).unwrap();
            let e = open(
                &root,
                Path::new("inside"),
                libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL,
                0o644,
            )
            .unwrap_err();
            assert_eq!(e.raw_os_error(), Some(libc::EEXIST), "{r:?}");
            assert!(!root.join("a/made.txt").exists(), "{r:?}");
            // A new file in a directory inside the root.
            open(
                &root,
                Path::new("a/new.txt"),
                libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL,
                0o644,
            )
            .unwrap();
            assert!(root.join("a/new.txt").is_file());
            std::fs::remove_file(root.join("a/new.txt")).unwrap();
        });
    }

    #[test]
    fn a_link_loop_ends_with_eloop() {
        both(|r| {
            let (_t, root, _) = setup();
            symlink("l2", root.join("l1")).unwrap();
            symlink("l1", root.join("l2")).unwrap();
            let e = read(&root, "l1").unwrap_err();
            assert_eq!(e.raw_os_error(), Some(libc::ELOOP), "{r:?}");
        });
    }

    #[test]
    fn parent_gives_the_directory_and_the_name() {
        both(|_| {
            let (_t, root, _) = setup();
            let p = parent(&root, &root.join("a/b/f.txt")).unwrap();
            assert_eq!(p.name, "f.txt");
            assert!(lstat_at(p.dir.as_fd(), &p.name).is_ok());
            mkdir_at(p.dir.as_fd(), OsStr::new("d"), 0o755).unwrap();
            rename_at(
                p.dir.as_fd(),
                OsStr::new("d"),
                p.dir.as_fd(),
                OsStr::new("f.txt"),
                true,
            )
            .unwrap_err();
            let mut names = list(p.dir.as_fd()).unwrap();
            names.sort();
            assert_eq!(names, ["d", "f.txt"]);
            assert!(parent(&root, Path::new("")).is_err());
            assert!(parent(&root, Path::new("a/..")).is_err());
        });
    }

    // AC-M3-01 (J16): a directory swapped for a link leading out between the guard's check and the open never lets
    // the open reach outside — both resolvers, many rounds against a thread swapping continuously.
    #[test]
    fn a_directory_swapped_for_a_link_never_escapes() {
        both(|r| {
            let (_t, root, out) = setup();
            std::fs::create_dir(out.join("b")).unwrap();
            std::fs::write(out.join("b/f.txt"), "out").unwrap();
            let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
            let swapper = {
                let (stop, root) = (stop.clone(), root.clone());
                std::thread::spawn(move || {
                    let (dir, aside, link) = (
                        root.join("a/b"),
                        root.join("a/b.real"),
                        root.join("a/b.link"),
                    );
                    // Relative, so the `..` steps are what must be refused.
                    let _ = symlink("../../out/b", &link);
                    while !stop.load(std::sync::atomic::Ordering::Relaxed) {
                        // b ↔ link: rename(2) swaps atomically, so b is always either the real directory or the link.
                        let _ = std::fs::rename(&dir, &aside);
                        let _ = std::fs::rename(&link, &dir);
                        let _ = std::fs::rename(&dir, &link);
                        let _ = std::fs::rename(&aside, &dir);
                    }
                })
            };
            let (mut inside, mut by_path) = (0, 0);
            for _ in 0..20_000 {
                // What a plain open of the checked path (the code before J16) reaches meanwhile: outside, at times.
                if std::fs::read_to_string(root.join("a/b/f.txt")).is_ok_and(|s| s == "out") {
                    by_path += 1;
                }
                match read(&root, "a/b/f.txt") {
                    Ok(s) => {
                        assert_eq!(s, "in", "{r:?}: read outside the root");
                        inside += 1;
                    }
                    Err(e) => assert!(
                        is_escape(&e) || e.kind() == io::ErrorKind::NotFound,
                        "{r:?}: {e}"
                    ),
                }
                // Creating through the swapped path never lands outside either.
                let _ = open(
                    &root,
                    Path::new("a/b/new.txt"),
                    libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL,
                    0o644,
                );
                assert!(
                    !out.join("b/new.txt").exists(),
                    "{r:?}: created outside the root"
                );
                let _ = std::fs::remove_file(root.join("a/b.real/new.txt"));
                let _ = std::fs::remove_file(root.join("a/b/new.txt"));
            }
            stop.store(true, std::sync::atomic::Ordering::Relaxed);
            swapper.join().unwrap();
            assert!(inside > 0, "{r:?}: never read the file inside");
            // The race was real: by path, the same reads left the root.
            assert!(by_path > 0, "{r:?}: the swap was never observed");
        });
    }

    // J16: a kernel without openat2 (ENOSYS), or a seccomp filter refusing it (EPERM), selects the walk — with the
    // reason, never silently — and the walk keeps every refusal.
    #[test]
    fn an_unsupported_kernel_selects_the_walk_with_its_reason() {
        for errno in [libc::ENOSYS, libc::EPERM, libc::EINVAL] {
            let (r, why) = detect(|| Err(io::Error::from_raw_os_error(errno)));
            assert_eq!(r, Resolver::Walk);
            assert_eq!(why.unwrap().raw_os_error(), Some(errno));
        }
        let (r, why) = detect(|| Ok(()));
        assert_eq!(r, Resolver::Openat2);
        assert!(why.is_none());
        // Forced per thread, and restored afterwards.
        let before = resolver();
        with_resolver(Resolver::Walk, || assert_eq!(resolver(), Resolver::Walk));
        assert_eq!(resolver(), before);
    }
}

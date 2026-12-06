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
//!
//! The walk and everything built on it are this file's, for every platform; the primitives it calls (`openat` of one
//! name, `fstat`, the `*at` operations, reading a directory) are `beneath_unix` (Linux, macOS) or `beneath_windows`
//! (TASK-000132: the same walk over NT handles, `NtCreateFile` relative to the directory handle before it). The
//! vocabulary — descriptor types, `O_*` flags, `S_IF*` types, error numbers — is [`super::sys`].

use std::cell::Cell;
use std::ffi::{OsStr, OsString};
use std::fs::File;
use std::io;
use std::path::{Component, Path};
use std::sync::OnceLock;

use super::sys::{self, AsFd, BorrowedFd, OwnedFd};

#[cfg(unix)]
use super::beneath_unix as imp;
#[cfg(windows)]
use super::beneath_windows as imp;

#[cfg(unix)]
pub use imp::cwd;
pub use imp::{
    create_new, entries, fchmod, fstat, link_at, lstat_at, mkdir_at, open_child, open_path,
    readlink_at, remove_at, rename_at, symlink_at, sync_dir,
};
use imp::{creates, openat, openat2, probe_openat2};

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
pub const O_PATH: sys::c_int = libc::O_PATH;
#[cfg(target_os = "macos")]
pub use super::beneath_macos::O_PATH;
#[cfg(windows)]
pub use super::sys::O_PATH;

/// Links followed while resolving one path (the kernel's own limit is 40).
const MAX_LINK_HOPS: u32 = 40;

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

/// The error for a resolution that would leave the root.
fn escape() -> io::Error {
    io::Error::from_raw_os_error(sys::EXDEV)
}

/// Whether `e` is the refusal of a resolution leaving the root.
pub fn is_escape(e: &io::Error) -> bool {
    e.raw_os_error() == Some(sys::EXDEV)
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
    flags: sys::c_int,
    mode: sys::mode_t,
) -> io::Result<OwnedFd> {
    match resolver() {
        Resolver::Openat2 => {
            if rel.is_absolute() {
                return Err(escape());
            }
            openat2(root, rel.as_os_str(), flags, mode)
        }
        Resolver::Walk => walk(root, rel, flags, mode),
    }
}

/// The fallback: resolves `rel` one component at a time from `root`, holding a descriptor for every directory
/// entered (so `..` returns to where it came from and cannot climb above `root`).
fn walk(root: BorrowedFd, rel: &Path, flags: sys::c_int, mode: sys::mode_t) -> io::Result<OwnedFd> {
    let mut todo: std::collections::VecDeque<OsString> = names(rel)?.into();
    let mut stack: Vec<OwnedFd> = Vec::new();
    let mut hops = 0u32;
    let nofollow = flags & sys::O_NOFOLLOW != 0;
    loop {
        let cur = stack.last().map_or(root, AsFd::as_fd);
        let Some(name) = todo.pop_front() else {
            // Resolved to a directory already held (`""`, `a/..`).
            return openat(cur, OsStr::new("."), flags & !sys::O_NOFOLLOW, mode);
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
        let entry = match openat(cur, &name, O_PATH | sys::O_NOFOLLOW, 0) {
            Ok(fd) => fd,
            Err(e) if last && e.kind() == io::ErrorKind::NotFound && creates(flags) => {
                // Created here, never through a link: one that appears meanwhile fails the call (EEXIST/ELOOP).
                return openat(cur, &name, flags | sys::O_NOFOLLOW, mode);
            }
            Err(e) => return Err(e),
        };
        // `O_CREAT | O_EXCL` fails on anything at the name, a link included (never followed), as open(2) does.
        if last && flags & (sys::O_CREAT | sys::O_EXCL) == sys::O_CREAT | sys::O_EXCL {
            return Err(io::Error::from_raw_os_error(sys::EEXIST));
        }
        let st = fstat(entry.as_fd())?;
        let kind = st.st_mode & sys::S_IFMT;
        if kind == sys::S_IFLNK && !(last && nofollow) {
            hops += 1;
            if hops > MAX_LINK_HOPS {
                return Err(io::Error::from_raw_os_error(sys::ELOOP));
            }
            // Read from the link's own descriptor: the link that was looked at, not one swapped in since.
            let target = readlink_at(entry.as_fd(), OsStr::new(""))?;
            if target.as_os_str().is_empty() {
                return Err(io::Error::from_raw_os_error(sys::ENOENT));
            }
            let mut next: std::collections::VecDeque<OsString> = names(&target)?.into();
            next.extend(todo);
            todo = next;
            continue;
        }
        if !last {
            if kind != sys::S_IFDIR {
                return Err(io::Error::from_raw_os_error(sys::ENOTDIR));
            }
            stack.push(entry);
            continue;
        }
        if flags & O_PATH != 0 && (nofollow || kind != sys::S_IFLNK) {
            // `entry` is already this open (O_PATH, not following); recheck O_DIRECTORY on it.
            if flags & sys::O_DIRECTORY != 0 && kind != sys::S_IFDIR {
                return Err(io::Error::from_raw_os_error(sys::ENOTDIR));
            }
            return Ok(entry);
        }
        match openat(cur, &name, flags | sys::O_NOFOLLOW, mode) {
            // Swapped for a link since it was looked at: look again (it counts as a link followed).
            Err(e) if !nofollow && e.raw_os_error() == Some(sys::ELOOP) && hops < MAX_LINK_HOPS => {
                hops += 1;
                todo.push_front(name);
            }
            result => return result,
        }
    }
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
    open_path(root, O_PATH | sys::O_DIRECTORY)
}

/// Opens `path` — relative to `root`, or absolute below it (the guard's canonical result) — beneath `root`.
pub fn open(root: &Path, path: &Path, flags: sys::c_int, mode: sys::mode_t) -> io::Result<OwnedFd> {
    let rel = rel_of(root, path)?;
    let root_fd = open_root(root)?;
    open_at(root_fd.as_fd(), rel, flags, mode)
}

/// [`open`] as a [`File`].
pub fn open_file(root: &Path, path: &Path, flags: sys::c_int) -> io::Result<File> {
    open(root, path, flags, 0).map(File::from)
}

/// A directory beneath `root` (`O_PATH`, usable for the `*at` calls).
pub fn open_dir(root: &Path, path: &Path) -> io::Result<OwnedFd> {
    open(root, path, O_PATH | sys::O_DIRECTORY, 0)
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
        return Err(io::Error::from_raw_os_error(sys::EINVAL));
    };
    let dir = open_dir(root, rel.parent().unwrap_or(Path::new("")))?;
    Ok(Parent {
        dir,
        name: name.to_owned(),
    })
}

/// Removes file (or link) `name` in `dir`.
pub fn unlink_at(dir: BorrowedFd, name: &OsStr) -> io::Result<()> {
    remove_at(dir, name, false)
}

/// Creates directory `path` (relative to `root`, or absolute below it) in its directory opened beneath `root`.
pub fn mkdir(root: &Path, path: &Path, mode: sys::mode_t) -> io::Result<()> {
    let p = parent(root, path)?;
    mkdir_at(p.dir.as_fd(), &p.name, mode)
}

/// Removes `path` (an empty directory when `is_dir`) in its directory opened beneath `root`.
pub fn remove(root: &Path, path: &Path, is_dir: bool) -> io::Result<()> {
    let p = parent(root, path)?;
    remove_at(p.dir.as_fd(), &p.name, is_dir)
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
    pub kind: Option<sys::mode_t>,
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

/// The type bits of `entry` in `dir`: as the directory reported it, else from `lstat` (a link is described itself).
pub fn kind_at(dir: BorrowedFd, entry: &Entry) -> io::Result<sys::mode_t> {
    match entry.kind {
        Some(kind) => Ok(kind),
        None => lstat_at(dir, &entry.name).map(|st| st.st_mode & sys::S_IFMT),
    }
}

#[cfg(test)]
mod tests {
    use super::super::os::symlink;
    use super::*;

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
        let base = crate::platform::os::canonicalize(t.path()).unwrap();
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
        io::Read::read_to_string(&mut open_file(root, Path::new(rel), sys::O_RDONLY)?, &mut s)?;
        Ok(s)
    }

    /// Windows (TASK-000132): what NTFS adds — junctions (absolute mount points: refused like an absolute link, also
    /// when they point inside the root), alternate data streams, names Win32 reads differently (a trailing dot or
    /// space, device names), and the case-insensitive names.
    #[cfg(windows)]
    #[test]
    fn ntfs_junctions_streams_and_device_names_are_refused() {
        let (_t, root, out) = setup();
        let junction = |name: &str, target: &Path| {
            let status = std::process::Command::new("cmd")
                .arg("/c")
                .arg("mklink")
                .arg("/J")
                .arg(root.join(name))
                .arg(target)
                .stdout(std::process::Stdio::null())
                .status()
                .unwrap();
            assert!(status.success(), "mklink /J {name}");
        };
        junction("out-j", &out);
        junction("in-j", &root.join("a"));
        for rel in ["out-j/f.txt", "in-j/b/f.txt"] {
            let e = read(&root, rel).unwrap_err();
            assert!(is_escape(&e), "{rel}: {e}");
        }
        // The junction itself is a link: never opened as a folder without following it.
        let e = open(
            &root,
            Path::new("out-j"),
            sys::O_RDONLY | sys::O_DIRECTORY | sys::O_NOFOLLOW,
            0,
        )
        .unwrap_err();
        assert!(e.raw_os_error() == Some(sys::ELOOP) || is_escape(&e), "{e}");
        for bad in [
            "a/b/f.txt:secret",
            "a/b/f.txt::$DATA",
            "a/b/f.txt.",
            "a/b/f.txt ",
            "a/CON",
            "a/nul.txt",
            "a/b/COM1.md",
        ] {
            let e = open(
                &root,
                Path::new(bad),
                sys::O_WRONLY | sys::O_CREAT | sys::O_EXCL,
                0o644,
            )
            .unwrap_err();
            assert_eq!(e.raw_os_error(), Some(sys::EINVAL), "{bad}: {e}");
        }
        assert!(
            std::fs::read_dir(root.join("a")).unwrap().count() == 1,
            "nothing was created"
        );
        // NTFS names are case-insensitive: another spelling is the same file, inside the root.
        assert_eq!(read(&root, "A/B/F.TXT").unwrap(), "in");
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
            let e = open(&root, Path::new("lf"), sys::O_RDONLY | sys::O_NOFOLLOW, 0).unwrap_err();
            assert_eq!(e.raw_os_error(), Some(sys::ELOOP), "{r:?}");
            let fd = open(&root, Path::new("lf"), O_PATH | sys::O_NOFOLLOW, 0).unwrap();
            assert_eq!(
                fstat(fd.as_fd()).unwrap().st_mode & sys::S_IFMT,
                sys::S_IFLNK
            );
            // O_CREAT through a dangling link leading out: refused, nothing created outside.
            let e = open(
                &root,
                Path::new("dangling"),
                sys::O_WRONLY | sys::O_CREAT,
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
                sys::O_WRONLY | sys::O_CREAT | sys::O_EXCL,
                0o644,
            )
            .unwrap_err();
            assert_eq!(e.raw_os_error(), Some(sys::EEXIST), "{r:?}");
            assert!(!root.join("a/made.txt").exists(), "{r:?}");
            // A new file in a directory inside the root.
            open(
                &root,
                Path::new("a/new.txt"),
                sys::O_WRONLY | sys::O_CREAT | sys::O_EXCL,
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
            assert_eq!(e.raw_os_error(), Some(sys::ELOOP), "{r:?}");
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
                    sys::O_WRONLY | sys::O_CREAT | sys::O_EXCL,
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
            // The race was real: by path, the same reads left the root (Unix; on Windows a folder in use is rarely
            // renamed, so the swap may not show).
            #[cfg(unix)]
            assert!(by_path > 0, "{r:?}: the swap was never observed");
            #[cfg(windows)]
            let _ = by_path;
        });
    }

    // J16: a kernel without openat2 (ENOSYS), or a seccomp filter refusing it (EPERM), selects the walk — with the
    // reason, never silently — and the walk keeps every refusal.
    #[test]
    fn an_unsupported_kernel_selects_the_walk_with_its_reason() {
        for errno in [sys::ENOSYS, sys::EPERM, sys::EINVAL] {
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

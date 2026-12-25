//! Opening paths beneath a root directory descriptor: `openat2(RESOLVE_BENEATH)` where the kernel
//! has it, else a walk that opens one component at a time from the descriptor before it. Links that
//! stay inside the root are followed; a step out of it is refused (`EXDEV`). A folder swapped for a
//! link after the guard's check therefore cannot carry an operation out. Operations on a name use
//! the `*at` calls on its directory's descriptor ([`parent`]).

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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Resolver {
    /// `RESOLVE_BENEATH | RESOLVE_NO_MAGICLINKS`: the kernel refuses to leave the root.
    Openat2,
    /// The same guarantee, enforced here.
    Walk,
}

/// Resolve only. On macOS a flag of Kodare's own, which the walk turns into an open by the entry's
/// type.
#[cfg(target_os = "linux")]
pub const O_PATH: sys::c_int = libc::O_PATH;
#[cfg(target_os = "macos")]
pub use super::beneath_macos::O_PATH;
#[cfg(windows)]
pub use super::sys::O_PATH;

/// The kernel's own limit; the one rule for every place that follows links.
pub const MAX_LINK_HOPS: u32 = 40;

static DETECTED: OnceLock<Resolver> = OnceLock::new();

thread_local! {
    static FORCED: Cell<Option<Resolver>> = const { Cell::new(None) };
}

/// `openat2` when the probe succeeded at the first use, else the walk, logged once with the reason.
/// A test may force either for its own thread with [`with_resolver`].
pub fn resolver() -> Resolver {
    if let Some(forced) = FORCED.with(Cell::get) {
        return forced;
    }
    *DETECTED.get_or_init(|| {
        // Debug builds only: `KODARE_FS_RESOLVER=walk cargo test` runs every suite with the
        // fallback.
        #[cfg(debug_assertions)]
        if std::env::var_os("KODARE_FS_RESOLVER").is_some_and(|v| v == "walk") {
            return Resolver::Walk;
        }
        let (resolver, why) = detect(probe_openat2);
        // The walk is macOS's resolver, not a fallback worth a line.
        if let Some(why) = why.filter(|_| cfg!(target_os = "linux")) {
            eprintln!(
                "kodare: openat2(RESOLVE_BENEATH) is not available ({why}); paths inside a project are resolved \
                 component by component with O_NOFOLLOW instead (the same confinement to the root)"
            );
        }
        resolver
    })
}

/// For tests: both resolvers must behave the same.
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

/// What a file system can lack. NFS and some FUSE ones have no rename that refuses to replace.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lacks {
    Nothing,
    NoReplace,
    NoReplaceAndLinks,
}

thread_local! {
    static LACKS: Cell<Lacks> = const { Cell::new(Lacks::Nothing) };
}

/// For tests: as on such a file system, for this thread.
#[doc(hidden)]
pub fn with_file_system<T>(lacks: Lacks, f: impl FnOnce() -> T) -> T {
    struct Reset(Lacks);
    impl Drop for Reset {
        fn drop(&mut self) {
            LACKS.with(|c| c.set(self.0));
        }
    }
    let _reset = Reset(LACKS.with(|c| c.replace(lacks)));
    f()
}

/// Never replaces, on every file system: an existing `to`, also a dangling link, is `EEXIST`. In one step
/// where the file system can, and for a file by a hard link where it has those. Else it looks first: what
/// another program puts at `to` in that instant is replaced, or for a folder only when it is empty.
pub fn move_new(
    from_dir: BorrowedFd,
    from: &OsStr,
    to_dir: BorrowedFd,
    to: &OsStr,
) -> io::Result<()> {
    let lacks = LACKS.with(Cell::get);
    let refused = |errno| Err(io::Error::from_raw_os_error(errno));
    let moved = if lacks == Lacks::Nothing {
        rename_at(from_dir, from, to_dir, to, true)
    } else {
        refused(sys::EINVAL)
    };
    match moved {
        Err(e) if e.raw_os_error() == Some(sys::EINVAL) => {}
        other => return other,
    }
    if lstat_at(from_dir, from)?.st_mode & sys::S_IFMT != sys::S_IFDIR {
        let linked = if lacks == Lacks::NoReplaceAndLinks {
            refused(sys::EPERM)
        } else {
            link_at(from_dir, from, to_dir, to)
        };
        match linked {
            Ok(()) => {
                let _ = sync_dir(to_dir);
                return unlink_at(from_dir, from).inspect_err(|_| {
                    let _ = unlink_at(to_dir, to);
                });
            }
            // No hard links here, or not to this file.
            Err(e)
                if matches!(
                    e.raw_os_error(),
                    Some(sys::EPERM | sys::EOPNOTSUPP | sys::ENOSYS)
                ) => {}
            Err(e) => return Err(e),
        }
    }
    match lstat_at(to_dir, to) {
        Ok(_) => refused(sys::EEXIST),
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            rename_at(from_dir, from, to_dir, to, false)
        }
        Err(e) => Err(e),
    }
}

/// Any error selects the walk: `ENOSYS` before Linux 5.6, `EPERM` from a seccomp filter, `EINVAL`
/// for unknown flags.
pub fn detect(probe: impl FnOnce() -> io::Result<()>) -> (Resolver, Option<io::Error>) {
    match probe() {
        Ok(()) => (Resolver::Openat2, None),
        Err(e) => (Resolver::Walk, Some(e)),
    }
}

fn escape() -> io::Error {
    io::Error::from_raw_os_error(sys::EXDEV)
}

pub fn is_escape(e: &io::Error) -> bool {
    e.raw_os_error() == Some(sys::EXDEV)
}

/// An absolute path is an escape.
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

/// `rel` is relative. With `O_NOFOLLOW` a link at the last component is not followed (with `O_PATH`
/// it is opened itself); other links are followed while they stay inside `root`.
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

/// Holds a descriptor for every directory entered, so `..` returns to where it came from and cannot
/// climb above `root`.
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
                // Created here, never through a link: one that appears meanwhile fails the call
                // (EEXIST/ELOOP).
                return openat(cur, &name, flags | sys::O_NOFOLLOW, mode);
            }
            Err(e) => return Err(e),
        };
        // `O_CREAT | O_EXCL` fails on anything at the name, a link included, as open(2) does.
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
            // From the link's own descriptor: the link that was looked at, not one swapped in
            // since.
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
            // `entry` is already this open; O_DIRECTORY is checked on it.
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

/// An absolute path elsewhere than below `root` is an escape.
fn rel_of<'a>(root: &Path, path: &'a Path) -> io::Result<&'a Path> {
    if path.is_absolute() {
        path.strip_prefix(root).map_err(|_| escape())
    } else {
        Ok(path)
    }
}

/// `O_PATH`.
pub fn open_root(root: &Path) -> io::Result<OwnedFd> {
    open_path(root, O_PATH | sys::O_DIRECTORY)
}

pub fn open(root: &Path, path: &Path, flags: sys::c_int, mode: sys::mode_t) -> io::Result<OwnedFd> {
    let rel = rel_of(root, path)?;
    let root_fd = open_root(root)?;
    open_at(root_fd.as_fd(), rel, flags, mode)
}

pub fn open_file(root: &Path, path: &Path, flags: sys::c_int) -> io::Result<File> {
    open(root, path, flags, 0).map(File::from)
}

/// `O_PATH`, usable for the `*at` calls.
pub fn open_dir(root: &Path, path: &Path) -> io::Result<OwnedFd> {
    open(root, path, O_PATH | sys::O_DIRECTORY, 0)
}

/// The directory of an entry, opened beneath the root, and the entry's name in it.
#[derive(Debug)]
pub struct Parent {
    pub dir: OwnedFd,
    pub name: OsString,
}

/// The last component must be a plain name: not `.` or `..`, and `path` not the root itself.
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

pub fn unlink_at(dir: BorrowedFd, name: &OsStr) -> io::Result<()> {
    remove_at(dir, name, false)
}

pub fn mkdir(root: &Path, path: &Path, mode: sys::mode_t) -> io::Result<()> {
    let p = parent(root, path)?;
    mkdir_at(p.dir.as_fd(), &p.name, mode)
}

/// An empty directory when `is_dir`.
pub fn remove(root: &Path, path: &Path, is_dir: bool) -> io::Result<()> {
    let p = parent(root, path)?;
    remove_at(p.dir.as_fd(), &p.name, is_dir)
}

/// Without `.` and `..`, in the directory's order.
pub fn list(dir: BorrowedFd) -> io::Result<Vec<OsString>> {
    let listing = entries(dir, usize::MAX, &|| false)?;
    Ok(listing.entries.into_iter().map(|e| e.name).collect())
}

/// As the directory reported it.
#[derive(Debug)]
pub struct Entry {
    pub name: OsString,
    /// `S_IFDIR`, `S_IFREG`, `S_IFLNK`, …; None where the file system does not say (ask
    /// [`lstat_at`]).
    pub kind: Option<sys::mode_t>,
}

#[derive(Debug, Default)]
pub struct Entries {
    pub entries: Vec<Entry>,
    /// More than `max` names were there; only the first `max` are returned.
    pub more: bool,
    /// `stop` answered true; the names read so far are returned.
    pub stopped: bool,
}

/// As the directory reported it, else from `lstat`.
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
                // Only Linux has `openat2`; there it must work (a container may forbid it).
                kodare_testkit::need_that(!cfg!(target_os = "linux"), "openat2");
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

    /// Junctions are refused like an absolute link, also when they point inside the root.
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
    fn a_link_is_followed_inside_the_root_and_refused_out_of_it() {
        both(|r| {
            let (_t, root, out) = setup();
            symlink("a/b", root.join("lb")).unwrap();
            symlink("../a/b/f.txt", root.join("a/lf")).unwrap();
            symlink(&out, root.join("abs")).unwrap();
            symlink("../out", root.join("rel")).unwrap();
            symlink("../../out/f.txt", root.join("a/lo")).unwrap();
            for rel in ["a/b/f.txt", "lb/f.txt", "a/lf", "a/../a/./b/f.txt"] {
                assert_eq!(read(&root, rel).unwrap(), "in", "{r:?} {rel}");
            }
            for rel in [
                "../out/f.txt",
                "a/../../out/f.txt",
                "abs/f.txt",
                "rel/f.txt",
                "a/lo",
                "/etc/passwd",
            ] {
                let e = read(&root, rel).unwrap_err();
                assert!(is_escape(&e), "{r:?} {rel}: {e}");
            }
        });
    }

    #[test]
    fn creation_never_goes_through_a_link() {
        both(|r| {
            let (_t, root, out) = setup();
            let make = sys::O_WRONLY | sys::O_CREAT;
            let open = |name: &str, flags| open(&root, Path::new(name), flags, 0o644);
            symlink("a/b/f.txt", root.join("lf")).unwrap();
            symlink(out.join("new.txt"), root.join("dangling")).unwrap();
            symlink("a/made.txt", root.join("inside")).unwrap();
            let e = open("lf", sys::O_RDONLY | sys::O_NOFOLLOW).unwrap_err();
            assert_eq!(e.raw_os_error(), Some(sys::ELOOP), "{r:?}");
            assert!(is_escape(&open("dangling", make).unwrap_err()), "{r:?}");
            let e = open("inside", make | sys::O_EXCL).unwrap_err();
            assert_eq!(e.raw_os_error(), Some(sys::EEXIST), "{r:?}");
            assert!(!out.join("new.txt").exists() && !root.join("a/made.txt").exists());
            open("a/new.txt", make | sys::O_EXCL).unwrap();
        });
    }

    #[test]
    fn a_move_never_replaces_whatever_the_file_system_lacks() {
        for lacks in [Lacks::Nothing, Lacks::NoReplace, Lacks::NoReplaceAndLinks] {
            let (_t, root, _) = setup();
            let dir = open_root(&root).unwrap();
            let go = |from: &str, to: &str| {
                let (from, to) = (OsStr::new(from), OsStr::new(to));
                with_file_system(lacks, || move_new(dir.as_fd(), from, dir.as_fd(), to))
            };
            std::fs::write(root.join("one"), "1").unwrap();
            std::fs::write(root.join("two"), "2").unwrap();
            std::fs::create_dir(root.join("empty")).unwrap();
            std::fs::create_dir(root.join("full")).unwrap();
            std::fs::write(root.join("full/x"), "x").unwrap();
            symlink("nowhere", root.join("dangling")).unwrap();
            for (from, to) in [
                ("one", "two"),
                ("one", "empty"),
                ("one", "dangling"),
                ("full", "empty"),
                ("full", "two"),
            ] {
                let e = go(from, to).unwrap_err();
                assert_eq!(e.kind(), io::ErrorKind::AlreadyExists, "{lacks:?} {to}");
            }
            for (from, to) in [("one", "moved"), ("full", "folder"), ("dangling", "link")] {
                go(from, to).unwrap();
                assert!(root.join(from).symlink_metadata().is_err(), "{lacks:?}");
            }
            for (file, text) in [("moved", "1"), ("two", "2"), ("folder/x", "x")] {
                assert_eq!(std::fs::read_to_string(root.join(file)).unwrap(), text);
            }
            assert!(root.join("link").is_symlink());
        }
    }
}

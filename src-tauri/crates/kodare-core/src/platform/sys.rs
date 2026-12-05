//! The vocabulary of the confined file access ([`super::beneath`]) on every platform (TASK-000132): descriptor types,
//! open flags, file types, the `stat` fields callers read, and the error numbers the walk and its callers compare.
//!
//! On Unix these are `libc`'s and the standard library's own, re-exported unchanged, so Linux and macOS behave exactly
//! as before. On Windows they are Kodare's own stand-ins with the same names, which `beneath_windows` translates:
//!
//! - a descriptor is a handle (`OwnedHandle`, `BorrowedHandle`), with [`AsFd::as_fd`] as on Unix;
//! - the `O_*` flags are bits of Kodare's own (the values mean nothing to Windows; `beneath_windows` maps them to
//!   access rights, a create disposition and create options);
//! - the `S_IF*` file types and `mode_t` keep the POSIX values, so `st_mode & S_IFMT == S_IFDIR` reads the same;
//! - the `E*` error numbers are Win32 error codes: the ones the Windows primitives return for the POSIX condition (each
//!   NTSTATUS is turned into exactly one of them), so `e.raw_os_error() == Some(sys::ENOENT)` holds on both, and the
//!   standard library's `io::ErrorKind` mapping (`NotFound`, `AlreadyExists`, …) still applies.

#[cfg(unix)]
pub use libc::{
    c_int, mode_t, stat, EEXIST, EINVAL, EISDIR, ELOOP, ENAMETOOLONG, ENOENT, ENOSPC, ENOSYS,
    ENOTDIR, ENOTEMPTY, EOPNOTSUPP, EPERM, EXDEV, O_APPEND, O_CLOEXEC, O_CREAT, O_DIRECTORY,
    O_EXCL, O_NOCTTY, O_NOFOLLOW, O_NONBLOCK, O_RDONLY, O_RDWR, O_TRUNC, O_WRONLY, S_IFDIR,
    S_IFLNK, S_IFMT, S_IFREG,
};
#[cfg(unix)]
pub use std::os::fd::{AsFd, BorrowedFd, OwnedFd};

#[cfg(windows)]
pub use self::windows::*;

#[cfg(windows)]
#[allow(non_camel_case_types)]
mod windows {
    use std::fs::File;
    use std::os::windows::io::{AsHandle, BorrowedHandle, OwnedHandle};
    pub use std::os::windows::io::{BorrowedHandle as BorrowedFd, OwnedHandle as OwnedFd};

    pub type c_int = i32;
    pub type mode_t = u32;

    /// A borrowed handle of an open file or directory, as `std::os::fd::AsFd` on Unix.
    pub trait AsFd {
        fn as_fd(&self) -> BorrowedFd<'_>;
    }
    impl AsFd for OwnedHandle {
        fn as_fd(&self) -> BorrowedFd<'_> {
            self.as_handle()
        }
    }
    impl AsFd for BorrowedHandle<'_> {
        fn as_fd(&self) -> BorrowedFd<'_> {
            self.as_handle()
        }
    }
    impl AsFd for File {
        fn as_fd(&self) -> BorrowedFd<'_> {
            self.as_handle()
        }
    }

    // Open flags (Kodare's own bits; see beneath_windows::open_how).
    pub const O_RDONLY: c_int = 0;
    pub const O_WRONLY: c_int = 1;
    pub const O_RDWR: c_int = 2;
    pub const O_ACCMODE: c_int = 3;
    pub const O_CREAT: c_int = 0x40;
    pub const O_EXCL: c_int = 0x80;
    pub const O_TRUNC: c_int = 0x200;
    pub const O_APPEND: c_int = 0x400;
    pub const O_NONBLOCK: c_int = 0x800;
    /// No controlling terminal: nothing to say on Windows.
    pub const O_NOCTTY: c_int = 0;
    pub const O_DIRECTORY: c_int = 0x1_0000;
    pub const O_NOFOLLOW: c_int = 0x2_0000;
    pub const O_CLOEXEC: c_int = 0x8_0000;
    /// Resolve only: a handle with attribute access, the entry itself (never its data).
    pub const O_PATH: c_int = 0x20_0000;

    // File types: the POSIX values.
    pub const S_IFMT: mode_t = 0o170000;
    pub const S_IFDIR: mode_t = 0o040000;
    pub const S_IFREG: mode_t = 0o100000;
    pub const S_IFLNK: mode_t = 0o120000;

    // Error numbers: the Win32 error code each POSIX condition is reported with.
    /// ERROR_FILE_NOT_FOUND (also for a missing directory on the way).
    pub const ENOENT: c_int = 2;
    /// ERROR_ACCESS_DENIED.
    pub const EPERM: c_int = 5;
    /// ERROR_NOT_SAME_DEVICE: a resolution that would leave the root (as EXDEV on Unix).
    pub const EXDEV: c_int = 17;
    /// ERROR_NOT_SUPPORTED.
    pub const EOPNOTSUPP: c_int = 50;
    /// ERROR_INVALID_PARAMETER.
    pub const EINVAL: c_int = 87;
    /// ERROR_CALL_NOT_IMPLEMENTED.
    pub const ENOSYS: c_int = 120;
    /// ERROR_DIR_NOT_EMPTY.
    pub const ENOTEMPTY: c_int = 145;
    /// ERROR_DISK_FULL.
    pub const ENOSPC: c_int = 112;
    /// ERROR_ALREADY_EXISTS (also for ERROR_FILE_EXISTS).
    pub const EEXIST: c_int = 183;
    /// ERROR_FILENAME_EXCED_RANGE.
    pub const ENAMETOOLONG: c_int = 206;
    /// ERROR_DIRECTORY: a directory was expected.
    pub const ENOTDIR: c_int = 267;
    /// ERROR_DIRECTORY_NOT_SUPPORTED: a directory where a file was expected.
    pub const EISDIR: c_int = 336;
    /// ERROR_CANT_RESOLVE_FILENAME: too many links, or a link where none may be.
    pub const ELOOP: c_int = 1921;

    /// What `fstat` reports: the fields Kodare reads.
    #[derive(Debug, Clone, Copy, Default)]
    pub struct stat {
        /// File type (`S_IF*`) and permission bits (0o666 / 0o777, without write bits when read-only).
        pub st_mode: mode_t,
        pub st_size: i64,
        /// Last write, seconds since the Unix epoch, and the nanoseconds within it.
        pub st_mtime: i64,
        pub st_mtime_nsec: i64,
        /// The volume's serial number and the file's ID on it: one file has one (dev, ino).
        pub st_dev: u64,
        pub st_ino: u64,
        pub st_nlink: u64,
    }
}

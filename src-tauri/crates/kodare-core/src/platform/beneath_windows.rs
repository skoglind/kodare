//! The Windows primitives of [`super::beneath`] (TASK-000132): the walk that keeps every step beneath the root is
//! `beneath`'s, shared with Linux and macOS; these are the calls it makes, over NT handles.
//!
//! - **One name at a time, relative to a handle.** [`openat`] opens a single name with `NtCreateFile`, its
//!   `OBJECT_ATTRIBUTES.RootDirectory` the directory handle before it — never a path string the system resolves on
//!   its own. With `O_NOFOLLOW` (every step of the walk) the name is opened with `FILE_OPEN_REPARSE_POINT`: a symbolic
//!   link, a junction or a mount point is opened itself, never followed by the system; the walk then reads it
//!   ([`readlink_at`]) and follows a relative target inside the root, as on Unix — a junction's or an absolute link's
//!   target is a drive path, which the walk refuses as an escape.
//! - **Reparse points that are not links** (OneDrive's placeholders, deduplicated files) are files: only a
//!   name-surrogate tag counts as a link; a data open of another reparse point is reopened from its own handle without
//!   `FILE_OPEN_REPARSE_POINT`, so the file system's filter serves the data.
//! - **Names** are refused (`EINVAL`) when Windows would read them as something else: a stream (`:`), a separator, NUL,
//!   or a trailing dot or space (which Win32 strips). Lookups are case-insensitive, as everywhere on Windows.
//! - **Operations on a name** take the handle of the directory the walk resolved: `mkdir` and exclusive create are
//!   `NtCreateFile` there (`FILE_CREATE`); rename and hard link set `FileRenameInformation(Ex)` /
//!   `FileLinkInformation(Ex)` on the entry's own handle with the target directory's handle as `RootDirectory`;
//!   removal opens the entry itself and marks it deleted (`FileDispositionInformationEx`, POSIX semantics).
//! - **Errors** are reported as the Win32 codes [`super::sys`] names `ENOENT`, `EEXIST`, `ELOOP`, …: each NTSTATUS is
//!   turned into exactly one of them.
//!
//! Not on Windows: `openat2` (the walk is the only resolver), creating symbolic links (`EOPNOTSUPP`: it needs a
//! privilege), Unix permission bits (`fchmod` keeps none; Kodare's private folders are per-user folders), and a
//! directory `fsync` (NTFS journals its metadata).

use std::ffi::{OsStr, OsString};
use std::fs::File;
use std::io;
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::{Path, PathBuf};

use windows_sys::Wdk::Foundation::OBJECT_ATTRIBUTES;
use windows_sys::Wdk::Storage::FileSystem::{
    FileDispositionInformation, FileDispositionInformationEx, FileLinkInformation,
    FileLinkInformationEx, FileRenameInformation, FileRenameInformationEx, NtCreateFile,
    NtSetInformationFile, FILE_CREATE, FILE_DIRECTORY_FILE, FILE_DISPOSITION_DELETE,
    FILE_DISPOSITION_IGNORE_READONLY_ATTRIBUTE, FILE_DISPOSITION_INFORMATION,
    FILE_DISPOSITION_INFORMATION_EX, FILE_DISPOSITION_POSIX_SEMANTICS, FILE_LINK_INFORMATION,
    FILE_LINK_POSIX_SEMANTICS, FILE_NON_DIRECTORY_FILE, FILE_OPEN, FILE_OPEN_IF,
    FILE_OPEN_REPARSE_POINT, FILE_OVERWRITE, FILE_OVERWRITE_IF, FILE_RENAME_INFORMATION,
    FILE_RENAME_POSIX_SEMANTICS, FILE_RENAME_REPLACE_IF_EXISTS, FILE_SYNCHRONOUS_IO_NONALERT,
};
use windows_sys::Win32::Foundation::{
    RtlNtStatusToDosError, ERROR_NO_MORE_FILES, HANDLE, NTSTATUS, OBJ_CASE_INSENSITIVE,
    UNICODE_STRING,
};
use windows_sys::Win32::Storage::FileSystem::{
    FileAttributeTagInfo, FileIdBothDirectoryInfo, FileIdBothDirectoryRestartInfo,
    GetFileInformationByHandle, GetFileInformationByHandleEx, BY_HANDLE_FILE_INFORMATION, DELETE,
    FILE_APPEND_DATA, FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_READONLY,
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_ATTRIBUTE_TAG_INFO, FILE_FLAG_BACKUP_SEMANTICS,
    FILE_FLAG_OPEN_REPARSE_POINT, FILE_GENERIC_READ, FILE_GENERIC_WRITE, FILE_ID_BOTH_DIR_INFO,
    FILE_LIST_DIRECTORY, FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ,
    FILE_SHARE_WRITE, FILE_TRAVERSE, FILE_WRITE_ATTRIBUTES, FILE_WRITE_EA, READ_CONTROL,
    SYNCHRONIZE,
};
use windows_sys::Win32::System::Ioctl::FSCTL_GET_REPARSE_POINT;
use windows_sys::Win32::System::SystemServices::{
    IO_REPARSE_TAG_MOUNT_POINT, IO_REPARSE_TAG_SYMLINK,
};
use windows_sys::Win32::System::IO::{DeviceIoControl, IO_STATUS_BLOCK};

use super::beneath::{Entries, Entry};
use super::sys::{
    self, AsFd, BorrowedFd, OwnedFd, O_ACCMODE, O_APPEND, O_CREAT, O_DIRECTORY, O_EXCL, O_NOFOLLOW,
    O_PATH, O_RDWR, O_TRUNC, O_WRONLY, S_IFDIR, S_IFLNK, S_IFMT, S_IFREG,
};

const SHARE_ALL: u32 = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;
/// `IsReparseTagNameSurrogate`: the tag names another entry (a link, a junction, a mount point).
const NAME_SURROGATE: u32 = 0x2000_0000;
/// `SYMLINK_FLAG_RELATIVE` in a symbolic link's reparse data.
const SYMLINK_FLAG_RELATIVE: u32 = 1;
const STATUS_FILE_IS_A_DIRECTORY: NTSTATUS = 0xC000_00BA_u32 as NTSTATUS;
const STATUS_INVALID_INFO_CLASS: NTSTATUS = 0xC000_0003_u32 as NTSTATUS;
const STATUS_NOT_SUPPORTED: NTSTATUS = 0xC000_00BB_u32 as NTSTATUS;
const STATUS_NOT_IMPLEMENTED: NTSTATUS = 0xC000_0002_u32 as NTSTATUS;
const STATUS_INVALID_PARAMETER: NTSTATUS = 0xC000_000D_u32 as NTSTATUS;
const STATUS_STOPPED_ON_SYMLINK: NTSTATUS = 0x8000_002D_u32 as NTSTATUS;
const STATUS_REPARSE_POINT_ENCOUNTERED: NTSTATUS = 0xC000_050B_u32 as NTSTATUS;

fn errno(code: sys::c_int) -> io::Error {
    io::Error::from_raw_os_error(code)
}

/// The Win32 code of a failed NTSTATUS, as one of [`sys`]'s error numbers where it means one of their conditions.
fn nt_error(status: NTSTATUS) -> io::Error {
    match status {
        STATUS_FILE_IS_A_DIRECTORY => return errno(sys::EISDIR),
        STATUS_STOPPED_ON_SYMLINK | STATUS_REPARSE_POINT_ENCOUNTERED => return errno(sys::ELOOP),
        _ => {}
    }
    // SAFETY: a pure conversion of a status value.
    win32_error(unsafe { RtlNtStatusToDosError(status) } as i32)
}

/// A Win32 code, the synonyms folded into [`sys`]'s numbers.
fn win32_error(code: i32) -> io::Error {
    errno(match code {
        3 => sys::ENOENT,   // ERROR_PATH_NOT_FOUND
        80 => sys::EEXIST,  // ERROR_FILE_EXISTS
        681 => sys::ELOOP,  // ERROR_STOPPED_ON_SYMLINK
        123 => sys::EINVAL, // ERROR_INVALID_NAME
        other => other,
    })
}

fn check(status: NTSTATUS) -> io::Result<()> {
    if status >= 0 {
        Ok(())
    } else {
        Err(nt_error(status))
    }
}

fn wide(s: &OsStr) -> Vec<u16> {
    s.encode_wide().collect()
}

/// A name `openat` may pass to Windows as one component: not empty, `..`, a stream, a separator, NUL, or a name Win32
/// would read differently (a trailing dot or space; a device name such as `CON` or `nul.txt`, which NT would create
/// as a file that no Win32 program can open by its path).
fn valid_name(name: &[u16]) -> bool {
    if super::os::reserved_name(&String::from_utf16_lossy(name)) {
        return false;
    }
    let dot = u16::from(b'.');
    if name.is_empty() || name == [dot, dot] {
        return false;
    }
    if name
        .iter()
        .any(|&c| c == 0 || c == u16::from(b':') || c == u16::from(b'\\') || c == u16::from(b'/'))
    {
        return false;
    }
    !matches!(name.last(), Some(&c) if c == dot || c == u16::from(b' '))
}

/// `NtCreateFile` of `name` (UTF-16, one component, or empty: `dir` itself) relative to `dir`.
fn nt_open(
    dir: HANDLE,
    name: &[u16],
    access: u32,
    disposition: u32,
    options: u32,
) -> io::Result<OwnedHandle> {
    let bytes = u16::try_from(name.len() * 2).map_err(|_| errno(sys::ENAMETOOLONG))?;
    let unicode = UNICODE_STRING {
        Length: bytes,
        MaximumLength: bytes,
        Buffer: name.as_ptr().cast_mut(),
    };
    let attributes = OBJECT_ATTRIBUTES {
        Length: std::mem::size_of::<OBJECT_ATTRIBUTES>() as u32,
        RootDirectory: dir,
        ObjectName: &unicode,
        Attributes: OBJ_CASE_INSENSITIVE,
        SecurityDescriptor: std::ptr::null(),
        SecurityQualityOfService: std::ptr::null(),
    };
    let mut handle: HANDLE = std::ptr::null_mut();
    let mut io_status = IO_STATUS_BLOCK::default();
    // SAFETY: every pointer is valid for the call (`name`, `unicode` and `attributes` outlive it); on success the
    // handle is new and ours.
    let status = unsafe {
        NtCreateFile(
            &mut handle,
            access | SYNCHRONIZE,
            &attributes,
            &mut io_status,
            std::ptr::null(),
            0,
            SHARE_ALL,
            disposition,
            options | FILE_SYNCHRONOUS_IO_NONALERT,
            std::ptr::null(),
            0,
        )
    };
    check(status)?;
    // SAFETY: a handle NtCreateFile just returned, owned by nobody else.
    Ok(unsafe { OwnedHandle::from_raw_handle(handle) })
}

fn raw(h: BorrowedFd) -> HANDLE {
    h.as_raw_handle()
}

/// The access rights for `flags`. Every handle may read its attributes: [`openat`] asks each one for its reparse tag
/// and [`fstat`] for its identity, which a write-only handle (`FILE_GENERIC_WRITE` has no `FILE_READ_ATTRIBUTES`)
/// is refused — the file would be created and the open still fail.
fn access_of(flags: sys::c_int) -> u32 {
    FILE_READ_ATTRIBUTES | access_bits(flags)
}

fn access_bits(flags: sys::c_int) -> u32 {
    if flags & O_PATH != 0 {
        return FILE_READ_ATTRIBUTES | READ_CONTROL;
    }
    let read = FILE_GENERIC_READ | FILE_TRAVERSE;
    let write = if flags & O_APPEND != 0 {
        // Without FILE_WRITE_DATA every write appends (as the standard library opens for append).
        FILE_APPEND_DATA | FILE_WRITE_ATTRIBUTES | FILE_WRITE_EA | READ_CONTROL
    } else {
        FILE_GENERIC_WRITE
    };
    match flags & O_ACCMODE {
        O_WRONLY => write,
        O_RDWR => read | write,
        _ if flags & O_DIRECTORY != 0 => FILE_LIST_DIRECTORY | FILE_TRAVERSE | FILE_READ_ATTRIBUTES,
        _ => read,
    }
}

fn disposition_of(flags: sys::c_int) -> u32 {
    match (
        flags & O_CREAT != 0,
        flags & O_EXCL != 0,
        flags & O_TRUNC != 0,
    ) {
        (true, true, _) => FILE_CREATE,
        (true, false, true) => FILE_OVERWRITE_IF,
        (true, false, false) => FILE_OPEN_IF,
        (false, _, true) => FILE_OVERWRITE,
        (false, _, false) => FILE_OPEN,
    }
}

/// The file attributes and reparse tag of an open handle.
fn tag_info(h: BorrowedFd) -> io::Result<FILE_ATTRIBUTE_TAG_INFO> {
    let mut info = FILE_ATTRIBUTE_TAG_INFO {
        FileAttributes: 0,
        ReparseTag: 0,
    };
    // SAFETY: a valid handle and an out buffer of the class's size.
    let ok = unsafe {
        GetFileInformationByHandleEx(
            raw(h),
            FileAttributeTagInfo,
            (&mut info as *mut FILE_ATTRIBUTE_TAG_INFO).cast(),
            std::mem::size_of::<FILE_ATTRIBUTE_TAG_INFO>() as u32,
        )
    };
    if ok == 0 {
        return Err(win32_error(
            io::Error::last_os_error().raw_os_error().unwrap_or(0),
        ));
    }
    Ok(info)
}

fn is_link(attributes: u32, tag: u32) -> bool {
    attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 && tag & NAME_SURROGATE != 0
}

/// `openat(dir, name)`: `name` one component, or `.` for `dir` itself.
pub(super) fn openat(
    dir: BorrowedFd,
    name: &OsStr,
    flags: sys::c_int,
    _mode: sys::mode_t,
) -> io::Result<OwnedFd> {
    let name = if name == "." { Vec::new() } else { wide(name) };
    if !name.is_empty() && !valid_name(&name) {
        return Err(errno(sys::EINVAL));
    }
    let nofollow = flags & O_NOFOLLOW != 0;
    let mut options = 0;
    if flags & O_DIRECTORY != 0 {
        options |= FILE_DIRECTORY_FILE;
    } else if flags & O_CREAT != 0 {
        options |= FILE_NON_DIRECTORY_FILE;
    }
    // The entry itself is always opened first: the system never follows a link here.
    let access = access_of(flags);
    let exclusive = flags & (O_CREAT | O_EXCL) == O_CREAT | O_EXCL;
    let handle = nt_open(
        raw(dir),
        &name,
        access,
        disposition_of(flags),
        options | FILE_OPEN_REPARSE_POINT,
    )
    .map_err(|e| {
        // An exclusive create fails on anything at the name with EEXIST, as open(2) does; NT reports an existing
        // directory as STATUS_FILE_IS_A_DIRECTORY (the open asks for a non-directory file).
        if exclusive && e.raw_os_error() == Some(sys::EISDIR) {
            errno(sys::EEXIST)
        } else {
            e
        }
    })?;
    let info = tag_info(handle.as_fd())?;
    if info.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT == 0
        || flags & O_PATH != 0 && (nofollow || !is_link(info.FileAttributes, info.ReparseTag))
    {
        return Ok(handle);
    }
    if is_link(info.FileAttributes, info.ReparseTag) {
        // A link: refused where it must not be followed; else for the walk to read and follow (it passes
        // O_NOFOLLOW on every step, so this is a caller opening a single name without it).
        return Err(errno(sys::ELOOP));
    }
    // Another reparse point (a cloud placeholder): reopened from its own handle, its filter serving the data.
    nt_open(
        raw(handle.as_fd()),
        &[],
        access,
        FILE_OPEN,
        options & FILE_DIRECTORY_FILE,
    )
}

pub(super) fn creates(flags: sys::c_int) -> bool {
    flags & O_CREAT != 0
}

/// Windows has no `openat2`.
pub(super) fn openat2(
    _: BorrowedFd,
    _: &OsStr,
    _: sys::c_int,
    _: sys::mode_t,
) -> io::Result<OwnedFd> {
    Err(errno(sys::ENOSYS))
}

pub(super) fn probe_openat2() -> io::Result<()> {
    Err(errno(sys::ENOSYS))
}

/// Opens an absolute path as it is (the root itself, a dropped item's folder).
pub fn open_path(path: &Path, flags: sys::c_int) -> io::Result<OwnedFd> {
    let mut options = std::fs::OpenOptions::new();
    options
        .access_mode(access_of(flags) | SYNCHRONIZE)
        .share_mode(SHARE_ALL);
    let mut custom = FILE_FLAG_BACKUP_SEMANTICS;
    if flags & O_NOFOLLOW != 0 {
        custom |= FILE_FLAG_OPEN_REPARSE_POINT;
    }
    options.custom_flags(custom);
    match (flags & O_CREAT != 0, flags & O_EXCL != 0) {
        (true, true) => options.create_new(true),
        (true, false) => options.create(true),
        _ => &mut options,
    };
    if flags & O_TRUNC != 0 {
        options.truncate(true);
    }
    let file = options.open(path)?;
    if flags & O_DIRECTORY != 0 && fstat(file.as_fd())?.st_mode & S_IFMT != S_IFDIR {
        return Err(errno(sys::ENOTDIR));
    }
    Ok(file.into())
}

/// 100 ns ticks between 1601-01-01 (FILETIME) and 1970-01-01.
const EPOCH_TICKS: i64 = 116_444_736_000_000_000;

/// `fstat` of an open handle (also an `O_PATH` one): a link (name-surrogate reparse point) is `S_IFLNK`.
pub fn fstat(fd: BorrowedFd) -> io::Result<sys::stat> {
    // SAFETY: plain data, filled by the call.
    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    // SAFETY: a valid handle and out pointer.
    if unsafe { GetFileInformationByHandle(raw(fd), &mut info) } == 0 {
        return Err(win32_error(
            io::Error::last_os_error().raw_os_error().unwrap_or(0),
        ));
    }
    let attributes = info.dwFileAttributes;
    let tag = if attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        tag_info(fd)?.ReparseTag
    } else {
        0
    };
    let kind = if is_link(attributes, tag) {
        S_IFLNK
    } else if attributes & FILE_ATTRIBUTE_DIRECTORY != 0 {
        S_IFDIR
    } else {
        S_IFREG
    };
    let perm = match (kind, attributes & FILE_ATTRIBUTE_READONLY != 0) {
        (S_IFDIR, _) => 0o777,
        (_, true) => 0o444,
        _ => 0o666,
    };
    let ticks = (i64::from(info.ftLastWriteTime.dwHighDateTime) << 32
        | i64::from(info.ftLastWriteTime.dwLowDateTime))
        - EPOCH_TICKS;
    Ok(sys::stat {
        st_mode: kind | perm,
        st_size: (i64::from(info.nFileSizeHigh) << 32) | i64::from(info.nFileSizeLow),
        st_mtime: ticks.div_euclid(10_000_000),
        st_mtime_nsec: ticks.rem_euclid(10_000_000) * 100,
        st_dev: u64::from(info.dwVolumeSerialNumber),
        st_ino: (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow),
        st_nlink: u64::from(info.nNumberOfLinks),
    })
}

/// `lstat` of `name` in `dir` (a link is described itself).
pub fn lstat_at(dir: BorrowedFd, name: &OsStr) -> io::Result<sys::stat> {
    fstat(openat(dir, name, O_PATH | O_NOFOLLOW, 0)?.as_fd())
}

/// Opens `name` in `dir` without following a link there.
pub fn open_child(dir: BorrowedFd, name: &OsStr, flags: sys::c_int) -> io::Result<OwnedFd> {
    openat(dir, name, flags | O_NOFOLLOW, 0)
}

/// Creates file `name` in `dir` exclusively (never through a link).
pub fn create_new(
    dir: BorrowedFd,
    name: &OsStr,
    flags: sys::c_int,
    mode: sys::mode_t,
) -> io::Result<File> {
    openat(dir, name, flags | O_CREAT | O_EXCL | O_NOFOLLOW, mode)
        .map(File::from)
        .map_err(|e| {
            // A folder in the name's place is reported as `ERROR_DIRECTORY_NOT_SUPPORTED` (the create asks for a
            // non-directory file); it is something there all the same, `EEXIST` as `O_EXCL` gives on Unix.
            if e.raw_os_error() == Some(sys::EISDIR) {
                errno(sys::EEXIST)
            } else {
                e
            }
        })
}

/// Creates directory `name` in `dir` (no permission bits on Windows).
pub fn mkdir_at(dir: BorrowedFd, name: &OsStr, _mode: sys::mode_t) -> io::Result<()> {
    let name = wide(name);
    if !valid_name(&name) {
        return Err(errno(sys::EINVAL));
    }
    nt_open(
        raw(dir),
        &name,
        FILE_LIST_DIRECTORY,
        FILE_CREATE,
        FILE_DIRECTORY_FILE | FILE_OPEN_REPARSE_POINT,
    )
    .map(drop)
}

/// The entry `name` in `dir` itself (a link not followed), opened for `access`.
fn entry(dir: BorrowedFd, name: &OsStr, access: u32, options: u32) -> io::Result<OwnedHandle> {
    let name = wide(name);
    if !valid_name(&name) {
        return Err(errno(sys::EINVAL));
    }
    nt_open(
        raw(dir),
        &name,
        access | FILE_READ_ATTRIBUTES,
        FILE_OPEN,
        options | FILE_OPEN_REPARSE_POINT,
    )
}

/// A `FILE_RENAME_INFORMATION` / `FILE_LINK_INFORMATION` buffer: flags (or the replace boolean), the target
/// directory's handle and the new name, in a buffer aligned for the structure. Its length is never below the
/// structure's own size: NT refuses a shorter one (`STATUS_INFO_LENGTH_MISMATCH`), which a one-character name (the
/// header and two bytes, 22 of the structure's 24) would otherwise be.
fn name_info(flags: u32, dir: HANDLE, name: &[u16]) -> io::Result<(Vec<u64>, u32)> {
    let header = std::mem::offset_of!(FILE_RENAME_INFORMATION, FileName);
    let size = (header + name.len() * 2).max(std::mem::size_of::<FILE_RENAME_INFORMATION>());
    let mut buf = vec![0u64; size.div_ceil(8)];
    let info = buf.as_mut_ptr().cast::<FILE_RENAME_INFORMATION>();
    // SAFETY: `buf` is zeroed, 8-byte aligned and holds the header and the name; FILE_LINK_INFORMATION has the same
    // layout.
    unsafe {
        (*info).Anonymous.Flags = flags;
        (*info).RootDirectory = dir;
        (*info).FileNameLength =
            u32::try_from(name.len() * 2).map_err(|_| errno(sys::ENAMETOOLONG))?;
        std::ptr::copy_nonoverlapping(
            name.as_ptr(),
            buf.as_mut_ptr().cast::<u8>().add(header).cast(),
            name.len(),
        );
    }
    Ok((buf, size as u32))
}

fn set_info(h: &OwnedHandle, buf: &mut [u64], len: u32, class: i32) -> NTSTATUS {
    let mut io_status = IO_STATUS_BLOCK::default();
    // SAFETY: a valid handle and a buffer of `len` bytes holding the class's structure.
    unsafe {
        NtSetInformationFile(
            h.as_raw_handle(),
            &mut io_status,
            buf.as_mut_ptr().cast(),
            len,
            class,
        )
    }
}

/// Whether an `…Ex` information class is missing (an older Windows, FAT) and the plain one should be tried.
fn unsupported(status: NTSTATUS) -> bool {
    matches!(
        status,
        STATUS_INVALID_INFO_CLASS
            | STATUS_NOT_SUPPORTED
            | STATUS_NOT_IMPLEMENTED
            | STATUS_INVALID_PARAMETER
    )
}

/// Renames `from` in `from_dir` to `to` in `to_dir`; `noreplace` never replaces an existing `to`.
pub fn rename_at(
    from_dir: BorrowedFd,
    from: &OsStr,
    to_dir: BorrowedFd,
    to: &OsStr,
    noreplace: bool,
) -> io::Result<()> {
    let to = wide(to);
    if !valid_name(&to) {
        return Err(errno(sys::EINVAL));
    }
    let h = entry(from_dir, from, DELETE, 0)?;
    let replace = if noreplace {
        0
    } else {
        FILE_RENAME_REPLACE_IF_EXISTS
    };
    let (mut buf, len) = name_info(replace | FILE_RENAME_POSIX_SEMANTICS, raw(to_dir), &to)?;
    let status = set_info(&h, &mut buf, len, FileRenameInformationEx);
    if !unsupported(status) {
        return check(status);
    }
    // The plain class: a boolean ReplaceIfExists in the same place.
    let (mut buf, len) = name_info(u32::from(!noreplace), raw(to_dir), &to)?;
    check(set_info(&h, &mut buf, len, FileRenameInformation))
}

/// Makes `to` in `to_dir` a hard link to `from` in `from_dir` (a link at `from` is linked itself); never replaces.
pub fn link_at(
    from_dir: BorrowedFd,
    from: &OsStr,
    to_dir: BorrowedFd,
    to: &OsStr,
) -> io::Result<()> {
    let to = wide(to);
    if !valid_name(&to) {
        return Err(errno(sys::EINVAL));
    }
    // FILE_WRITE_ATTRIBUTES, as CreateHardLinkW opens the existing file: a new name changes its link count.
    let h = entry(from_dir, from, FILE_WRITE_ATTRIBUTES, 0)?;
    let _ = std::mem::size_of::<FILE_LINK_INFORMATION>();
    let (mut buf, len) = name_info(FILE_LINK_POSIX_SEMANTICS, raw(to_dir), &to)?;
    let status = set_info(&h, &mut buf, len, FileLinkInformationEx);
    if !unsupported(status) {
        return check(status);
    }
    let (mut buf, len) = name_info(0, raw(to_dir), &to)?;
    check(set_info(&h, &mut buf, len, FileLinkInformation))
}

/// Removes `name` in `dir`: an empty directory when `is_dir`, else a file or link (a link to a directory included).
pub fn remove_at(dir: BorrowedFd, name: &OsStr, is_dir: bool) -> io::Result<()> {
    let h = entry(
        dir,
        name,
        DELETE,
        if is_dir { FILE_DIRECTORY_FILE } else { 0 },
    )?;
    let kind = fstat(h.as_fd())?.st_mode & S_IFMT;
    match (is_dir, kind) {
        (false, S_IFDIR) => return Err(errno(sys::EISDIR)),
        (true, S_IFLNK) => return Err(errno(sys::ENOTDIR)),
        _ => {}
    }
    let mut ex = FILE_DISPOSITION_INFORMATION_EX {
        Flags: FILE_DISPOSITION_DELETE
            | FILE_DISPOSITION_POSIX_SEMANTICS
            | FILE_DISPOSITION_IGNORE_READONLY_ATTRIBUTE,
    };
    let mut io_status = IO_STATUS_BLOCK::default();
    // SAFETY: a valid handle and the class's structure.
    let status = unsafe {
        NtSetInformationFile(
            h.as_raw_handle(),
            &mut io_status,
            (&mut ex as *mut FILE_DISPOSITION_INFORMATION_EX).cast(),
            std::mem::size_of::<FILE_DISPOSITION_INFORMATION_EX>() as u32,
            FileDispositionInformationEx,
        )
    };
    if !unsupported(status) {
        return check(status);
    }
    let mut plain = FILE_DISPOSITION_INFORMATION { DeleteFile: true };
    // SAFETY: as above.
    check(unsafe {
        NtSetInformationFile(
            h.as_raw_handle(),
            &mut io_status,
            (&mut plain as *mut FILE_DISPOSITION_INFORMATION).cast(),
            std::mem::size_of::<FILE_DISPOSITION_INFORMATION>() as u32,
            FileDispositionInformation,
        )
    })
}

/// Creating a symbolic link needs a privilege (or Developer Mode) on Windows: not offered.
pub fn symlink_at(_target: &Path, _dir: BorrowedFd, _name: &OsStr) -> io::Result<()> {
    Err(errno(sys::EOPNOTSUPP))
}

/// The target of link `name` in `dir` (`""`: `dir` is the link's own handle): a symbolic link's text (relative, or the
/// absolute path it names), a junction's or mount point's absolute path. Another reparse point is `EINVAL`.
pub fn readlink_at(dir: BorrowedFd, name: &OsStr) -> io::Result<PathBuf> {
    let own;
    let h = if name.is_empty() {
        dir
    } else {
        own = openat(dir, name, O_PATH | O_NOFOLLOW, 0)?;
        own.as_fd()
    };
    let mut buf = vec![0u8; 16 * 1024];
    let mut len = 0u32;
    // SAFETY: a valid handle, no input, an output buffer of its length.
    let ok = unsafe {
        DeviceIoControl(
            raw(h),
            FSCTL_GET_REPARSE_POINT,
            std::ptr::null(),
            0,
            buf.as_mut_ptr().cast(),
            buf.len() as u32,
            &mut len,
            std::ptr::null_mut(),
        )
    };
    if ok == 0 {
        // Not a reparse point at all: EINVAL, as readlink(2) on a file.
        let code = io::Error::last_os_error().raw_os_error().unwrap_or(0);
        return Err(if code == 4390 {
            errno(sys::EINVAL)
        } else {
            win32_error(code)
        });
    }
    parse_reparse(&buf[..len as usize])
}

/// The path in a `REPARSE_DATA_BUFFER` of a symbolic link or a mount point.
fn parse_reparse(data: &[u8]) -> io::Result<PathBuf> {
    let u16_at = |i: usize| -> io::Result<u16> {
        data.get(i..i + 2)
            .map(|b| u16::from_le_bytes([b[0], b[1]]))
            .ok_or_else(|| errno(sys::EINVAL))
    };
    let tag = u32::from_le_bytes(
        data.get(0..4)
            .ok_or_else(|| errno(sys::EINVAL))?
            .try_into()
            .unwrap_or_default(),
    );
    // Header: tag (4), data length (2), reserved (2); then the offsets and lengths of the two names (2 each).
    let (subst_off, subst_len, print_off, print_len) =
        (u16_at(8)?, u16_at(10)?, u16_at(12)?, u16_at(14)?);
    let (path_buffer, relative) = match tag {
        IO_REPARSE_TAG_SYMLINK => {
            let flags = u32::from_le_bytes(
                data.get(16..20)
                    .ok_or_else(|| errno(sys::EINVAL))?
                    .try_into()
                    .unwrap_or_default(),
            );
            (20, flags & SYMLINK_FLAG_RELATIVE != 0)
        }
        IO_REPARSE_TAG_MOUNT_POINT => (16, false),
        _ => return Err(errno(sys::EINVAL)),
    };
    // A relative link's text is its substitute name; an absolute one is read from its print name (`C:\…`, not the
    // NT form `\??\C:\…`), falling back to the substitute name.
    let (off, len) = if relative || print_len == 0 {
        (subst_off, subst_len)
    } else {
        (print_off, print_len)
    };
    let start = path_buffer + usize::from(off);
    let bytes = data
        .get(start..start + usize::from(len))
        .ok_or_else(|| errno(sys::EINVAL))?;
    let units: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|b| u16::from_le_bytes([b[0], b[1]]))
        .collect();
    Ok(PathBuf::from(OsString::from_wide(&units)))
}

/// At most `max` entries of directory `dir` (without `.` and `..`), with their types; `stop` is polled every 1024.
pub fn entries(dir: BorrowedFd, max: usize, stop: &dyn Fn() -> bool) -> io::Result<Entries> {
    let listing = nt_open(
        raw(dir),
        &[],
        FILE_LIST_DIRECTORY | FILE_TRAVERSE,
        FILE_OPEN,
        FILE_DIRECTORY_FILE,
    )?;
    let mut buf = vec![0u64; 64 * 1024 / 8];
    let mut out = Entries::default();
    let mut read = 0usize;
    let mut class = FileIdBothDirectoryRestartInfo;
    loop {
        // SAFETY: a directory handle and a buffer of its length, 8-byte aligned for the structures.
        let ok = unsafe {
            GetFileInformationByHandleEx(
                listing.as_raw_handle(),
                class,
                buf.as_mut_ptr().cast(),
                (buf.len() * 8) as u32,
            )
        };
        class = FileIdBothDirectoryInfo;
        if ok == 0 {
            let code = io::Error::last_os_error().raw_os_error().unwrap_or(0);
            return if code == ERROR_NO_MORE_FILES as i32 {
                Ok(out)
            } else {
                Err(win32_error(code))
            };
        }
        let base = buf.as_ptr().cast::<u8>();
        let mut offset = 0usize;
        loop {
            // SAFETY: the system filled the buffer with a chain of entries; `offset` follows NextEntryOffset within it.
            let item = unsafe { &*base.add(offset).cast::<FILE_ID_BOTH_DIR_INFO>() };
            let name_ptr = std::ptr::addr_of!(item.FileName).cast::<u16>();
            // SAFETY: FileNameLength bytes of name follow the structure inside the buffer.
            let name =
                unsafe { std::slice::from_raw_parts(name_ptr, item.FileNameLength as usize / 2) };
            read += 1;
            if read % 1024 == 1023 && stop() {
                out.stopped = true;
                return Ok(out);
            }
            let dot = u16::from(b'.');
            if name != [dot] && name != [dot, dot] {
                if out.entries.len() == max {
                    out.more = true;
                    return Ok(out);
                }
                let attributes = item.FileAttributes;
                // With FILE_ATTRIBUTE_REPARSE_POINT, EaSize holds the reparse tag.
                let kind = if is_link(attributes, item.EaSize) {
                    S_IFLNK
                } else if attributes & FILE_ATTRIBUTE_DIRECTORY != 0 {
                    S_IFDIR
                } else {
                    S_IFREG
                };
                out.entries.push(Entry {
                    name: OsString::from_wide(name),
                    kind: Some(kind),
                });
            }
            if item.NextEntryOffset == 0 {
                break;
            }
            offset += item.NextEntryOffset as usize;
        }
    }
}

/// NTFS journals directory changes; nothing to flush (callers ignore the result anyway).
pub fn sync_dir(_dir: BorrowedFd) -> io::Result<()> {
    Ok(())
}

/// Windows keeps no Unix permission bits: Kodare's private files live in per-user folders, private by their ACL.
pub fn fchmod(_fd: BorrowedFd, _mode: sys::mode_t) -> io::Result<()> {
    Ok(())
}

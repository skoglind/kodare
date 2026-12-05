//! Small helpers the Windows twins share (TASK-000132): wide strings, the user a process runs as, COM on a thread.
//! Not used by `kodare-statusline` (its included files are self-contained).

use std::ffi::{OsStr, OsString};
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};

use windows_sys::Win32::Foundation::{LocalFree, HANDLE};
use windows_sys::Win32::Security::Authorization::ConvertSidToStringSidW;
use windows_sys::Win32::Security::{
    GetLengthSid, GetTokenInformation, IsValidSid, TokenUser, TOKEN_QUERY, TOKEN_USER,
};
use windows_sys::Win32::System::Com::{
    CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
};
use windows_sys::Win32::System::Threading::{
    GetCurrentProcess, OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION,
};

/// `s` as a NUL-terminated UTF-16 string.
pub fn wide(s: impl AsRef<OsStr>) -> Vec<u16> {
    s.as_ref().encode_wide().chain(std::iter::once(0)).collect()
}

/// The UTF-16 text in `buf` up to its first NUL (or all of it).
pub fn from_wide(buf: &[u16]) -> OsString {
    let end = buf.iter().position(|c| *c == 0).unwrap_or(buf.len());
    OsString::from_wide(&buf[..end])
}

/// Owns `h` when it is a real handle (not null, not `INVALID_HANDLE_VALUE`).
///
/// # Safety
/// `h` is null, `INVALID_HANDLE_VALUE`, or a handle the caller owns and hands over (nothing else closes it).
pub unsafe fn owned(h: HANDLE) -> Option<OwnedHandle> {
    if h.is_null() || h == windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE {
        return None;
    }
    // SAFETY: the caller's contract.
    Some(unsafe { OwnedHandle::from_raw_handle(h) })
}

/// The raw handle of `h` for a call.
pub fn raw(h: &OwnedHandle) -> HANDLE {
    h.as_raw_handle()
}

/// The user (SID, as bytes) of the process behind `process` (a handle with query access).
fn token_user(process: HANDLE) -> Option<Vec<u8>> {
    let mut token: HANDLE = std::ptr::null_mut();
    // SAFETY: a process handle and a writable handle slot.
    if unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) } == 0 {
        return None;
    }
    // SAFETY: a fresh token handle that nothing else owns.
    let token = unsafe { owned(token) }?;
    let mut len: u32 = 0;
    // SAFETY: a null buffer asks for the size.
    unsafe { GetTokenInformation(raw(&token), TokenUser, std::ptr::null_mut(), 0, &mut len) };
    if (len as usize) < std::mem::size_of::<TOKEN_USER>() {
        return None;
    }
    // u64 units: TOKEN_USER holds a pointer.
    let mut buf = vec![0u64; (len as usize).div_ceil(8)];
    // SAFETY: `buf` is writable for `len` bytes.
    if unsafe {
        GetTokenInformation(
            raw(&token),
            TokenUser,
            buf.as_mut_ptr().cast(),
            len,
            &mut len,
        )
    } == 0
    {
        return None;
    }
    // SAFETY: on success the buffer starts with a TOKEN_USER whose SID points into `buf`.
    let sid = unsafe { (*buf.as_ptr().cast::<TOKEN_USER>()).User.Sid };
    // SAFETY: the SID GetTokenInformation returned, inside `buf`.
    if unsafe { IsValidSid(sid) } == 0 {
        return None;
    }
    // SAFETY: as above; GetLengthSid reads the valid SID's header.
    let n = unsafe { GetLengthSid(sid) } as usize;
    // SAFETY: a valid SID of `n` bytes.
    Some(unsafe { std::slice::from_raw_parts(sid.cast::<u8>(), n) }.to_vec())
}

/// The user this process runs as (its SID's bytes).
pub fn own_user() -> Option<Vec<u8>> {
    // SAFETY: the pseudo handle of this process; it needs no closing.
    token_user(unsafe { GetCurrentProcess() })
}

/// The user process `pid` runs as; None when it is gone or its token cannot be read (another user's).
pub fn user_of(pid: u32) -> Option<Vec<u8>> {
    // SAFETY: OpenProcess has no memory preconditions; its handle is fresh and ours.
    let h = unsafe { owned(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid)) }?;
    token_user(raw(&h))
}

/// Whether process `pid` runs as this process's user.
pub fn same_user(pid: u32) -> bool {
    match (own_user(), user_of(pid)) {
        (Some(me), Some(them)) => me == them,
        _ => false,
    }
}

/// A SID's text form (`S-1-5-21-…`).
pub fn sid_string(sid: &[u8]) -> Option<String> {
    let mut text: *mut u16 = std::ptr::null_mut();
    // SAFETY: `sid` holds a valid SID (from `token_user`); the call allocates `text`, freed below with LocalFree.
    if unsafe { ConvertSidToStringSidW(sid.as_ptr().cast_mut().cast(), &mut text) } == 0 {
        return None;
    }
    // SAFETY: a NUL-terminated string the call allocated.
    let len = (0..).take_while(|&i| unsafe { *text.add(i) } != 0).count();
    // SAFETY: `len` characters before the NUL.
    let out = String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(text, len) });
    // SAFETY: allocated by ConvertSidToStringSidW with LocalAlloc.
    unsafe { LocalFree(text.cast()) };
    Some(out)
}

/// COM on this thread (single-threaded apartment, as the shell's calls want) for as long as it lives.
pub struct Com {
    owned: bool,
}

impl Com {
    /// Initialises COM here; a thread already in another apartment keeps it (the shell calls work there too).
    pub fn init() -> Com {
        // SAFETY: CoInitializeEx with a null reserved pointer; balanced by CoUninitialize on drop when it succeeded.
        let hr = unsafe {
            CoInitializeEx(
                std::ptr::null(),
                (COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) as u32,
            )
        };
        Com { owned: hr >= 0 }
    }
}

impl Drop for Com {
    fn drop(&mut self) {
        if self.owned {
            // SAFETY: balances the successful CoInitializeEx of `init` on this thread.
            unsafe { CoUninitialize() };
        }
    }
}

/// An HRESULT as text (`0x80070002` and the system's message for it).
pub fn hresult(hr: i32) -> String {
    format!(
        "{} (0x{:08X})",
        std::io::Error::from_raw_os_error(hr),
        hr as u32
    )
}

/// A registry hive.
#[derive(Debug, Clone, Copy)]
pub enum Hive {
    CurrentUser,
    LocalMachine,
}

impl Hive {
    fn key(self) -> windows_sys::Win32::System::Registry::HKEY {
        use windows_sys::Win32::System::Registry::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
        match self {
            Hive::CurrentUser => HKEY_CURRENT_USER,
            Hive::LocalMachine => HKEY_LOCAL_MACHINE,
        }
    }
}

/// A `REG_DWORD` value of `subkey` under `root`; None when it is missing.
pub fn reg_dword(root: Hive, subkey: &str, value: &str) -> Option<u32> {
    use windows_sys::Win32::System::Registry::{RegGetValueW, RRF_RT_REG_DWORD};
    let (subkey, value) = (wide(subkey), wide(value));
    let mut data: u32 = 0;
    let mut size = std::mem::size_of::<u32>() as u32;
    // SAFETY: NUL-terminated names and a writable DWORD of `size` bytes.
    let rc = unsafe {
        RegGetValueW(
            root.key(),
            subkey.as_ptr(),
            value.as_ptr(),
            RRF_RT_REG_DWORD,
            std::ptr::null_mut(),
            std::ptr::addr_of_mut!(data).cast(),
            &mut size,
        )
    };
    (rc == 0).then_some(data)
}

/// A `REG_SZ` value of `subkey` under `root`; None when it is missing.
pub fn reg_string(root: Hive, subkey: &str, value: &str) -> Option<String> {
    use windows_sys::Win32::System::Registry::{RegGetValueW, RRF_RT_REG_SZ};
    let (subkey, value) = (wide(subkey), wide(value));
    let mut buf = vec![0u16; 512];
    let mut size = (buf.len() * 2) as u32;
    // SAFETY: NUL-terminated names and a writable buffer of `size` bytes (RegGetValueW NUL-terminates it).
    let rc = unsafe {
        RegGetValueW(
            root.key(),
            subkey.as_ptr(),
            value.as_ptr(),
            RRF_RT_REG_SZ,
            std::ptr::null_mut(),
            buf.as_mut_ptr().cast(),
            &mut size,
        )
    };
    if rc != 0 {
        return None;
    }
    let text = from_wide(&buf).to_string_lossy().trim().to_owned();
    (!text.is_empty()).then_some(text)
}

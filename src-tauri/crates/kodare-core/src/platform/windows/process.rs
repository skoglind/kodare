//! Process inspection through the Toolhelp snapshot and process handles, which Windows grants for
//! the user's own processes. Windows has no POSIX sessions, process groups, controlling terminals
//! or signals, and another process's working folder is in that process's own memory: the terminals
//! do without.

use std::ffi::OsString;
use std::os::windows::ffi::OsStringExt;
use std::os::windows::io::{FromRawHandle, OwnedHandle};
use std::path::PathBuf;

use windows_sys::Win32::Foundation::{FILETIME, HANDLE, INVALID_HANDLE_VALUE, UNICODE_STRING};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows_sys::Win32::System::ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};
use windows_sys::Win32::System::Threading::{
    GetCurrentProcess, GetProcessTimes, OpenProcess, QueryFullProcessImageNameW,
    PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};

/// 100-nanosecond intervals from 1601-01-01 (`FILETIME`'s epoch) to 1970-01-01.
const FILETIME_UNIX_EPOCH: u64 = 116_444_736_000_000_000;

/// Of the browser process and its renderer, GPU and utility children.
const WEBVIEW2_EXE: &str = "msedgewebview2.exe";

/// None when it is gone or not the user's.
fn open(pid: u32) -> Option<OwnedHandle> {
    if pid == 0 {
        return None;
    }
    // SAFETY: OpenProcess has no memory preconditions; it returns null on failure.
    let h = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if h.is_null() {
        return None;
    }
    // SAFETY: a fresh handle that nothing else owns.
    Some(unsafe { OwnedHandle::from_raw_handle(h) })
}

fn raw(h: &OwnedHandle) -> HANDLE {
    std::os::windows::io::AsRawHandle::as_raw_handle(h)
}

pub fn pids() -> impl Iterator<Item = i32> {
    table()
        .into_iter()
        .filter_map(|(pid, _, _)| i32::try_from(pid).ok())
}

/// Its arguments as Windows splits them, each in UTF-8 and ended by a NUL; None when it is gone or
/// not the user's.
pub fn cmdline(pid: i32) -> Option<Vec<u8>> {
    let line = command_line(u32::try_from(pid).ok()?)?;
    let mut out = Vec::new();
    for arg in split_command_line(&line) {
        out.extend_from_slice(arg.to_string_lossy().as_bytes());
        out.push(0);
    }
    Some(out)
}

/// As the process was given it (UTF-16). `NtQueryInformationProcess` class 60: Windows 8.1 and
/// later; Wine 10 does not have it.
fn command_line(pid: u32) -> Option<Vec<u16>> {
    use windows_sys::Wdk::System::Threading::{
        NtQueryInformationProcess, ProcessCommandLineInformation,
    };
    if pid == std::process::id() {
        // This process's own: no handle needed (and Wine, which lacks class 60, answers it too).
        // SAFETY: GetCommandLineW returns this process's NUL-terminated command line, valid for its life.
        let line = unsafe { windows_sys::Win32::System::Environment::GetCommandLineW() };
        // SAFETY: NUL-terminated, as above.
        let len = (0..).take_while(|&i| unsafe { *line.add(i) } != 0).count();
        // SAFETY: `len` characters before the NUL.
        return Some(unsafe { std::slice::from_raw_parts(line, len) }.to_vec());
    }
    let h = open(pid)?;
    // A first guess, then the size the call asks for; at most 32 767 characters.
    let mut size: u32 = 4096;
    for _ in 0..2 {
        // u64 units: the buffer starts with a UNICODE_STRING, which needs pointer alignment.
        let mut buf = vec![0u64; (size as usize).div_ceil(8)];
        let mut needed: u32 = 0;
        // SAFETY: `buf` is writable for at least `size` bytes.
        let status = unsafe {
            NtQueryInformationProcess(
                raw(&h),
                ProcessCommandLineInformation,
                buf.as_mut_ptr().cast(),
                size,
                &mut needed,
            )
        };
        if status >= 0 {
            // SAFETY: on success the buffer starts with a UNICODE_STRING whose `Buffer` points into `buf` itself.
            let us = unsafe { &*buf.as_ptr().cast::<UNICODE_STRING>() };
            if us.Buffer.is_null() {
                return Some(Vec::new());
            }
            let chars = usize::from(us.Length) / 2;
            // SAFETY: `Buffer` holds `Length` bytes inside `buf`, which lives until the copy is made.
            return Some(unsafe { std::slice::from_raw_parts(us.Buffer, chars) }.to_vec());
        }
        if needed <= size {
            return None;
        }
        size = needed;
    }
    None
}

/// As the Microsoft C runtime does: the program name runs to the next space, or within quotes to
/// the next quote. After it `2n` backslashes before a quote are `n` backslashes (the quote groups),
/// `2n + 1` are `n` and a literal quote, a doubled quote inside quotes is a literal quote, and
/// other backslashes are literal.
pub fn split_command_line(line: &[u16]) -> Vec<OsString> {
    const QUOTE: u16 = b'"' as u16;
    const BACKSLASH: u16 = b'\\' as u16;
    let space = |c: u16| c == u16::from(b' ') || c == u16::from(b'\t');
    let mut args = Vec::new();
    let mut i = 0;
    // The program name.
    let mut name = Vec::new();
    if line.first() == Some(&QUOTE) {
        i = 1;
        while i < line.len() && line[i] != QUOTE {
            name.push(line[i]);
            i += 1;
        }
        i += 1;
    } else {
        while i < line.len() && !space(line[i]) {
            name.push(line[i]);
            i += 1;
        }
    }
    if line.is_empty() {
        return args;
    }
    args.push(OsString::from_wide(&name));
    loop {
        while i < line.len() && space(line[i]) {
            i += 1;
        }
        if i >= line.len() {
            return args;
        }
        let mut arg = Vec::new();
        let mut quoted = false;
        while i < line.len() {
            let c = line[i];
            if c == BACKSLASH {
                let start = i;
                while i < line.len() && line[i] == BACKSLASH {
                    i += 1;
                }
                let n = i - start;
                if line.get(i) == Some(&QUOTE) {
                    arg.extend(std::iter::repeat_n(BACKSLASH, n / 2));
                    if n % 2 == 1 {
                        arg.push(QUOTE);
                        i += 1;
                    }
                } else {
                    arg.extend(std::iter::repeat_n(BACKSLASH, n));
                }
            } else if c == QUOTE {
                if quoted && line.get(i + 1) == Some(&QUOTE) {
                    arg.push(QUOTE);
                    i += 2;
                } else {
                    quoted = !quoted;
                    i += 1;
                }
            } else if space(c) && !quoted {
                break;
            } else {
                arg.push(c);
                i += 1;
            }
        }
        args.push(OsString::from_wide(&arg));
    }
}

/// None when it is gone or not the user's.
pub fn exe(pid: u32) -> Option<PathBuf> {
    let h = open(pid)?;
    let mut buf = vec![0u16; 32_768];
    let mut len = buf.len() as u32;
    // SAFETY: `buf` is writable for `len` characters; `len` gets the length written.
    let ok = unsafe {
        QueryFullProcessImageNameW(raw(&h), PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut len)
    };
    if ok == 0 {
        return None;
    }
    buf.truncate(len as usize);
    Some(PathBuf::from(OsString::from_wide(&buf)))
}

/// Milliseconds since the Unix epoch.
pub fn filetime_ms(ft: FILETIME) -> Option<i64> {
    let ticks = (u64::from(ft.dwHighDateTime) << 32) | u64::from(ft.dwLowDateTime);
    i64::try_from(ticks.checked_sub(FILETIME_UNIX_EPOCH)? / 10_000).ok()
}

/// In milliseconds since the epoch.
fn created_ms(h: HANDLE) -> Option<i64> {
    let zero = FILETIME {
        dwLowDateTime: 0,
        dwHighDateTime: 0,
    };
    let (mut created, mut exited, mut kernel, mut user) = (zero, zero, zero, zero);
    // SAFETY: a valid process handle and four writable FILETIMEs.
    let ok = unsafe { GetProcessTimes(h, &mut created, &mut exited, &mut kernel, &mut user) };
    if ok == 0 {
        return None;
    }
    filetime_ms(created)
}

pub fn own_age_ms() -> Option<u64> {
    // SAFETY: the pseudo handle of this process; it needs no closing.
    let started = created_ms(unsafe { GetCurrentProcess() })?;
    u64::try_from(crate::time::now_ms().checked_sub(started)?).ok()
}

/// In milliseconds since the epoch; None when it is gone or not the user's.
pub fn started_at_ms(pid: u32) -> Option<i64> {
    let h = open(pid)?;
    created_ms(raw(&h))
}

/// The working set; `pid` None: this process.
pub fn resident_kib(pid: Option<u32>) -> Option<u64> {
    let owned;
    let h = match pid {
        Some(p) => {
            owned = open(p)?;
            raw(&owned)
        }
        // SAFETY: the pseudo handle of this process; it needs no closing.
        None => unsafe { GetCurrentProcess() },
    };
    // SAFETY: an all-zero PROCESS_MEMORY_COUNTERS is valid plain data.
    let mut counters: PROCESS_MEMORY_COUNTERS = unsafe { std::mem::zeroed() };
    counters.cb = std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
    // SAFETY: a valid process handle and a counters struct of `cb` bytes.
    let ok = unsafe { GetProcessMemoryInfo(h, &mut counters, counters.cb) };
    (ok != 0).then_some(counters.WorkingSetSize as u64 / 1024)
}

/// Pid, parent pid and executable name (`kodare.exe`).
pub fn table() -> Vec<(u32, u32, String)> {
    // SAFETY: CreateToolhelp32Snapshot has no memory preconditions.
    let snap = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snap == INVALID_HANDLE_VALUE || snap.is_null() {
        return Vec::new();
    }
    // SAFETY: a fresh handle that nothing else owns.
    let snap = unsafe { OwnedHandle::from_raw_handle(snap) };
    let mut out = Vec::new();
    // SAFETY: an all-zero PROCESSENTRY32W is valid plain data; `dwSize` is set before the first call.
    let mut entry: PROCESSENTRY32W = unsafe { std::mem::zeroed() };
    entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
    // SAFETY: a snapshot handle and an entry of `dwSize` bytes.
    let mut more = unsafe { Process32FirstW(raw(&snap), &mut entry) } != 0;
    while more {
        let len = entry
            .szExeFile
            .iter()
            .position(|c| *c == 0)
            .unwrap_or(entry.szExeFile.len());
        out.push((
            entry.th32ProcessID,
            entry.th32ParentProcessID,
            String::from_utf16_lossy(&entry.szExeFile[..len]),
        ));
        // SAFETY: as above.
        more = unsafe { Process32NextW(raw(&snap), &mut entry) } != 0;
    }
    out
}

/// WebView2's processes below Kodare: the browser process is Kodare's child, the others its.
pub fn webkit_helpers() -> Vec<u32> {
    super::process_tree::named_below(&table(), std::process::id(), |name| {
        name.eq_ignore_ascii_case(WEBVIEW2_EXE)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn split(line: &str) -> Vec<String> {
        let wide: Vec<u16> = line.encode_utf16().collect();
        split_command_line(&wide)
            .into_iter()
            .map(|a| a.to_string_lossy().into_owned())
            .collect()
    }

    #[test]
    fn a_command_line_splits_as_the_c_runtime_splits_it() {
        assert_eq!(
            split(r#""C:\Program Files\nodejs\node.exe" cli.js --x"#),
            [r"C:\Program Files\nodejs\node.exe", "cli.js", "--x"]
        );
        assert_eq!(split(r#"a.exe "b c" d"#), ["a.exe", "b c", "d"]);
        assert_eq!(
            split(r#"a.exe \"b \\"c d" e\\f"#),
            ["a.exe", "\"b", r"\c d", r"e\\f"]
        );
        assert_eq!(split(r#"a.exe "x""y""#), ["a.exe", "x\"y"]);
        assert_eq!(split("a.exe\t  b   "), ["a.exe", "b"]);
        assert_eq!(split(r"C:\a\b.exe"), [r"C:\a\b.exe"]);
        assert!(split("").is_empty());
    }

    /// The system's own calls: that they are declared right, only a run on it can tell.
    #[test]
    fn this_process_is_found_with_its_program_and_its_start() {
        let me = std::process::id();
        let real = |p: Option<PathBuf>| p.and_then(|p| p.canonicalize().ok());
        assert_eq!(real(exe(me)), real(std::env::current_exe().ok()));
        assert!(cmdline(me as i32).is_some_and(|c| c.ends_with(b"\0")));
        assert!(resident_kib(None).is_some() && own_age_ms().is_some());
        assert!(table().iter().any(|(pid, _, _)| *pid == me));
        assert!(started_at_ms(me).is_some());
        assert_eq!(started_at_ms(u32::MAX - 7), None);
    }
}

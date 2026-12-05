//! Process inspection on Windows (TASK-000132): what `platform/process.rs` reads from Linux's `/proc`, read through
//! the Toolhelp snapshot (`CreateToolhelp32Snapshot`: every process's id, parent and executable name) and a process
//! handle (`OpenProcess` with `PROCESS_QUERY_LIMITED_INFORMATION`, which Windows grants for the user's own processes):
//! `QueryFullProcessImageNameW` for the executable, `GetProcessTimes` for the start, `GetProcessMemoryInfo` for the
//! resident memory (the working set), and `NtQueryInformationProcess(ProcessCommandLineInformation)` for the command
//! line (Windows 8.1 and later). The same functions with the same meaning, so the callers do not change. There is no
//! Flatpak on Windows (`platform::host` is always "here"), so the user's processes and Kodare's own are read alike.
//!
//! Not on Windows, each said where it is asked:
//! - **POSIX sessions, process groups and controlling terminals** ([`session_tty`], [`process_group`],
//!   [`foreground_group`], [`members`]): Windows has none of them. A terminal there is a pseudo console (ConPTY)
//!   whose processes are not marked by the system; these answer "not found" (None, empty).
//! - **Another process's working directory** ([`cwd`]): it lives in the process's own memory (its PEB), which only a
//!   debugger-style read reaches; Kodare does not do that, so it is never known (None).
//! - **Signals** ([`signal`]): the ending ones (`SIGHUP`, `SIGINT`, `SIGKILL`, `SIGTERM`) end the process
//!   (`TerminateProcess`, no handler runs); signal 0 and any other signal do nothing, as Windows has no equivalent.
//! - **The parent-death signal** ([`die_with_parent`]): there is no fork on Windows, so the hook that would call it
//!   never runs (a job object is Windows' way to end children with their parent).
//!
//! Only std and windows-sys: the `kodare-statusline` binary includes this file on Windows.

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
    GetCurrentProcess, GetProcessTimes, OpenProcess, QueryFullProcessImageNameW, TerminateProcess,
    PROCESS_ACCESS_RIGHTS, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
    PROCESS_TERMINATE,
};

/// The Unix signal numbers that end a process (`SIGHUP`, `SIGINT`, `SIGKILL`, `SIGTERM`): the callers pass Linux's
/// numbers, which the Windows C runtime does not all define.
const ENDING_SIGNALS: [i32; 4] = [1, 2, 9, 15];

/// 100-nanosecond intervals between 1601-01-01 (`FILETIME`'s epoch) and 1970-01-01.
const FILETIME_UNIX_EPOCH: u64 = 116_444_736_000_000_000;

/// The executable name of WebView2's processes (the browser process and its renderer, GPU and utility children).
const WEBVIEW2_EXE: &str = "msedgewebview2.exe";

/// A handle to process `pid` with `access`; None when it is gone or not the user's.
fn open(pid: u32, access: PROCESS_ACCESS_RIGHTS) -> Option<OwnedHandle> {
    if pid == 0 {
        return None;
    }
    // SAFETY: OpenProcess has no memory preconditions; it returns null on failure.
    let h = unsafe { OpenProcess(access, 0, pid) };
    if h.is_null() {
        return None;
    }
    // SAFETY: a fresh handle that nothing else owns.
    Some(unsafe { OwnedHandle::from_raw_handle(h) })
}

fn raw(h: &OwnedHandle) -> HANDLE {
    std::os::windows::io::AsRawHandle::as_raw_handle(h)
}

/// The ids of every process.
pub fn pids() -> impl Iterator<Item = i32> {
    table()
        .into_iter()
        .filter_map(|(pid, _, _)| i32::try_from(pid).ok())
}

/// A process's session, controlling terminal and whether it is a zombie (POSIX terms; see [`session_tty`]).
pub struct SessionTty {
    pub session: i32,
    pub tty: i32,
    pub zombie: bool,
}

/// Not on Windows: no POSIX sessions or controlling terminals (see the module). Always None.
pub fn session_tty(_pid: i32) -> Option<SessionTty> {
    None
}

/// Not on Windows: no process groups (see the module). Always None.
pub fn process_group(_pid: u32) -> Option<i32> {
    None
}

/// Not on Windows: no controlling terminal and no foreground group (see the module). Always None.
pub fn foreground_group(_pid: i32) -> Option<i32> {
    None
}

/// Not on Windows: no POSIX sessions (see the module). Always empty.
pub fn members(_sid: i32, _tty: Option<i32>) -> Vec<i32> {
    Vec::new()
}

/// Ends process `pid` for an ending signal (`TerminateProcess`, exit code 128 + the signal, as a shell reports a
/// signalled process); signal 0 and the others do nothing (see the module). A pid that is gone is ignored.
pub fn signal(pid: i32, sig: i32) {
    if !ENDING_SIGNALS.contains(&sig) {
        return;
    }
    let Some(h) = u32::try_from(pid)
        .ok()
        .and_then(|p| open(p, PROCESS_TERMINATE))
    else {
        return;
    };
    // SAFETY: a valid process handle opened with PROCESS_TERMINATE.
    unsafe {
        TerminateProcess(raw(&h), 128 + sig as u32);
    }
}

/// Not on Windows: another process's working directory cannot be read (see the module). Always None.
pub fn cwd(_pid: i32) -> Option<PathBuf> {
    None
}

/// The command line of process `pid`: its arguments as Windows splits them, each in UTF-8 and ended by a NUL (as
/// Linux's `/proc/<pid>/cmdline`); None when it is gone or not the user's.
pub fn cmdline(pid: i32) -> Option<Vec<u8>> {
    let line = command_line(u32::try_from(pid).ok()?)?;
    let mut out = Vec::new();
    for arg in split_command_line(&line) {
        out.extend_from_slice(arg.to_string_lossy().as_bytes());
        out.push(0);
    }
    Some(out)
}

/// The command line of `pid` as the process was given it (UTF-16, `NtQueryInformationProcess` class 60; Windows 8.1
/// and later — Wine 10 does not have it — and `GetCommandLineW` for this process).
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
    let h = open(pid, PROCESS_QUERY_LIMITED_INFORMATION)?;
    // A first guess, then the size the call asks for (a command line is at most 32 767 characters).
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

/// A Windows command line split into its arguments, as the Microsoft C runtime (and `CommandLineToArgvW`) splits it:
/// the program name runs to the next space, or within quotes to the next quote; after it, arguments are separated by
/// spaces and tabs, quotes group, `2n` backslashes before a quote are `n` backslashes (the quote groups), `2n + 1`
/// are `n` and a literal quote, a doubled quote inside quotes is a literal quote, and other backslashes are literal.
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

/// The executable process `pid` runs (`QueryFullProcessImageNameW`); None when it is gone or not the user's.
pub fn exe(pid: u32) -> Option<PathBuf> {
    let h = open(pid, PROCESS_QUERY_LIMITED_INFORMATION)?;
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

/// A `FILETIME` as milliseconds since the Unix epoch.
pub fn filetime_ms(ft: FILETIME) -> Option<i64> {
    let ticks = (u64::from(ft.dwHighDateTime) << 32) | u64::from(ft.dwLowDateTime);
    i64::try_from(ticks.checked_sub(FILETIME_UNIX_EPOCH)? / 10_000).ok()
}

/// When the process behind `h` started, in milliseconds since the epoch.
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

fn now_ms() -> Option<i64> {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?;
    i64::try_from(now.as_millis()).ok()
}

/// How long ago this process started, in milliseconds.
pub fn own_age_ms() -> Option<u64> {
    // SAFETY: the pseudo handle of this process; it needs no closing.
    let started = created_ms(unsafe { GetCurrentProcess() })?;
    u64::try_from(now_ms()?.checked_sub(started)?).ok()
}

/// When process `pid` started, in milliseconds since the epoch (to the millisecond, the same at every read); None when
/// it is gone or not the user's. T-INV-31b: the start of a terminal's Claude Code.
pub fn started_at_ms(pid: u32) -> Option<i64> {
    let h = open(pid, PROCESS_QUERY_LIMITED_INFORMATION)?;
    created_ms(raw(&h))
}

/// The resident memory of process `pid` (None: this process) in KiB: its working set (`GetProcessMemoryInfo`).
pub fn resident_kib(pid: Option<u32>) -> Option<u64> {
    let owned;
    let h = match pid {
        Some(p) => {
            owned = open(p, PROCESS_QUERY_LIMITED_INFORMATION)?;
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

/// Pid, parent pid and executable name (`kodare.exe`) of every process (one Toolhelp snapshot).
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

/// The pids among `table` that descend from `root` (its children, theirs, …; at most 16 steps up, so a loop in the
/// table cannot hold the walk) and whose executable name is `name` (compared without case).
pub fn descendants_named(table: &[(u32, u32, String)], root: u32, name: &str) -> Vec<u32> {
    let parent = |pid: u32| table.iter().find(|p| p.0 == pid).map(|p| p.1);
    table
        .iter()
        .filter(|(_, _, exe)| exe.eq_ignore_ascii_case(name))
        .filter(|(pid, _, _)| {
            let mut at = *pid;
            for _ in 0..16 {
                match parent(at) {
                    Some(p) if p == root => return true,
                    Some(p) if p != 0 && p != at => at = p,
                    _ => return false,
                }
            }
            false
        })
        .map(|(pid, _, _)| *pid)
        .collect()
}

/// The web view's helper processes that work for this process (as on macOS, where the diagnostics ask for them by
/// this name): WebView2's `msedgewebview2.exe` processes below Kodare (the browser process is Kodare's child, the
/// renderer, GPU and utility processes its).
pub fn webkit_helpers() -> Vec<u32> {
    descendants_named(&table(), std::process::id(), WEBVIEW2_EXE)
}

/// Nothing on Windows: there is no fork, so no child runs code between fork and exec (see the module).
pub fn die_with_parent() {}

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

    #[test]
    fn a_filetime_is_read_against_the_unix_epoch() {
        let ft = |t: u64| FILETIME {
            dwLowDateTime: t as u32,
            dwHighDateTime: (t >> 32) as u32,
        };
        assert_eq!(filetime_ms(ft(FILETIME_UNIX_EPOCH)), Some(0));
        assert_eq!(
            filetime_ms(ft(FILETIME_UNIX_EPOCH + 12_340_000)),
            Some(1234)
        );
        assert_eq!(filetime_ms(ft(0)), None);
    }

    #[test]
    fn webview2_processes_below_kodare_are_its_helpers() {
        let table = vec![
            (10, 1, "kodare.exe".to_owned()),
            (11, 10, "msedgewebview2.exe".to_owned()),
            (12, 11, "msedgewebview2.exe".to_owned()),
            (13, 1, "msedgewebview2.exe".to_owned()),
            (14, 10, "cmd.exe".to_owned()),
        ];
        assert_eq!(descendants_named(&table, 10, WEBVIEW2_EXE), [11, 12]);
    }

    #[test]
    fn this_process_is_found_and_runs_its_own_executable() {
        let me = std::process::id();
        assert!(pids().any(|p| p == me as i32));
        assert_eq!(
            exe(me).and_then(|p| p.canonicalize().ok()),
            std::env::current_exe()
                .ok()
                .and_then(|p| p.canonicalize().ok())
        );
        assert!(cmdline(me as i32).is_some_and(|c| c.ends_with(b"\0")));
        assert!(resident_kib(None).is_some());
        assert!(resident_kib(Some(me)).is_some());
        assert!(own_age_ms().is_some());
        assert!(table().iter().any(|(pid, _, _)| *pid == me));
        let started = started_at_ms(me).expect("this process's start");
        assert_eq!(started_at_ms(me), Some(started));
        assert_eq!(started_at_ms(u32::MAX - 7), None);
        assert!(session_tty(me as i32).is_none());
        assert!(cwd(me as i32).is_none());
        // Signal 0 does nothing.
        signal(me as i32, 0);
    }
}

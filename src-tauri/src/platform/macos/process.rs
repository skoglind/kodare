//! Process inspection on macOS (TASK-000023, PLAT-13): what `platform/process.rs` reads from Linux's `/proc`, read
//! through libproc (`proc_listallpids`, `proc_pidinfo`, `proc_pidpath`) and `sysctl(KERN_PROCARGS2)` instead. The same
//! functions with the same meaning, so the callers do not change:
//!
//! - a process's session is `getsid`, its terminal `proc_bsdinfo.e_tdev` (the device number, compared only with
//!   another process's), its group `pbi_pgid`, its terminal's foreground group `e_tpgid`, zombie
//!   `pbi_status == SZOMB` (libproc answers nothing for most zombies: then the process is simply not found);
//! - the working directory is `PROC_PIDVNODEPATHINFO`'s `pvi_cdir`, the command line the argument part of
//!   `KERN_PROCARGS2` (each argument ended by a NUL, as `/proc/<pid>/cmdline`), the executable `proc_pidpath`;
//! - a start time is `pbi_start_tvsec` / `pbi_start_tvusec` (to the microsecond, steady between polls), the resident
//!   memory `proc_taskinfo.pti_resident_size`.
//!
//! macOS gives these for the user's own processes; another user's answer nothing (as `/proc` hides theirs). There is no
//! Flatpak on macOS (`platform::host` is always "here"), so the user's processes and Kodare's own are read alike.
//!
//! [`die_with_parent`] has no macOS equivalent (no `PR_SET_PDEATHSIG`): it does nothing, and the statusline chain's
//! children are ended by their process group as before (PLAT-01, table 1.2).
//!
//! Only std and libc: the `kodare-statusline` binary includes this file on macOS.

use std::path::PathBuf;

/// `proc_pidinfo(pid, flavor, 0, out)` for a struct `T`; None unless it filled all of it.
fn pidinfo<T>(pid: i32, flavor: libc::c_int) -> Option<T> {
    let size = libc::c_int::try_from(std::mem::size_of::<T>()).ok()?;
    let mut out = std::mem::MaybeUninit::<T>::zeroed();
    // SAFETY: `out` is writable for `size` bytes; proc_pidinfo writes at most that many.
    let n = unsafe { libc::proc_pidinfo(pid, flavor, 0, out.as_mut_ptr().cast(), size) };
    // SAFETY: proc_pidinfo filled the whole struct (all-zero was valid plain data before).
    (n == size).then(|| unsafe { out.assume_init() })
}

fn bsdinfo(pid: i32) -> Option<libc::proc_bsdinfo> {
    pidinfo(pid, libc::PROC_PIDTBSDINFO)
}

/// The ids of every process (`proc_listallpids`).
pub fn pids() -> impl Iterator<Item = i32> {
    all_pids().into_iter()
}

fn all_pids() -> Vec<i32> {
    // SAFETY: a null buffer asks for the number of processes.
    let count = unsafe { libc::proc_listallpids(std::ptr::null_mut(), 0) };
    let Ok(count) = usize::try_from(count) else {
        return Vec::new();
    };
    // Room for processes started since the count.
    let mut buf = vec![0i32; count + 64];
    let bytes = libc::c_int::try_from(buf.len() * std::mem::size_of::<i32>()).unwrap_or(0);
    // SAFETY: `buf` is writable for `bytes` bytes.
    let n = unsafe { libc::proc_listallpids(buf.as_mut_ptr().cast(), bytes) };
    buf.truncate(usize::try_from(n).unwrap_or(0));
    buf.retain(|p| *p > 0);
    buf
}

/// A process's session, controlling terminal and whether it is a zombie.
pub struct SessionTty {
    pub session: i32,
    pub tty: i32,
    pub zombie: bool,
}

/// The session (`getsid`), the terminal's device number (`e_tdev`, -1 without one) and the zombie state.
pub fn session_tty(pid: i32) -> Option<SessionTty> {
    let info = bsdinfo(pid)?;
    // SAFETY: getsid has no memory preconditions.
    let session = unsafe { libc::getsid(pid) };
    if session < 0 {
        return None;
    }
    Some(SessionTty {
        session,
        tty: info.e_tdev as i32,
        zombie: info.pbi_status == libc::SZOMB,
    })
}

/// The process group of process `pid`; None when it is gone or not ours.
pub fn process_group(pid: u32) -> Option<i32> {
    let info = bsdinfo(i32::try_from(pid).ok()?)?;
    i32::try_from(info.pbi_pgid).ok()
}

/// The foreground process group of the controlling terminal of process `pid` (`proc_bsdinfo.e_tpgid`); None when it
/// has no terminal or is gone. (Linux's Flatpak path asks the host for this; on macOS a terminal's master answers it
/// too, so the PTY code only reaches here from a host session, which macOS never has.)
pub fn foreground_group(pid: i32) -> Option<i32> {
    let info = bsdinfo(pid)?;
    i32::try_from(info.e_tpgid).ok().filter(|g| *g > 0)
}

/// The processes with session id `sid` and, when `tty` is given, that controlling terminal (one scan of
/// `proc_listallpids`). The user's own processes only: macOS answers nothing for another user's.
pub fn members(sid: i32, tty: Option<i32>) -> Vec<i32> {
    all_pids()
        .into_iter()
        .filter(|&pid| {
            session_tty(pid).is_some_and(|f| f.session == sid && tty.is_none_or(|t| t == f.tty))
        })
        .collect()
}

/// Sends signal `sig` to process `pid` (a plain `kill(2)`; a pid that is gone only yields ESRCH).
pub fn signal(pid: i32, sig: i32) {
    // SAFETY: plain kill(2).
    unsafe {
        libc::kill(pid, sig);
    }
}

/// The current working directory of process `pid` (`PROC_PIDVNODEPATHINFO`); None when it cannot be read.
pub fn cwd(pid: i32) -> Option<PathBuf> {
    let info: libc::proc_vnodepathinfo = pidinfo(pid, libc::PROC_PIDVNODEPATHINFO)?;
    let raw = &info.pvi_cdir.vip_path;
    // SAFETY: `vip_path` is a plain `c_char` array (MAXPATHLEN bytes, NUL-terminated by the kernel); viewed as bytes.
    let bytes: &[u8] = unsafe {
        std::slice::from_raw_parts(raw.as_ptr().cast::<u8>(), std::mem::size_of_val(raw))
    };
    let end = bytes.iter().position(|b| *b == 0)?;
    if end == 0 {
        return None;
    }
    use std::os::unix::ffi::OsStrExt;
    Some(PathBuf::from(std::ffi::OsStr::from_bytes(&bytes[..end])))
}

/// The command line of process `pid`: its arguments, each ended by a NUL (from `KERN_PROCARGS2`).
pub fn cmdline(pid: i32) -> Option<Vec<u8>> {
    procargs_argv(&procargs(pid)?)
}

/// The raw `KERN_PROCARGS2` buffer of `pid`.
fn procargs(pid: i32) -> Option<Vec<u8>> {
    let mut max: libc::c_int = 0;
    let mut size = std::mem::size_of::<libc::c_int>();
    let mut mib = [libc::CTL_KERN, libc::KERN_ARGMAX];
    // SAFETY: a valid name of two elements and an out pointer of `size` bytes.
    let rc = unsafe {
        libc::sysctl(
            mib.as_mut_ptr(),
            2,
            (&mut max as *mut libc::c_int).cast(),
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    if rc != 0 || max <= 0 {
        return None;
    }
    let mut buf = vec![0u8; usize::try_from(max).ok()?];
    let mut len = buf.len();
    let mut mib = [libc::CTL_KERN, libc::KERN_PROCARGS2, pid];
    // SAFETY: a valid name of three elements and a buffer of `len` bytes.
    let rc = unsafe {
        libc::sysctl(
            mib.as_mut_ptr(),
            3,
            buf.as_mut_ptr().cast(),
            &mut len,
            std::ptr::null_mut(),
            0,
        )
    };
    if rc != 0 {
        return None;
    }
    buf.truncate(len);
    Some(buf)
}

/// The arguments of a `KERN_PROCARGS2` buffer, each ended by a NUL: `argc` (a native `int`), the executable's path
/// and its NUL padding, then `argc` NUL-terminated arguments (the environment follows, never returned).
pub fn procargs_argv(buf: &[u8]) -> Option<Vec<u8>> {
    let argc = i32::from_ne_bytes(buf.get(..4)?.try_into().ok()?);
    let argc = usize::try_from(argc).ok()?;
    let mut at = 4;
    // The executable's path, then the NULs that pad it.
    at += buf.get(at..)?.iter().position(|b| *b == 0)?;
    at += buf.get(at..)?.iter().position(|b| *b != 0)?;
    let mut out = Vec::new();
    for _ in 0..argc {
        let rest = buf.get(at..)?;
        let end = rest.iter().position(|b| *b == 0)?;
        out.extend_from_slice(&rest[..=end]);
        at += end + 1;
    }
    Some(out)
}

/// The executable process `pid` runs (`proc_pidpath`); None when it is gone or not ours.
pub fn exe(pid: u32) -> Option<PathBuf> {
    let pid = i32::try_from(pid).ok()?;
    let mut buf = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    // SAFETY: `buf` is writable for its length.
    let n = unsafe { libc::proc_pidpath(pid, buf.as_mut_ptr().cast(), buf.len() as u32) };
    let n = usize::try_from(n).ok().filter(|n| *n > 0)?;
    buf.truncate(n);
    use std::os::unix::ffi::OsStringExt;
    Some(PathBuf::from(std::ffi::OsString::from_vec(buf)))
}

/// When `info`'s process started, in milliseconds since the epoch.
fn started_ms(info: &libc::proc_bsdinfo) -> Option<i64> {
    let s = i64::try_from(info.pbi_start_tvsec).ok()?;
    let us = i64::try_from(info.pbi_start_tvusec).ok()?;
    s.checked_mul(1000)?.checked_add(us / 1000)
}

fn now_ms() -> Option<i64> {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?;
    i64::try_from(now.as_millis()).ok()
}

/// How long ago this process started, in milliseconds.
pub fn own_age_ms() -> Option<u64> {
    // SAFETY: getpid has no preconditions.
    let started = started_ms(&bsdinfo(unsafe { libc::getpid() })?)?;
    u64::try_from(now_ms()?.checked_sub(started)?).ok()
}

/// When process `pid` started, in milliseconds since the epoch; None when it is gone or not ours. T-INV-31b: the
/// start of a terminal's Claude Code.
pub fn started_at_ms(pid: u32) -> Option<i64> {
    started_ms(&bsdinfo(i32::try_from(pid).ok()?)?)
}

/// The resident memory of process `pid` (None: this process) in KiB (`proc_taskinfo.pti_resident_size`).
pub fn resident_kib(pid: Option<u32>) -> Option<u64> {
    // SAFETY: getpid has no preconditions.
    let pid = pid.map_or_else(
        || Some(unsafe { libc::getpid() }),
        |p| i32::try_from(p).ok(),
    )?;
    let info: libc::proc_taskinfo = pidinfo(pid, libc::PROC_PIDTASKINFO)?;
    Some(info.pti_resident_size / 1024)
}

/// Pid, parent pid and command name of every process that can be read.
pub fn table() -> Vec<(u32, u32, String)> {
    all_pids()
        .into_iter()
        .filter_map(|pid| {
            let info = bsdinfo(pid)?;
            // `pbi_name` is the longer name (2 × MAXCOMLEN), `pbi_comm` the short one.
            let name = c_name(&info.pbi_name).or_else(|| c_name(&info.pbi_comm))?;
            Some((info.pbi_pid, info.pbi_ppid, name))
        })
        .collect()
}

/// Whether a process name is one of WKWebView's helper processes (`com.apple.WebKit.WebContent`, `.Networking`,
/// `.GPU`).
pub fn is_webkit_helper(name: &str) -> bool {
    name.starts_with("com.apple.WebKit.")
}

/// The pids of WebKit's helper processes among `table` that `works_for` says work for this process.
pub fn webkit_helpers_in(
    table: &[(u32, u32, String)],
    works_for: impl Fn(u32) -> bool,
) -> Vec<u32> {
    table
        .iter()
        .filter(|(_, _, name)| is_webkit_helper(name))
        .map(|(pid, _, _)| *pid)
        .filter(|pid| works_for(*pid))
        .collect()
}

/// WKWebView's helper processes that work for this process (TASK-000122). launchd starts them, so they are not this
/// process's children (Linux's diagnostics find WebKitGTK's below Kodare); the system counts them as Kodare's
/// ("responsible process": `responsibility_get_pid_responsible_for_pid`, what Activity Monitor uses — not public API,
/// so it is looked up at run time and its absence means none are found).
pub fn webkit_helpers() -> Vec<u32> {
    type Responsible = unsafe extern "C" fn(libc::pid_t) -> libc::pid_t;
    // SAFETY: a NUL-terminated symbol name; dlsym only looks it up.
    let symbol = unsafe {
        libc::dlsym(
            libc::RTLD_DEFAULT,
            c"responsibility_get_pid_responsible_for_pid".as_ptr(),
        )
    };
    if symbol.is_null() {
        return Vec::new();
    }
    // SAFETY: the function takes a pid and returns a pid (or -1); it only reads the kernel's process table.
    let responsible = unsafe { std::mem::transmute::<*mut libc::c_void, Responsible>(symbol) };
    // SAFETY: getpid has no preconditions.
    let me = unsafe { libc::getpid() };
    webkit_helpers_in(&table(), |pid| {
        // SAFETY: see above.
        i32::try_from(pid).is_ok_and(|p| unsafe { responsible(p) } == me)
    })
}

fn c_name(raw: &[libc::c_char]) -> Option<String> {
    let bytes: Vec<u8> = raw
        .iter()
        .take_while(|c| **c != 0)
        .map(|c| *c as u8)
        .collect();
    (!bytes.is_empty()).then(|| String::from_utf8_lossy(&bytes).into_owned())
}

/// In a child between fork and exec: nothing on macOS (no parent-death signal; see the module). Async-signal-safe.
pub fn die_with_parent() {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn webkits_helpers_are_found_by_name_and_who_they_work_for() {
        let table = vec![
            (10, 1, "com.apple.WebKit.WebContent".to_owned()),
            (11, 1, "com.apple.WebKit.Networking".to_owned()),
            (12, 1, "com.apple.WebKit.WebContent".to_owned()),
            (13, 1, "Safari".to_owned()),
        ];
        assert_eq!(webkit_helpers_in(&table, |pid| pid != 12), [10, 11]);
        assert!(!is_webkit_helper("com.apple.WebKitty"));
    }

    #[test]
    fn the_arguments_of_a_procargs_buffer() {
        let mut buf = 2i32.to_ne_bytes().to_vec();
        buf.extend_from_slice(b"/bin/zsh\0\0\0\0zsh\0-l\0HOME=/Users/x\0");
        assert_eq!(procargs_argv(&buf), Some(b"zsh\0-l\0".to_vec()));
        assert_eq!(procargs_argv(b"\x01"), None);
        let mut short = 3i32.to_ne_bytes().to_vec();
        short.extend_from_slice(b"/bin/zsh\0zsh\0");
        assert_eq!(procargs_argv(&short), None);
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
        assert_eq!(
            cwd(me as i32).and_then(|p| p.canonicalize().ok()),
            std::env::current_dir()
                .ok()
                .and_then(|p| p.canonicalize().ok())
        );
        assert!(cmdline(me as i32).is_some_and(|c| c.ends_with(b"\0")));
        assert!(resident_kib(None).is_some());
        assert!(own_age_ms().is_some());
        assert!(table().iter().any(|(pid, _, _)| *pid == me));
        let started = started_at_ms(me).expect("this process's start");
        assert_eq!(started_at_ms(me), Some(started));
        assert_eq!(started_at_ms(u32::MAX - 7), None);
        let own = session_tty(me as i32).expect("this process's session");
        assert!(!own.zombie);
        assert!(process_group(me).is_some());
        assert!(members(own.session, None).contains(&(me as i32)));
        signal(me as i32, 0);
    }
}

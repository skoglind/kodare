//! Process inspection through libproc and `sysctl(KERN_PROCARGS2)`, for the user's own processes:
//! another user's answer nothing. libproc answers nothing for most zombies: such a process is not
//! found.

use std::path::PathBuf;

/// None unless the call filled all of `T`.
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

/// The terminal is its device number, -1 without one: compared only with another process's.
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

/// None when it is gone or not ours.
pub fn process_group(pid: u32) -> Option<i32> {
    let info = bsdinfo(i32::try_from(pid).ok()?)?;
    i32::try_from(info.pbi_pgid).ok()
}

/// One scan; `tty`: the controlling terminal.
pub fn members(sid: i32, tty: Option<i32>) -> Vec<i32> {
    all_pids()
        .into_iter()
        .filter(|&pid| {
            session_tty(pid).is_some_and(|f| f.session == sid && tty.is_none_or(|t| t == f.tty))
        })
        .collect()
}

/// A pid that is gone only yields ESRCH.
pub fn signal(pid: i32, sig: i32) {
    // SAFETY: plain kill(2).
    unsafe {
        libc::kill(pid, sig);
    }
}

/// None when it cannot be read.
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

/// Its arguments, each ended by a NUL.
pub fn cmdline(pid: i32) -> Option<Vec<u8>> {
    procargs_argv(&procargs(pid)?)
}

/// The raw `KERN_PROCARGS2` buffer.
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

/// `argc` (a native `int`), the executable's path and its NUL padding, then `argc` NUL-terminated
/// arguments. The environment follows, and is never returned.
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

/// None when it is gone or not ours.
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

/// In milliseconds since the epoch.
fn started_ms(info: &libc::proc_bsdinfo) -> Option<i64> {
    let s = i64::try_from(info.pbi_start_tvsec).ok()?;
    let us = i64::try_from(info.pbi_start_tvusec).ok()?;
    s.checked_mul(1000)?.checked_add(us / 1000)
}

pub fn own_age_ms() -> Option<u64> {
    // SAFETY: getpid has no preconditions.
    let started = started_ms(&bsdinfo(unsafe { libc::getpid() })?)?;
    u64::try_from(crate::time::now_ms().checked_sub(started)?).ok()
}

/// In milliseconds since the epoch; None when it is gone or not ours.
pub fn started_at_ms(pid: u32) -> Option<i64> {
    started_ms(&bsdinfo(i32::try_from(pid).ok()?)?)
}

/// `pid` None: this process.
pub fn resident_kib(pid: Option<u32>) -> Option<u64> {
    // SAFETY: getpid has no preconditions.
    let pid = pid.map_or_else(
        || Some(unsafe { libc::getpid() }),
        |p| i32::try_from(p).ok(),
    )?;
    let info: libc::proc_taskinfo = pidinfo(pid, libc::PROC_PIDTASKINFO)?;
    Some(info.pti_resident_size / 1024)
}

/// Pid, parent pid and command name.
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

/// `com.apple.WebKit.WebContent`, `.Networking`, `.GPU`.
pub fn is_webkit_helper(name: &str) -> bool {
    name.starts_with("com.apple.WebKit.")
}

/// Those of `table` that `works_for` says work for this process.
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

/// launchd starts them, so they are not this process's children; the system counts them as
/// Kodare's. `responsibility_get_pid_responsible_for_pid` (Activity Monitor's) is not public API:
/// it is looked up at run time, and without it none are found.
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

#[cfg(test)]
mod tests {
    use super::*;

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
        assert_eq!(real(cwd(me as i32)), real(std::env::current_dir().ok()));
        let own = session_tty(me as i32).unwrap();
        assert!(members(own.session, None).contains(&(me as i32)));
    }
}

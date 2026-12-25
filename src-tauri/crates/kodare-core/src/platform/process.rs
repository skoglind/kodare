//! Process inspection through `/proc`: the user's processes (a terminal's shell and what runs in
//! it) and Kodare's own.

use std::ffi::OsString;
use std::path::PathBuf;

/// A file of `/proc`. The kernel cuts a program's name at 15 bytes, also inside a letter.
pub(super) fn proc_text(path: &str) -> Option<String> {
    let bytes = std::fs::read(path).ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

/// The `/proc/<pid>/stat` line.
fn user_stat(pid: i32) -> Option<String> {
    proc_text(&format!("/proc/{pid}/stat"))
}

/// The numeric entries of `/proc`.
pub fn pids() -> impl Iterator<Item = i32> {
    std::fs::read_dir("/proc")
        .into_iter()
        .flatten()
        .filter_map(|e| e.ok()?.file_name().to_str()?.parse::<i32>().ok())
}

/// A process's session, controlling terminal and whether it is a zombie.
pub struct SessionTty {
    pub session: i32,
    pub tty: i32,
    pub zombie: bool,
}

/// Fields 6 (session) and 7 (tty_nr) of `/proc/<pid>/stat`.
pub fn session_tty(pid: i32) -> Option<SessionTty> {
    session_tty_of(&user_stat(pid)?)
}

/// The command name in field 2 may hold spaces and parentheses, so parsing starts after the last
/// `)`.
pub fn session_tty_of(stat: &str) -> Option<SessionTty> {
    let mut rest = stat[stat.rfind(')')? + 1..].split_whitespace();
    // rest: state ppid pgrp session tty_nr ...
    let zombie = rest.next()? == "Z";
    let session = rest.nth(2)?.parse().ok()?;
    let tty = rest.next()?.parse().ok()?;
    Some(SessionTty {
        session,
        tty,
        zombie,
    })
}

pub fn process_group(pid: u32) -> Option<i32> {
    stat_field(&user_stat(i32::try_from(pid).ok()?)?, 2)
}

/// Field `n` after the command name, which may hold parentheses: counted after the last ')' (0:
/// state; `pid (comm) state ppid pgrp session tty_nr tpgid …`).
fn stat_field(stat: &str, n: usize) -> Option<i32> {
    stat.get(stat.rfind(')')? + 1..)?
        .split_whitespace()
        .nth(n)?
        .parse()
        .ok()
}

pub fn cwd(pid: i32) -> Option<PathBuf> {
    std::fs::read_link(format!("/proc/{pid}/cwd")).ok()
}

pub fn cmdline(pid: i32) -> Option<Vec<u8>> {
    std::fs::read(format!("/proc/{pid}/cmdline")).ok()
}

/// What it was started with: not what it has changed since. None when it is gone or not ours.
pub fn environ(pid: u32) -> Option<Vec<(OsString, OsString)>> {
    use std::os::unix::ffi::OsStringExt;
    let all = std::fs::read(format!("/proc/{pid}/environ")).ok()?;
    let var = |entry: &[u8]| {
        let at = entry.iter().position(|b| *b == b'=')?;
        let part = |bytes: &[u8]| OsString::from_vec(bytes.to_vec());
        Some((part(&entry[..at]), part(&entry[at + 1..])))
    };
    Some(all.split(|b| *b == 0).filter_map(var).collect())
}

/// One scan of `/proc`; `tty`: the controlling terminal.
pub fn members(sid: i32, tty: Option<i32>) -> Vec<i32> {
    let wanted = |stat: &str| {
        let f = session_tty_of(stat)?;
        let pid = i32::try_from(stat_fields(stat)?.0).ok()?;
        (f.session == sid && tty.is_none_or(|t| t == f.tty)).then_some(pid)
    };
    pids().filter_map(|pid| wanted(&user_stat(pid)?)).collect()
}

/// A pid that is gone only yields ESRCH.
pub fn signal(pid: i32, sig: i32) {
    // SAFETY: plain kill(2).
    unsafe {
        libc::kill(pid, sig);
    }
}

/// None when it is gone or not ours.
pub fn exe(pid: u32) -> Option<PathBuf> {
    std::fs::read_link(format!("/proc/{pid}/exe")).ok()
}

/// To the clock tick (10 ms).
pub fn own_age_ms() -> Option<u64> {
    let stat = proc_text("/proc/self/stat")?;
    let uptime = proc_text("/proc/uptime")?;
    age_ms(&stat, &uptime, clock_ticks()?)
}

/// `sysconf(_SC_CLK_TCK)`, the unit of `/proc/<pid>/stat`'s times.
pub(super) fn clock_ticks() -> Option<u64> {
    // SAFETY: sysconf has no preconditions.
    let ticks = unsafe { libc::sysconf(libc::_SC_CLK_TCK) };
    u64::try_from(ticks).ok().filter(|t| *t > 0)
}

/// The process's start in clock ticks after boot: field 22, the 20th after the command name's last
/// `)`.
pub fn start_ticks(stat: &str) -> Option<u64> {
    stat.get(stat.rfind(')')? + 1..)?
        .split_whitespace()
        .nth(19)?
        .parse()
        .ok()
}

/// From the texts of `/proc/self/stat` and `/proc/uptime`; `ticks`: clock ticks a second.
pub fn age_ms(stat: &str, uptime: &str, ticks: u64) -> Option<u64> {
    let up: f64 = uptime.split_whitespace().next()?.parse().ok()?;
    let started_ms = start_ticks(stat)?.checked_mul(1000)? / ticks.max(1);
    let up_ms = (up * 1000.0) as u64;
    up_ms.checked_sub(started_ms)
}

/// In seconds since the epoch: the `btime` line of `/proc/stat`.
pub fn boot_time_s(proc_stat: &str) -> Option<i64> {
    proc_stat
        .lines()
        .find_map(|l| l.strip_prefix("btime "))?
        .trim()
        .parse()
        .ok()
}

/// To the second, as `btime` is, and the same at every read: an age against `/proc/uptime` would
/// move between two polls.
pub fn started_at_ms_from(stat: &str, boot_s: i64, ticks: u64) -> Option<i64> {
    let after_boot_ms = start_ticks(stat)?.checked_mul(1000)? / ticks.max(1);
    boot_s
        .checked_mul(1000)?
        .checked_add(i64::try_from(after_boot_ms).ok()?)
}

/// Read once: the kernel makes all of `/proc/stat` for it, and a clock that is set would move the start of a process
/// that goes on.
fn booted_at_s() -> Option<i64> {
    static AT: std::sync::OnceLock<Option<i64>> = std::sync::OnceLock::new();
    *AT.get_or_init(|| boot_time_s(&std::fs::read_to_string("/proc/stat").ok()?))
}

/// In milliseconds since the epoch; None when it is gone or unreadable.
pub fn started_at_ms(pid: u32) -> Option<i64> {
    let stat = user_stat(i32::try_from(pid).ok()?)?;
    started_at_ms_from(&stat, booted_at_s()?, clock_ticks()?)
}

/// `pid` None: this process.
pub fn resident_kib(pid: Option<u32>) -> Option<u64> {
    let pid = pid.map_or_else(|| "self".to_owned(), |p| p.to_string());
    rss_kib(&proc_text(&format!("/proc/{pid}/status"))?)
}

/// `VmRSS` of a `/proc/<pid>/status` text.
pub fn rss_kib(status: &str) -> Option<u64> {
    status
        .lines()
        .find_map(|l| l.strip_prefix("VmRSS:"))?
        .split_whitespace()
        .next()?
        .parse()
        .ok()
}

/// Pid, parent pid and command name.
pub fn table() -> Vec<(u32, u32, String)> {
    pids()
        .filter_map(|pid| stat_fields(&user_stat(pid)?))
        .collect()
}

/// WebKitGTK's (`WebKitWebProces`, `WebKitNetworkP`, …) below this process, a sandboxed one under
/// its `bwrap`.
pub fn webkit_helpers() -> Vec<u32> {
    super::process_tree::named_below(&table(), std::process::id(), |name| {
        name.starts_with("WebKit")
    })
}

/// Pid, parent pid and command name of a `/proc/<pid>/stat` text.
pub fn stat_fields(stat: &str) -> Option<(u32, u32, String)> {
    let (open, close) = (stat.find('(')?, stat.rfind(')')?);
    let pid = stat[..open].trim().parse().ok()?;
    let ppid = stat
        .get(close + 1..)?
        .split_whitespace()
        .nth(1)?
        .parse()
        .ok()?;
    Some((pid, ppid, stat[open + 1..close].to_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_program_whose_name_is_cut_inside_a_letter_is_seen() {
        use std::os::unix::process::CommandExt;
        let tmp = tempfile::tempdir().unwrap();
        let program = tmp.path().join("aaaaaaaaaaaaaaå");
        std::os::unix::fs::symlink("/bin/sleep", &program).unwrap();
        let mut child = std::process::Command::new(&program)
            .arg0("sleep")
            .arg("30")
            .spawn()
            .unwrap();
        let pid = child.id();
        let seen = (
            session_tty(pid as i32).is_some(),
            resident_kib(Some(pid)).is_some(),
            table()
                .into_iter()
                .find(|p| p.0 == pid)
                .map(|(_, _, name)| name),
            super::super::load::processes().iter().any(|p| p.pid == pid),
            super::super::load::memory(pid).is_some(),
        );
        child.kill().unwrap();
        child.wait().unwrap();
        let name = "aaaaaaaaaaaaaa\u{fffd}".to_owned();
        assert_eq!(seen, (true, true, Some(name), true, true));
    }

    /// Fields after the command's name, which may hold spaces and parentheses.
    #[test]
    fn a_name_in_proc_does_not_move_the_fields_behind_it() {
        let stat =
            "4242 (a (b) c) S 1 4243 4244 34817 4245 4194560 1 0 0 0 0 0 0 0 20 0 1 0 1234 0 0";
        assert_eq!(stat_fields(stat), Some((4242, 1, "a (b) c".to_owned())));
        assert_eq!(stat_field(stat, 2), Some(4243));
        let f = session_tty_of(stat).unwrap();
        assert_eq!((f.session, f.tty, f.zombie), (4244, 34817, false));
        assert_eq!(start_ticks(stat), Some(1234));
        for cut in ["garbage", "4242 (x) S 1"] {
            assert_eq!(start_ticks(cut), None);
        }
    }
}

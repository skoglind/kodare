//! Process inspection through Linux's `/proc` (T-INV-84, PLAT-01): which processes belong to a terminal, a shell's
//! working directory, what a terminal's foreground program is, whether a pid still runs Kodare, when a process started
//! (this one's age, a terminal's Claude Code's start) and the resident memory of Kodare's processes; and the
//! parent-death signal for a child.
//!
//! Two kinds of process (T-PUB-07b, TASK-000042): **the user's** — a terminal's shell and what runs in it, Claude Code
//! and the pid its hooks report — and **Kodare's own** (this process, its WebKit children, another Kodare). In a
//! Flatpak sandbox the user's run on the host (`platform::host`), in another PID namespace whose processes the
//! sandbox's `/proc` does not show: [`session_tty`], [`process_group`], [`foreground_group`], [`cwd`], [`cmdline`],
//! [`started_at_ms`], [`members`] and [`signal`] then ask the host (`host::query`), with the same answers. The rest
//! ([`exe`], [`own_age_ms`], [`resident_kib`], [`table`], [`pids`]) is about Kodare's own processes and always reads
//! here. A macOS port would read the same facts through `proc_pidinfo` / `sysctl`: it replaces this module, not its
//! callers.
//!
//! Only std and libc: the `kodare-statusline` binary includes this file (`die_with_parent`).

use std::path::PathBuf;

use crate::platform::host::{self, query, Place};

/// The `/proc/<pid>/stat` line of one of the user's processes, where they run.
fn user_stat(pid: i32) -> Option<String> {
    match host::place() {
        Place::Here => std::fs::read_to_string(format!("/proc/{pid}/stat")).ok(),
        Place::Host => query::stat(pid),
    }
}

/// The ids of every process here (the numeric entries of `/proc`).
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

/// Fields 6 (session) and 7 (tty_nr) of one of the user's processes' `/proc/<pid>/stat`.
pub fn session_tty(pid: i32) -> Option<SessionTty> {
    session_tty_of(&user_stat(pid)?)
}

/// [`session_tty`] of a `/proc/<pid>/stat` text. The command name in field 2 may contain spaces and parentheses, so
/// parsing starts after the last `)`.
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

/// The process group of the user's process `pid` (`/proc/<pid>/stat`); None when it is gone or unreadable.
pub fn process_group(pid: u32) -> Option<i32> {
    stat_field(&user_stat(i32::try_from(pid).ok()?)?, 2)
}

/// The foreground process group of the controlling terminal of the user's process `pid` (`tpgid`, field 8 of
/// `/proc/<pid>/stat`): a terminal's foreground read through its shell, where the master's `tcgetpgrp` cannot see it
/// (a group in the host's PID namespace reads as 0 in the sandbox). None when it has no terminal or is gone.
pub fn foreground_group(pid: i32) -> Option<i32> {
    stat_field(&user_stat(pid)?, 5).filter(|g| *g > 0)
}

/// Field `n` after the command name of a `/proc/<pid>/stat` text (0: state; `pid (comm) state ppid pgrp session tty_nr
/// tpgid …`). The command name may hold spaces and parentheses, so the fields are counted after the last ')'.
fn stat_field(stat: &str, n: usize) -> Option<i32> {
    stat.get(stat.rfind(')')? + 1..)?
        .split_whitespace()
        .nth(n)?
        .parse()
        .ok()
}

/// The current working directory of the user's process `pid` (`/proc/<pid>/cwd`); None when it cannot be read.
pub fn cwd(pid: i32) -> Option<PathBuf> {
    match host::place() {
        Place::Here => std::fs::read_link(format!("/proc/{pid}/cwd")).ok(),
        Place::Host => query::cwd(pid),
    }
}

/// The command line of the user's process `pid`: its arguments, each ended by a NUL (`/proc/<pid>/cmdline`).
pub fn cmdline(pid: i32) -> Option<Vec<u8>> {
    match host::place() {
        Place::Here => std::fs::read(format!("/proc/{pid}/cmdline")).ok(),
        Place::Host => query::cmdline(pid),
    }
}

/// The user's processes with session id `sid` and, when `tty` is given, that controlling terminal: one scan, here or
/// on the host.
pub fn members(sid: i32, tty: Option<i32>) -> Vec<i32> {
    let wanted = |stat: &str| {
        let f = session_tty_of(stat)?;
        let pid = i32::try_from(stat_fields(stat)?.0).ok()?;
        (f.session == sid && tty.is_none_or(|t| t == f.tty)).then_some(pid)
    };
    match host::place() {
        Place::Here => pids()
            .filter_map(|pid| wanted(&std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?))
            .collect(),
        Place::Host => query::stats().iter().filter_map(|s| wanted(s)).collect(),
    }
}

/// Sends signal `sig` to the user's process `pid` (a plain `kill(2)`; a pid that is gone only yields ESRCH).
pub fn signal(pid: i32, sig: i32) {
    match host::place() {
        // SAFETY: plain kill(2).
        Place::Here => unsafe {
            libc::kill(pid, sig);
        },
        Place::Host => {
            query::kill(pid, sig);
        }
    }
}

/// The executable process `pid` runs (`/proc/<pid>/exe`); None when it is gone or not ours.
pub fn exe(pid: u32) -> Option<PathBuf> {
    std::fs::read_link(format!("/proc/{pid}/exe")).ok()
}

/// How long ago this process started (`/proc/self/stat` start time against `/proc/uptime`), in milliseconds, to the
/// clock tick (10 ms).
pub fn own_age_ms() -> Option<u64> {
    let stat = std::fs::read_to_string("/proc/self/stat").ok()?;
    let uptime = std::fs::read_to_string("/proc/uptime").ok()?;
    age_ms(&stat, &uptime, clock_ticks()?)
}

/// Clock ticks a second (`sysconf(_SC_CLK_TCK)`, the unit of `/proc/<pid>/stat`'s times).
fn clock_ticks() -> Option<u64> {
    // SAFETY: sysconf has no preconditions.
    let ticks = unsafe { libc::sysconf(libc::_SC_CLK_TCK) };
    u64::try_from(ticks).ok().filter(|t| *t > 0)
}

/// Field 22 of a `/proc/<pid>/stat` text: the process's start in clock ticks after boot. The command name in field 2
/// may hold spaces and parentheses: the fields are counted after its last `)` (state is field 3, so the 20th after).
pub fn start_ticks(stat: &str) -> Option<u64> {
    stat.get(stat.rfind(')')? + 1..)?
        .split_whitespace()
        .nth(19)?
        .parse()
        .ok()
}

/// [`own_age_ms`] from the texts of `/proc/self/stat` and `/proc/uptime` with `ticks` clock ticks a second.
pub fn age_ms(stat: &str, uptime: &str, ticks: u64) -> Option<u64> {
    let up: f64 = uptime.split_whitespace().next()?.parse().ok()?;
    let started_ms = start_ticks(stat)?.checked_mul(1000)? / ticks.max(1);
    let up_ms = (up * 1000.0) as u64;
    up_ms.checked_sub(started_ms)
}

/// The boot time in seconds since the epoch: the `btime` line of a `/proc/stat` text.
pub fn boot_time_s(proc_stat: &str) -> Option<i64> {
    proc_stat
        .lines()
        .find_map(|l| l.strip_prefix("btime "))?
        .trim()
        .parse()
        .ok()
}

/// When a process started, in milliseconds since the epoch, from its `/proc/<pid>/stat` text, the boot time
/// ([`boot_time_s`]) and `ticks` clock ticks a second. To the second (`btime` is whole seconds), and the same at every
/// read: unlike an age against `/proc/uptime`, it does not move between two polls.
pub fn started_at_ms_from(stat: &str, boot_s: i64, ticks: u64) -> Option<i64> {
    let after_boot_ms = start_ticks(stat)?.checked_mul(1000)? / ticks.max(1);
    boot_s
        .checked_mul(1000)?
        .checked_add(i64::try_from(after_boot_ms).ok()?)
}

/// When the user's process `pid` started, in milliseconds since the epoch (`/proc/<pid>/stat` field 22, `/proc/stat`
/// `btime`, `sysconf(_SC_CLK_TCK)` — the kernel's, the same on the host); None when it is gone or unreadable.
/// T-INV-31b: the start of a terminal's Claude Code.
pub fn started_at_ms(pid: u32) -> Option<i64> {
    let stat = user_stat(i32::try_from(pid).ok()?)?;
    let boot = match host::place() {
        Place::Here => boot_time_s(&std::fs::read_to_string("/proc/stat").ok()?)?,
        Place::Host => query::boot_time_s()?,
    };
    started_at_ms_from(&stat, boot, clock_ticks()?)
}

/// The resident memory of process `pid` (None: this process) in KiB, from `/proc/<pid>/status`.
pub fn resident_kib(pid: Option<u32>) -> Option<u64> {
    let pid = pid.map_or_else(|| "self".to_owned(), |p| p.to_string());
    std::fs::read_to_string(format!("/proc/{pid}/status"))
        .ok()
        .and_then(|s| rss_kib(&s))
}

/// `VmRSS` of a `/proc/<pid>/status` text, in KiB.
pub fn rss_kib(status: &str) -> Option<u64> {
    status
        .lines()
        .find_map(|l| l.strip_prefix("VmRSS:"))?
        .split_whitespace()
        .next()?
        .parse()
        .ok()
}

/// Pid, parent pid and command name of every process here that can be read.
pub fn table() -> Vec<(u32, u32, String)> {
    std::fs::read_dir("/proc")
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| e.file_name().to_str()?.parse::<u32>().ok())
        .filter_map(|pid| stat_fields(&std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?))
        .collect()
}

/// Pid, parent pid and command name of a `/proc/<pid>/stat` text (the name may hold spaces and parentheses).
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

/// In a child between fork and exec: the kernel kills it with SIGKILL when the thread that started it ends
/// (`prctl(PR_SET_PDEATHSIG)`). Async-signal-safe.
pub fn die_with_parent() {
    // SAFETY: prctl with an option and a valid signal; no memory is touched.
    unsafe {
        libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn process_age_memory_and_stat_fields_from_proc_texts() {
        // A command name with spaces and a parenthesis; start time 1234 ticks (field 22).
        let stat = "4242 (a (b) c) S 1 4242 4242 0 -1 4194560 1 0 0 0 0 0 0 0 20 0 1 0 1234 0 0";
        assert_eq!(age_ms(stat, "15.00 40.00\n", 100), Some(15_000 - 12_340));
        assert_eq!(age_ms(stat, "10.00 40.00\n", 100), None);
        assert_eq!(age_ms("garbage", "1.0", 100), None);
        assert_eq!(rss_kib("Name:\tkodare\nVmRSS:\t  81234 kB\n"), Some(81_234));
        assert_eq!(rss_kib("Name:\tkodare\n"), None);
        assert_eq!(
            stat_fields("777 (WebKitWebProces) S 4242 4242 0 0"),
            Some((777, 4242, "WebKitWebProces".to_owned()))
        );
        assert_eq!(stat_fields("garbage"), None);
        // This process: a real age.
        assert!(own_age_ms().is_some());
    }

    #[test]
    fn a_process_start_is_the_boot_time_plus_its_start_ticks() {
        let stat = "4242 (a (b) c) S 1 4242 4242 0 -1 4194560 1 0 0 0 0 0 0 0 20 0 1 0 1234 0 0";
        assert_eq!(start_ticks(stat), Some(1234));
        assert_eq!(start_ticks("4242 (x) S 1"), None);
        let proc_stat = "cpu  1 2 3\nintr 5\nctxt 9\nbtime 1795740000\nprocesses 77\n";
        assert_eq!(boot_time_s(proc_stat), Some(1_795_740_000));
        assert_eq!(boot_time_s("cpu 1 2 3\n"), None);
        assert_eq!(
            started_at_ms_from(stat, 1_795_740_000, 100),
            Some(1_795_740_000_000 + 12_340)
        );
        assert_eq!(started_at_ms_from("garbage", 1_795_740_000, 100), None);
        // This process: started before now (btime is truncated to the second), and the same at every read.
        let me = std::process::id();
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as i64;
        let started = started_at_ms(me).expect("this process's start");
        assert!(started <= now + 1000, "{started} vs {now}");
        assert!(now - started < 24 * 3_600_000, "{started} vs {now}");
        assert_eq!(started_at_ms(me), Some(started));
        assert_eq!(started_at_ms(u32::MAX - 7), None);
    }

    #[test]
    fn stat_fields_after_the_command_name() {
        // pid (comm) state ppid pgrp session tty_nr tpgid
        let stat = "4242 (a (b) c) S 1 4243 4244 34817 4245 4194560";
        assert_eq!(stat_field(stat, 1), Some(1));
        assert_eq!(stat_field(stat, 2), Some(4243));
        assert_eq!(stat_field(stat, 5), Some(4245));
        assert_eq!(stat_field(stat, 40), None);
        assert_eq!(stat_field("garbage", 1), None);
        let f = session_tty_of(stat).unwrap();
        assert_eq!((f.session, f.tty, f.zombie), (4244, 34817, false));
    }

    #[test]
    fn the_users_processes_are_read_here_natively() {
        let me = std::process::id() as i32;
        let st = session_tty(me).expect("this process's session");
        assert!(members(st.session, None).contains(&me));
        assert!(members(st.session, Some(st.tty)).contains(&me));
        assert!(!members(st.session, Some(st.tty ^ 1)).contains(&me));
        assert!(members(-5, None).is_empty());
        // SAFETY: getpgrp has no preconditions.
        assert_eq!(process_group(me as u32), Some(unsafe { libc::getpgrp() }));
        // A test run may have no terminal (tpgid -1): None then, never a negative group.
        assert!(foreground_group(me).is_none_or(|g| g > 0));
        assert_eq!(foreground_group(i32::MAX - 7), None);
        // Signal 0 only checks.
        signal(me, 0);
    }

    #[test]
    fn this_process_is_found_and_runs_its_own_executable() {
        let me = std::process::id();
        assert!(pids().any(|p| p == me as i32));
        assert_eq!(exe(me), std::env::current_exe().ok());
        assert!(cwd(me as i32).is_some());
        assert!(cmdline(me as i32).is_some_and(|c| c.ends_with(b"\0")));
        assert!(resident_kib(None).is_some());
        assert!(table().iter().any(|(pid, _, _)| *pid == me));
    }
}

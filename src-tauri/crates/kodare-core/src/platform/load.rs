//! The computer's memory, pressure and load, and what each process uses (`/proc`).

use super::process::proc_text as read;
use crate::computer::Figures;

pub struct Process {
    pub pid: u32,
    pub parent: u32,
    /// The POSIX session; 0 where there is none.
    pub session: u32,
    /// Of the process and of its ended children, in ms; None: not known here.
    pub cpu_ms: Option<u64>,
}

pub fn figures() -> Option<Figures> {
    let cores = std::thread::available_parallelism().map_or(1, |n| n.get() as u32);
    figures_from(
        &read("/proc/meminfo")?,
        read("/proc/pressure/memory").as_deref(),
        read("/proc/pressure/cpu").as_deref(),
        read("/proc/loadavg").as_deref(),
        cores,
    )
}

/// A kernel without pressure figures has no such files.
fn figures_from(
    meminfo: &str,
    memory: Option<&str>,
    cpu: Option<&str>,
    load: Option<&str>,
    cores: u32,
) -> Option<Figures> {
    let bytes = |name: &str| kib_line(meminfo, name).map(|kib| kib * 1024);
    Some(Figures {
        total: bytes("MemTotal").filter(|t| *t > 0)?,
        available: bytes("MemAvailable")?,
        swap_total: bytes("SwapTotal").unwrap_or(0),
        swap_free: bytes("SwapFree").unwrap_or(0),
        memory_some: memory.and_then(|t| pressure(t, "some", "avg10=")),
        memory_full: memory.and_then(|t| pressure(t, "full", "avg10=")),
        cpu_some: cpu.and_then(|t| pressure(t, "some", "avg60=")),
        load: load.and_then(|t| t.split_whitespace().next()?.parse().ok()),
        cores,
    })
}

/// `name: 123 kB` of `/proc/meminfo` or `/proc/<pid>/status`.
fn kib_line(text: &str, name: &str) -> Option<u64> {
    text.lines()
        .find_map(|l| l.strip_prefix(name)?.strip_prefix(':'))?
        .split_whitespace()
        .next()?
        .parse()
        .ok()
}

/// One average of a line such as "some avg10=0.00 avg60=0.03 …".
fn pressure(text: &str, line: &str, average: &str) -> Option<f64> {
    text.lines()
        .find_map(|l| l.strip_prefix(line))?
        .split_whitespace()
        .find_map(|w| w.strip_prefix(average))?
        .parse()
        .ok()
}

pub fn processes() -> Vec<Process> {
    let ticks = super::process::clock_ticks().unwrap_or(1);
    super::process::pids()
        .filter_map(|pid| process_from(&read(&format!("/proc/{pid}/stat"))?, ticks))
        .collect()
}

/// `ticks`: clock ticks a second. The command name may hold spaces and parentheses, so the fields
/// are counted after its last `)`: state, parent, group, session, …, and from the 12th the user and
/// kernel time, its own and its ended children's.
fn process_from(stat: &str, ticks: u64) -> Option<Process> {
    let (open, close) = (stat.find('(')?, stat.rfind(')')?);
    let fields: Vec<&str> = stat.get(close + 1..)?.split_whitespace().take(15).collect();
    let time = |i: usize| fields.get(i)?.parse::<u64>().ok();
    Some(Process {
        pid: stat[..open].trim().parse().ok()?,
        parent: fields.get(1)?.parse().ok()?,
        session: fields.get(3)?.parse().unwrap_or(0),
        cpu_ms: (11..15)
            .map(time)
            .sum::<Option<u64>>()
            .map(|t| t * 1000 / ticks.max(1)),
    })
}

/// The first arguments of process `pid`, its program first.
pub fn arguments(pid: u32) -> Option<Vec<String>> {
    use std::io::Read;
    let mut text = Vec::new();
    std::fs::File::open(format!("/proc/{pid}/cmdline"))
        .ok()?
        .take(4096)
        .read_to_end(&mut text)
        .ok()?;
    Some(arguments_from(&text))
}

/// Each ends with a NUL; a program that names itself leaves more of them.
fn arguments_from(text: &[u8]) -> Vec<String> {
    let end = text.iter().rposition(|b| *b != 0).map_or(0, |i| i + 1);
    text[..end]
        .split(|b| *b == 0)
        .take(16)
        .map(|a| String::from_utf8_lossy(a).into_owned())
        .collect()
}

/// In bytes, what only process `pid` holds: anonymous pages and shared memory, not the files it
/// maps, which processes share and the kernel can drop.
pub fn memory(pid: u32) -> Option<u64> {
    memory_from(&read(&format!("/proc/{pid}/status"))?)
}

fn memory_from(status: &str) -> Option<u64> {
    let anonymous = kib_line(status, "RssAnon")?;
    Some((anonymous + kib_line(status, "RssShmem").unwrap_or(0)) * 1024)
}

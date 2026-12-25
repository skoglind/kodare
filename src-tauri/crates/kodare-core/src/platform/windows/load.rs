//! The computer's memory and each process's working set. Pressure, load and processor time are not
//! read: the level comes from the memory alone.

use crate::computer::Figures;
use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};

pub struct Process {
    pub pid: u32,
    pub parent: u32,
    pub session: u32,
    pub cpu_ms: Option<u64>,
}

pub fn figures() -> Option<Figures> {
    // SAFETY: an all-zero MEMORYSTATUSEX is valid plain data; its size is set before the call.
    let mut status: MEMORYSTATUSEX = unsafe { std::mem::zeroed() };
    status.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
    // SAFETY: a writable MEMORYSTATUSEX of the size it states.
    let ok = unsafe { GlobalMemoryStatusEx(&mut status) };
    (ok != 0 && status.ullTotalPhys > 0).then(|| Figures {
        total: status.ullTotalPhys,
        available: status.ullAvailPhys,
        cores: std::thread::available_parallelism().map_or(1, |n| n.get() as u32),
        ..Figures::default()
    })
}

pub fn processes() -> Vec<Process> {
    super::process::table()
        .into_iter()
        .map(|(pid, parent, _)| Process {
            pid,
            parent,
            session: 0,
            cpu_ms: None,
        })
        .collect()
}

/// The working set, in bytes.
pub fn memory(pid: u32) -> Option<u64> {
    super::process::resident_kib(Some(pid)).map(|kib| kib * 1024)
}

/// Not read here: no command is known to be heavy, so none waits.
pub fn arguments(_pid: u32) -> Option<Vec<String>> {
    None
}

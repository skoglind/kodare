//! The computer's memory (`kern.memorystatus_level`: the percentage the system still counts as
//! free) and what each process uses. Pressure, load and processor time are not read: the level
//! comes from the memory alone.

use crate::computer::Figures;

pub struct Process {
    pub pid: u32,
    pub parent: u32,
    pub session: u32,
    pub cpu_ms: Option<u64>,
}

pub fn figures() -> Option<Figures> {
    let total: u64 = sysctl(c"hw.memsize")?;
    let free: i32 = sysctl(c"kern.memorystatus_level")?;
    let free = u64::try_from(free).ok()?.min(100);
    (total > 0).then(|| Figures {
        total,
        available: total / 100 * free,
        cores: std::thread::available_parallelism().map_or(1, |n| n.get() as u32),
        ..Figures::default()
    })
}

/// None unless the value has the size of `T`.
fn sysctl<T: Copy + Default>(name: &std::ffi::CStr) -> Option<T> {
    let mut value = T::default();
    let size = std::mem::size_of::<T>();
    let mut len = size;
    // SAFETY: a NUL-terminated name and a value writable for `len` bytes.
    let rc = unsafe {
        libc::sysctlbyname(
            name.as_ptr(),
            std::ptr::from_mut(&mut value).cast(),
            &mut len,
            std::ptr::null_mut(),
            0,
        )
    };
    (rc == 0 && len == size).then_some(value)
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

/// Resident, in bytes.
pub fn memory(pid: u32) -> Option<u64> {
    super::process::resident_kib(Some(pid)).map(|kib| kib * 1024)
}

/// Not read here: no command is known to be heavy, so none waits.
pub fn arguments(_pid: u32) -> Option<Vec<String>> {
    None
}

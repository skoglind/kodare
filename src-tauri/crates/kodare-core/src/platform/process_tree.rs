//! The parent links of a process table (`process::table()`: pid, parent pid, name).

/// `root` first.
pub fn descendants(table: &[(u32, u32, String)], root: u32) -> Vec<u32> {
    let mut out = vec![root];
    let mut i = 0;
    while i < out.len() {
        let parent = out[i];
        for (pid, ppid, _) in table {
            if *ppid == parent && *pid != parent && !out.contains(pid) {
                out.push(*pid);
            }
        }
        i += 1;
    }
    out
}

/// From `root` down, those whose name `wanted` accepts.
pub fn named_below(
    table: &[(u32, u32, String)],
    root: u32,
    wanted: impl Fn(&str) -> bool,
) -> Vec<u32> {
    let below = descendants(table, root);
    table
        .iter()
        .filter(|(pid, _, name)| wanted(name) && below.contains(pid))
        .map(|(pid, _, _)| *pid)
        .collect()
}

/// The same executable as this process.
pub fn same_program_running(pid: u32) -> bool {
    let Ok(own) = std::env::current_exe() else {
        return false;
    };
    super::process::exe(pid).is_some_and(|exe| exe == own)
}

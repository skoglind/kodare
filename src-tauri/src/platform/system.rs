//! What the diagnostics report says about the system (T-INV-84, PLAT-01): the distribution, the kernel and the
//! desktop session. A macOS port would read `sw_vers` / `uname` instead.

/// The text of `/etc/os-release` (parsed by `diagnostics::os_name`).
pub fn os_release() -> Option<String> {
    std::fs::read_to_string("/etc/os-release").ok()
}

/// The kernel's release (`/proc/sys/kernel/osrelease`).
pub fn kernel_release() -> Option<String> {
    std::fs::read_to_string("/proc/sys/kernel/osrelease")
        .map(|k| k.trim().to_owned())
        .ok()
}

/// "KDE (wayland)": `XDG_CURRENT_DESKTOP` and `XDG_SESSION_TYPE`, or what is unknown.
pub fn desktop() -> String {
    let var = |k: &str| std::env::var(k).ok().filter(|v| !v.is_empty());
    format!(
        "{} ({})",
        var("XDG_CURRENT_DESKTOP").unwrap_or_else(|| "unknown desktop".into()),
        var("XDG_SESSION_TYPE").unwrap_or_else(|| "unknown session".into())
    )
}

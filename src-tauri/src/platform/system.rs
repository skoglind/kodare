//! The distribution, the kernel and the desktop session, for the diagnostics report.

/// Parsed by `diagnostics::os_name`.
pub fn os_release() -> Option<String> {
    std::fs::read_to_string("/etc/os-release").ok()
}

pub fn kernel_release() -> Option<String> {
    std::fs::read_to_string("/proc/sys/kernel/osrelease")
        .map(|k| k.trim().to_owned())
        .ok()
}

/// "KDE (wayland)", or what is unknown.
pub fn desktop() -> String {
    let var = |k: &str| std::env::var(k).ok().filter(|v| !v.is_empty());
    format!(
        "{} ({})",
        var("XDG_CURRENT_DESKTOP").unwrap_or_else(|| "unknown desktop".into()),
        var("XDG_SESSION_TYPE").unwrap_or_else(|| "unknown session".into())
    )
}

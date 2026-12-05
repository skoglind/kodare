//! What the diagnostics report says about the system (T-INV-84, PLAT-01): the distribution, the kernel and the
//! desktop session, and the Flatpak that runs Kodare (TASK-000045). A macOS port would read `sw_vers` / `uname`
//! instead.

/// The text of the host's `os-release` (parsed by `diagnostics::os_name`): `/etc/os-release`, or in a Flatpak the
/// host's copy at `/run/host/os-release` (the sandbox's `/etc` is the runtime's).
pub fn os_release() -> Option<String> {
    if crate::xdg::flatpak() {
        if let Ok(text) = std::fs::read_to_string("/run/host/os-release") {
            return Some(text);
        }
    }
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

/// The text of `/.flatpak-info` (the Flatpak's keyfile: the runtime, the branch, Flatpak's version) when Kodare runs
/// in a Flatpak; parsed by [`flatpak_runtime`].
pub fn flatpak_info() -> Option<String> {
    std::fs::read_to_string("/.flatpak-info").ok()
}

/// "org.gnome.Platform/aarch64/51 (branch stable, Flatpak 1.16.1)" from the text of `/.flatpak-info`: the
/// `[Application]` group's `runtime` (without its `runtime/` prefix) and `branch`, the `[Instance]` group's
/// `flatpak-version`; None without a runtime.
pub fn flatpak_runtime(info: &str) -> Option<String> {
    let mut group = "";
    let (mut runtime, mut branch, mut version) = (None, None, None);
    for line in info.lines().map(str::trim) {
        if let Some(name) = line.strip_prefix('[').and_then(|l| l.strip_suffix(']')) {
            group = name;
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        let value = value.trim();
        match (group, key.trim()) {
            ("Application", "runtime") => {
                runtime = Some(value.strip_prefix("runtime/").unwrap_or(value))
            }
            ("Application", "branch") => branch = Some(value),
            ("Instance", "flatpak-version") => version = Some(value),
            _ => {}
        }
    }
    let runtime = runtime.filter(|r| !r.is_empty())?;
    let details: Vec<String> = [
        branch.map(|b| format!("branch {b}")),
        version.map(|v| format!("Flatpak {v}")),
    ]
    .into_iter()
    .flatten()
    .collect();
    Some(if details.is_empty() {
        runtime.to_owned()
    } else {
        format!("{runtime} ({})", details.join(", "))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_flatpak_runtime_is_read_from_the_info_file() {
        let info = "[Application]\nname=app.kodare.Kodare\nruntime=runtime/org.gnome.Platform/aarch64/51\n\
                    branch=stable\n\n[Instance]\ninstance-id=123\nflatpak-version=1.16.1\n";
        assert_eq!(
            flatpak_runtime(info).as_deref(),
            Some("org.gnome.Platform/aarch64/51 (branch stable, Flatpak 1.16.1)")
        );
        assert_eq!(
            flatpak_runtime("[Application]\nruntime=runtime/org.gnome.Platform/x86_64/51\n")
                .as_deref(),
            Some("org.gnome.Platform/x86_64/51")
        );
        // A runtime key in another group is not the application's.
        assert_eq!(flatpak_runtime("[Runtime]\nruntime=x\n"), None);
        assert_eq!(flatpak_runtime(""), None);
    }
}

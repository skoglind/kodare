//! What the diagnostics report says about the system on macOS (TASK-000023, PLAT-13): the product version and build
//! (`sysctl kern.osproductversion`, `kern.osversion`) and the Darwin release (`kern.osrelease`). No program is run.

/// The system's name in the `/etc/os-release` form `diagnostics::os_name` reads: `PRETTY_NAME="macOS 15.1 (24B83)"`.
pub fn os_release() -> Option<String> {
    let version = sysctl_string(c"kern.osproductversion")?;
    let pretty = match sysctl_string(c"kern.osversion") {
        Some(build) => format!("macOS {version} ({build})"),
        None => format!("macOS {version}"),
    };
    Some(format!(
        "NAME=macOS\nVERSION_ID={version}\nPRETTY_NAME=\"{pretty}\"\n"
    ))
}

/// The Darwin kernel's release (`kern.osrelease`).
pub fn kernel_release() -> Option<String> {
    sysctl_string(c"kern.osrelease").map(|r| format!("Darwin {r}"))
}

/// The desktop: Aqua, always, on macOS.
pub fn desktop() -> String {
    "macOS (Aqua)".into()
}

/// A string value of `sysctlbyname`.
fn sysctl_string(name: &std::ffi::CStr) -> Option<String> {
    let mut len = 0usize;
    // SAFETY: a NUL-terminated name; a null buffer asks for the length.
    let rc = unsafe {
        libc::sysctlbyname(
            name.as_ptr(),
            std::ptr::null_mut(),
            &mut len,
            std::ptr::null_mut(),
            0,
        )
    };
    if rc != 0 {
        return None;
    }
    let mut buf = vec![0u8; len];
    // SAFETY: `buf` is writable for `len` bytes.
    let rc = unsafe {
        libc::sysctlbyname(
            name.as_ptr(),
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
    let text = String::from_utf8_lossy(&buf)
        .trim_end_matches('\0')
        .trim()
        .to_owned();
    (!text.is_empty()).then_some(text)
}

/// Never a Flatpak on macOS: no `/.flatpak-info` (the Linux module reads it; TASK-000045).
pub fn flatpak_info() -> Option<String> {
    None
}

/// The Flatpak runtime named in `/.flatpak-info`: none on macOS.
pub fn flatpak_runtime(_info: &str) -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_system_is_named() {
        let release = os_release().expect("kern.osproductversion");
        assert!(release.contains("PRETTY_NAME=\"macOS "), "{release}");
        assert!(kernel_release().is_some_and(|k| k.starts_with("Darwin ")));
    }
}

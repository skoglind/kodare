//! The system's version for the diagnostics report, from `sysctl`: no program is run.

/// In the `/etc/os-release` form `diagnostics::os_name` reads: `PRETTY_NAME="macOS 15.1 (24B83)"`.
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

pub fn kernel_release() -> Option<String> {
    sysctl_string(c"kern.osrelease").map(|r| format!("Darwin {r}"))
}

pub fn desktop() -> String {
    "macOS (Aqua)".into()
}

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

//! What the diagnostics report says about the system on Windows (TASK-000132): the version and build from the kernel
//! (`RtlGetVersion`, which, unlike `GetVersionEx`, is not shimmed to an older version for an application without a
//! manifest entry), the feature update's name and the update revision from the registry
//! (`HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion`: `DisplayVersion` "24H2", `UBR`, `EditionID`). No program is
//! run.

use super::win::{reg_dword, reg_string, Hive};

const CURRENT_VERSION: &str = r"SOFTWARE\Microsoft\Windows NT\CurrentVersion";

/// The kernel's version: major, minor, build.
fn version() -> Option<(u32, u32, u32)> {
    use windows_sys::Win32::System::SystemInformation::OSVERSIONINFOW;
    // SAFETY: an all-zero OSVERSIONINFOW is valid plain data; its size is set before the call.
    let mut info: OSVERSIONINFOW = unsafe { std::mem::zeroed() };
    info.dwOSVersionInfoSize = std::mem::size_of::<OSVERSIONINFOW>() as u32;
    // SAFETY: a writable OSVERSIONINFOW of the size it states.
    let status = unsafe { windows_sys::Wdk::System::SystemServices::RtlGetVersion(&mut info) };
    (status >= 0).then_some((info.dwMajorVersion, info.dwMinorVersion, info.dwBuildNumber))
}

/// "Windows 11 Pro 24H2 (build 26100.2894)" from the version, the edition, the feature update and the revision.
pub fn pretty_name(
    (major, minor, build): (u32, u32, u32),
    edition: Option<&str>,
    display: Option<&str>,
    ubr: Option<u32>,
) -> String {
    // Windows 11 kept the kernel's 10.0; its builds start at 22000.
    let product = match (major, minor) {
        (10, 0) if build >= 22000 => "Windows 11".to_owned(),
        (10, 0) => "Windows 10".to_owned(),
        _ => format!("Windows {major}.{minor}"),
    };
    let mut name = product;
    if let Some(edition) = edition.filter(|e| !e.is_empty()) {
        // `EditionID` is "Professional", "Core" (Home), "Enterprise", …
        let edition = match edition {
            "Professional" => "Pro",
            "Core" => "Home",
            other => other,
        };
        name.push(' ');
        name.push_str(edition);
    }
    if let Some(display) = display.filter(|d| !d.is_empty()) {
        name.push(' ');
        name.push_str(display);
    }
    match ubr {
        Some(ubr) => format!("{name} (build {build}.{ubr})"),
        None => format!("{name} (build {build})"),
    }
}

/// The system's name in the `/etc/os-release` form `diagnostics::os_name` reads:
/// `PRETTY_NAME="Windows 11 Pro 24H2 (build 26100.2894)"`.
pub fn os_release() -> Option<String> {
    let v = version()?;
    let pretty = pretty_name(
        v,
        reg_string(Hive::LocalMachine, CURRENT_VERSION, "EditionID").as_deref(),
        reg_string(Hive::LocalMachine, CURRENT_VERSION, "DisplayVersion").as_deref(),
        reg_dword(Hive::LocalMachine, CURRENT_VERSION, "UBR"),
    );
    Some(format!(
        "NAME=Windows\nVERSION_ID={}.{}.{}\nPRETTY_NAME=\"{pretty}\"\n",
        v.0, v.1, v.2
    ))
}

/// The NT kernel's version ("NT 10.0.26100").
pub fn kernel_release() -> Option<String> {
    version().map(|(major, minor, build)| format!("NT {major}.{minor}.{build}"))
}

/// The desktop: the Windows shell, always.
pub fn desktop() -> String {
    "Windows (Explorer shell)".into()
}

/// Never a Flatpak on Windows: no `/.flatpak-info` (the Linux module reads it; TASK-000045).
pub fn flatpak_info() -> Option<String> {
    None
}

/// The Flatpak runtime named in `/.flatpak-info`: none on Windows.
pub fn flatpak_runtime(_info: &str) -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_system_is_named() {
        assert_eq!(
            pretty_name(
                (10, 0, 26100),
                Some("Professional"),
                Some("24H2"),
                Some(2894)
            ),
            "Windows 11 Pro 24H2 (build 26100.2894)"
        );
        assert_eq!(
            pretty_name((10, 0, 19045), Some("Core"), None, None),
            "Windows 10 Home (build 19045)"
        );
        assert_eq!(
            pretty_name((6, 3, 9600), None, None, None),
            "Windows 6.3 (build 9600)"
        );
        let release = os_release().expect("RtlGetVersion");
        assert!(release.contains("PRETTY_NAME=\"Windows "), "{release}");
        assert!(kernel_release().is_some_and(|k| k.starts_with("NT ")));
    }
}

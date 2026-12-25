//! The system's version for the diagnostics report. `RtlGetVersion`, unlike `GetVersionEx`, does
//! not show an older version to an application without a manifest entry.

use super::win::{reg_dword, reg_string, Hive};

const CURRENT_VERSION: &str = r"SOFTWARE\Microsoft\Windows NT\CurrentVersion";

/// Major, minor, build.
fn version() -> Option<(u32, u32, u32)> {
    use windows_sys::Win32::System::SystemInformation::OSVERSIONINFOW;
    // SAFETY: an all-zero OSVERSIONINFOW is valid plain data; its size is set before the call.
    let mut info: OSVERSIONINFOW = unsafe { std::mem::zeroed() };
    info.dwOSVersionInfoSize = std::mem::size_of::<OSVERSIONINFOW>() as u32;
    // SAFETY: a writable OSVERSIONINFOW of the size it states.
    let status = unsafe { windows_sys::Wdk::System::SystemServices::RtlGetVersion(&mut info) };
    (status >= 0).then_some((info.dwMajorVersion, info.dwMinorVersion, info.dwBuildNumber))
}

/// "Windows 11 Pro 24H2 (build 26100.2894)".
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

/// In the `/etc/os-release` form `diagnostics::os_name` reads.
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

/// "NT 10.0.26100".
pub fn kernel_release() -> Option<String> {
    version().map(|(major, minor, build)| format!("NT {major}.{minor}.{build}"))
}

pub fn desktop() -> String {
    "Windows (Explorer shell)".into()
}

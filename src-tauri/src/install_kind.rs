//! How this Kodare was installed, for the diagnostics report.

use std::path::{Path, PathBuf};

use kodare_core::files::{self, Links};
use kodare_core::xdg;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InstallKind {
    /// Runs from an AppImage (`$APPIMAGE`); updated by downloading the new one.
    AppImage,
    /// The RPM, with Kodare's dnf repository configured: dnf updates it.
    DnfRepository,
    /// The RPM without the repository; updated by hand.
    Rpm,
    /// The .deb (dpkg knows the package); updated by hand.
    Deb,
    /// `<name>.app/Contents/MacOS/kodare` from the .dmg; updated by downloading the new one.
    MacApp,
    /// Anywhere else, such as a build of one's own.
    Other,
}

/// Of the RPM and the .deb.
pub const PACKAGE_EXE: &str = "/usr/bin/kodare";
/// In a `.repo` file of Kodare's dnf repository.
const DNF_REPOSITORY: &str = "kodare.app/rpm";

pub fn install_kind() -> InstallKind {
    let exe = std::env::current_exe().unwrap_or_default();
    let (appimage, appdir) = appimage_vars();
    install_kind_at(&exe, appimage, appdir, Path::new("/"))
}

/// `$APPIMAGE` (the file) and `$APPDIR` (its mount). They may be another AppImage's, inherited:
/// [`appimage_exe`] tells.
pub fn appimage_vars() -> (Option<PathBuf>, Option<PathBuf>) {
    (xdg::absolute_var("APPIMAGE"), xdg::absolute_var("APPDIR"))
}

/// Of the binary at `exe`; the system's files under `root`.
pub fn install_kind_at(
    exe: &Path,
    appimage: Option<PathBuf>,
    appdir: Option<PathBuf>,
    root: &Path,
) -> InstallKind {
    if appimage_exe(exe, appimage, appdir).is_some() {
        return InstallKind::AppImage;
    }
    if in_mac_app(exe) {
        return InstallKind::MacApp;
    }
    if exe != Path::new(PACKAGE_EXE) {
        return InstallKind::Other;
    }
    if root.join("var/lib/dpkg/info/kodare.list").is_file() {
        return InstallKind::Deb;
    }
    if dnf_repository(root) {
        return InstallKind::DnfRepository;
    }
    if root.join("usr/lib/sysimage/rpm").is_dir() || root.join("var/lib/rpm").is_dir() {
        return InstallKind::Rpm;
    }
    InstallKind::Other
}

/// The AppImage file, when `current` runs from inside that AppImage's mount.
pub fn appimage_exe(
    current: &Path,
    appimage: Option<PathBuf>,
    appdir: Option<PathBuf>,
) -> Option<PathBuf> {
    let appimage = appimage.filter(|a| a.is_file())?;
    current.starts_with(appdir?).then_some(appimage)
}

/// `<name>.app/Contents/MacOS/<exe>`.
fn in_mac_app(exe: &Path) -> bool {
    let Some(macos) = exe.parent() else {
        return false;
    };
    let Some(contents) = macos.parent() else {
        return false;
    };
    macos.file_name().is_some_and(|n| n == "MacOS")
        && contents.file_name().is_some_and(|n| n == "Contents")
        && contents
            .parent()
            .and_then(Path::extension)
            .is_some_and(|x| x == "app")
}

/// A `.repo` file in `<root>/etc/yum.repos.d` names it.
fn dnf_repository(root: &Path) -> bool {
    let Ok(entries) = std::fs::read_dir(root.join("etc/yum.repos.d")) else {
        return false;
    };
    entries.flatten().take(500).any(|e| {
        let path = e.path();
        path.extension().is_some_and(|x| x == "repo")
            && files::read(&path, Links::Follow, 64 * 1024)
                .is_ok_and(|b| String::from_utf8_lossy(&b).contains(DNF_REPOSITORY))
    })
}

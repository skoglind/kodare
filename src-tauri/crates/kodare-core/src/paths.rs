//! Kodare's own folders. The config folder holds project paths, the Jira site and e-mail, and
//! trust: 0700, its state files 0600.

use crate::platform::os;
use std::path::{Path, PathBuf};

pub use crate::xdg::config_dir;

/// In a project and in an AI workspace.
pub const KODARE_DIR: &str = ".kodare";

pub fn ensure_config_dir() -> crate::error::AppResult<PathBuf> {
    let dir = config_dir().ok_or_else(|| {
        crate::error::AppError::Invalid("neither XDG_CONFIG_HOME nor HOME is set".into())
    })?;
    crate::files::create_private_dir(&dir).map_err(|e| crate::error::AppError::io_at(&dir, e))?;
    Ok(dir)
}

/// Once at start, for folders and files made before Kodare created them private. Only what the user
/// owns and never through a link, so a dotfile repository stays as it is; best effort.
pub fn tighten_config_dir(dir: &Path) {
    let tighten = |path: &Path, want_dir: bool| {
        let Ok(meta) = std::fs::symlink_metadata(path) else {
            return;
        };
        let kind_ok = if want_dir {
            meta.is_dir()
        } else {
            meta.is_file()
        };
        let mode = os::mode_of(&meta);
        if kind_ok && os::private_owner_ok(&meta) && mode & 0o077 != 0 {
            let _ = os::set_mode(path, mode & !0o077);
        }
    };
    tighten(dir, true);
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        tighten(&entry.path(), false);
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn the_config_folder_is_closed_to_others_and_a_link_out_of_it_is_left() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("kodare");
        std::fs::create_dir(&dir).unwrap();
        let (app, outside) = (dir.join("app.json"), tmp.path().join("dotfiles.json"));
        for path in [&app, &outside] {
            std::fs::write(path, b"{}").unwrap();
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o644)).unwrap();
        }
        std::os::unix::fs::symlink(&outside, dir.join("settings.json")).unwrap();
        tighten_config_dir(&dir);
        let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!(
            (mode(&dir), mode(&app), mode(&outside)),
            (0o700, 0o600, 0o644)
        );
    }
}

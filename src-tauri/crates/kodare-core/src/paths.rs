//! Locations of Kodare's own files.
//!
//! The config folder holds project paths, the Jira site and e-mail, trust and auto levels: it is created 0700 and its
//! state files 0600 (SEC-09; `persist::atomic_write_private`). Existing ones are tightened at start
//! ([`tighten_config_dir`]).

use crate::platform::os;
use std::path::{Path, PathBuf};

pub use crate::xdg::config_dir;
#[cfg(all(test, unix))]
use crate::xdg::config_dir_from;

/// Returns the config directory, creating it (0700) if needed.
pub fn ensure_config_dir() -> crate::error::AppResult<PathBuf> {
    let dir = config_dir().ok_or_else(|| {
        crate::error::AppError::Invalid("neither XDG_CONFIG_HOME nor HOME is set".into())
    })?;
    create_private_dir(&dir).map_err(|e| crate::error::AppError::io_at(&dir, e))?;
    Ok(dir)
}

/// Creates `dir` with mode 0700 (its missing parents as usual) when it is missing (SEC-09). An existing folder is
/// left as it is; [`tighten_config_dir`] tightens it once at start.
pub fn create_private_dir(dir: &Path) -> std::io::Result<()> {
    if dir.is_dir() {
        return Ok(());
    }
    if let Some(parent) = dir.parent() {
        std::fs::create_dir_all(parent)?;
    }
    #[cfg_attr(windows, allow(unused_mut))]
    let mut builder = std::fs::DirBuilder::new();
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    match builder.create(dir) {
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists && dir.is_dir() => Ok(()),
        other => other,
    }
}

/// Removes the group and other bits of the config folder and of the regular files directly in it (SEC-09): once at
/// start, for folders and files made before Kodare created them private. Only what the user owns, never through a
/// symbolic link (a dotfile repository's links and their targets are left alone); best effort.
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
    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;

    #[cfg(unix)]
    #[test]
    fn prefers_absolute_xdg_config_home() {
        let got = config_dir_from(Some("/x/cfg".into()), Some("/home/u".into()));
        assert_eq!(got, Some(PathBuf::from("/x/cfg/kodare")));
    }

    #[cfg(unix)]
    #[test]
    fn ignores_relative_xdg_and_falls_back_to_home() {
        let got = config_dir_from(Some("rel".into()), Some("/home/u".into()));
        assert_eq!(got, Some(PathBuf::from("/home/u/.config/kodare")));
    }

    #[cfg(unix)]
    #[test]
    fn none_without_usable_base() {
        assert_eq!(config_dir_from(None, None), None);
        assert_eq!(config_dir_from(None, Some("rel".into())), None);
    }

    #[cfg(unix)]
    fn mode(p: &Path) -> u32 {
        std::fs::symlink_metadata(p).unwrap().permissions().mode() & 0o777
    }

    #[cfg(unix)]
    #[test]
    fn the_config_folder_is_created_private_and_its_parents_as_usual() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("cfg/kodare");
        create_private_dir(&dir).unwrap();
        assert_eq!(mode(&dir), 0o700);
        assert_eq!(mode(&tmp.path().join("cfg")) & 0o700, 0o700);
        // An existing folder is fine (and not changed here).
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o750)).unwrap();
        create_private_dir(&dir).unwrap();
        assert_eq!(mode(&dir), 0o750);
    }

    #[cfg(unix)]
    #[test]
    fn tightening_removes_group_and_other_bits_but_not_through_links() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("kodare");
        std::fs::create_dir(&dir).unwrap();
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
        let file = |name: &str, m: u32| {
            let p = dir.join(name);
            std::fs::write(&p, b"{}").unwrap();
            std::fs::set_permissions(&p, std::fs::Permissions::from_mode(m)).unwrap();
            p
        };
        let app = file("app.json", 0o644);
        let script = file("hook.sh", 0o755);
        let key = file("activity.key", 0o600);
        let outside = tmp.path().join("dotfiles.json");
        std::fs::write(&outside, b"{}").unwrap();
        std::fs::set_permissions(&outside, std::fs::Permissions::from_mode(0o644)).unwrap();
        std::os::unix::fs::symlink(&outside, dir.join("settings.json")).unwrap();
        let sub = dir.join("sub");
        std::fs::create_dir(&sub).unwrap();
        std::fs::set_permissions(&sub, std::fs::Permissions::from_mode(0o755)).unwrap();

        tighten_config_dir(&dir);
        assert_eq!(mode(&dir), 0o700);
        assert_eq!(mode(&app), 0o600);
        assert_eq!(mode(&script), 0o700);
        assert_eq!(mode(&key), 0o600);
        assert_eq!(mode(&outside), 0o644, "a link's target is not changed");
        assert_eq!(mode(&sub), 0o755, "only the files directly in the folder");
        // A missing folder is no error.
        tighten_config_dir(&tmp.path().join("missing"));
    }
}

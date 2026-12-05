//! The XDG config location, with no other dependency: shared by the app (`paths`) and the `kodare-statusline` binary,
//! which includes this file directly so it does not link the app (D-090).
//!
//! **In a Flatpak** (TASK-000045, T-PUB-07e) Flatpak points `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_STATE_HOME` and
//! `XDG_CACHE_HOME` into `~/.var/app/app.kodare.Kodare/`, and keeps the host's values (when the host set them) in
//! `HOST_XDG_*`. Kodare reads the host's ([`base_var`]): a Flatpak Kodare shares `~/.config/kodare`,
//! `~/.local/state/kodare` and the trash with a native install (the manifest grants the home folder), so settings,
//! the projects registry, trust records, `decisions-auto.json` and the log are the same whichever package runs, the
//! README's paths hold for every package, and the helpers Claude Code runs (also in the sandbox) see the same files.

use std::ffi::OsString;
use std::path::PathBuf;

/// `$XDG_CONFIG_HOME/kodare`, falling back to `$HOME/.config/kodare` (XDG Base Directory spec:
/// an unset or relative `XDG_CONFIG_HOME` is ignored); the host's folder in a Flatpak ([`base_var`]).
pub fn config_dir() -> Option<PathBuf> {
    config_dir_from(base_var("XDG_CONFIG_HOME"), home())
}

/// The user's home folder: `$HOME`; on Windows, where it is usually unset, `%USERPROFILE%` (TASK-000132: Kodare's
/// folders are the same dot folders there — `~/.config/kodare`, `~/.local/state/kodare` — as Claude Code keeps
/// `~/.claude` on Windows too).
pub fn home() -> Option<PathBuf> {
    let home = std::env::var_os("HOME");
    #[cfg(windows)]
    let home = home
        .filter(|h| !h.is_empty())
        .or_else(|| std::env::var_os("USERPROFILE"));
    home.filter(|h| !h.is_empty()).map(PathBuf::from)
}

/// Whether this process runs in a Flatpak sandbox (TASK-000046, T-PUB-07): `/.flatpak-info`, which Flatpak puts at the
/// root of every sandbox. Not `FLATPAK_ID` alone, which a process on the host can inherit.
pub fn flatpak() -> bool {
    std::path::Path::new("/.flatpak-info").is_file()
}

/// The XDG base-directory variable `name` (`XDG_CONFIG_HOME`, `XDG_STATE_HOME`, `XDG_DATA_HOME`, `XDG_CACHE_HOME`) as
/// the host has it: the variable itself, or in a Flatpak `HOST_<name>` (unset when the host did not set it: the
/// caller's `$HOME` default then applies, which is the host's default). Each caller still ignores a relative value.
pub fn base_var(name: &str) -> Option<PathBuf> {
    base_var_from(name, flatpak(), |k| std::env::var_os(k))
}

/// [`base_var`] with the sandbox test and the environment given.
pub fn base_var_from(
    name: &str,
    flatpak: bool,
    var: impl Fn(&str) -> Option<OsString>,
) -> Option<PathBuf> {
    let key = if flatpak {
        format!("HOST_{name}")
    } else {
        name.to_owned()
    };
    var(&key).map(PathBuf::from)
}

/// The folders of the runtime folder (`$XDG_RUNTIME_DIR`) a Flatpak Kodare shares with the host: the manifest's
/// `--filesystem=xdg-run/kodare:create` (Claude Code's per-terminal hook files, the usage snapshot) and
/// `xdg-run/kodare-backups:create` (the backups before a save).
pub const FLATPAK_RUNTIME_SHARES: [&str; 2] = ["kodare", "kodare-backups"];

/// Flatpak creates a `:create` folder 0755 when it is missing, which Kodare's private-folder checks refuse (the hooks
/// and the backups would stop working on a fresh system). Makes each of [`FLATPAK_RUNTIME_SHARES`] under `runtime`
/// 0700 again when it is a plain folder of this user's inside a private `runtime` (no one else can have put it
/// there). Anything else is left alone for those checks to refuse. Called at start in a Flatpak only.
#[cfg(unix)]
pub fn tighten_runtime_shares(runtime: &std::path::Path) {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    // SAFETY: geteuid has no preconditions.
    let uid = unsafe { libc::geteuid() };
    let private_parent = std::fs::symlink_metadata(runtime)
        .is_ok_and(|m| m.is_dir() && m.uid() == uid && m.mode() & 0o077 == 0);
    if !private_parent {
        return;
    }
    for name in FLATPAK_RUNTIME_SHARES {
        let dir = runtime.join(name);
        let Ok(m) = std::fs::symlink_metadata(&dir) else {
            continue;
        };
        if m.file_type().is_dir() && m.uid() == uid && m.mode() & 0o077 != 0 {
            let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
        }
    }
}

pub fn config_dir_from(xdg: Option<PathBuf>, home: Option<PathBuf>) -> Option<PathBuf> {
    let base = match xdg.filter(|p| p.is_absolute()) {
        Some(p) => p,
        None => home.filter(|p| p.is_absolute())?.join(".config"),
    };
    Some(base.join("kodare"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<OsString> {
        let pairs: Vec<(String, String)> = pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();
        move |k| {
            pairs
                .iter()
                .find(|(key, _)| key == k)
                .map(|(_, v)| v.into())
        }
    }

    #[cfg(unix)]
    #[test]
    fn the_shared_runtime_folders_are_made_private_only_inside_a_private_runtime_folder() {
        use std::os::unix::fs::PermissionsExt;
        let mode = |p: &std::path::Path| {
            std::fs::symlink_metadata(p).unwrap().permissions().mode() & 0o777
        };
        let set = |p: &std::path::Path, m: u32| {
            std::fs::set_permissions(p, std::fs::Permissions::from_mode(m)).unwrap()
        };
        let t = tempfile::tempdir().unwrap();
        let runtime = t.path().join("run");
        std::fs::create_dir(&runtime).unwrap();
        let hooks = runtime.join("kodare");
        let backups = runtime.join("kodare-backups");
        let other = runtime.join("other");
        for d in [&hooks, &backups, &other] {
            std::fs::create_dir(d).unwrap();
            set(d, 0o755);
        }
        // A runtime folder open to others: nothing is touched.
        set(&runtime, 0o755);
        tighten_runtime_shares(&runtime);
        assert_eq!(mode(&hooks), 0o755);
        set(&runtime, 0o700);
        tighten_runtime_shares(&runtime);
        assert_eq!((mode(&hooks), mode(&backups)), (0o700, 0o700));
        assert_eq!(mode(&other), 0o755, "only the shared folders");
        // A link in place of a shared folder is left for the checks to refuse.
        std::fs::remove_dir(&backups).unwrap();
        std::os::unix::fs::symlink(&other, &backups).unwrap();
        tighten_runtime_shares(&runtime);
        assert_eq!(mode(&other), 0o755);
    }

    #[test]
    fn natively_the_variable_itself() {
        let e = env(&[
            ("XDG_CONFIG_HOME", "/home/u/cfg"),
            ("HOST_XDG_CONFIG_HOME", "/elsewhere"),
        ]);
        assert_eq!(
            base_var_from("XDG_CONFIG_HOME", false, &e),
            Some(PathBuf::from("/home/u/cfg"))
        );
        assert_eq!(base_var_from("XDG_STATE_HOME", false, &e), None);
    }

    #[cfg(unix)]
    #[test]
    fn in_a_flatpak_the_hosts_value_never_the_sandboxs() {
        let sandbox = env(&[
            (
                "XDG_CONFIG_HOME",
                "/home/u/.var/app/app.kodare.Kodare/config",
            ),
            (
                "XDG_STATE_HOME",
                "/home/u/.var/app/app.kodare.Kodare/.local/state",
            ),
            ("HOST_XDG_STATE_HOME", "/home/u/state"),
        ]);
        // The host set none: the caller's $HOME default (~/.config/kodare), shared with a native install.
        let none = base_var_from("XDG_CONFIG_HOME", true, &sandbox);
        assert_eq!(none, None);
        assert_eq!(
            config_dir_from(none, Some("/home/u".into())),
            Some(PathBuf::from("/home/u/.config/kodare"))
        );
        assert_eq!(
            base_var_from("XDG_STATE_HOME", true, &sandbox),
            Some(PathBuf::from("/home/u/state"))
        );
    }
}

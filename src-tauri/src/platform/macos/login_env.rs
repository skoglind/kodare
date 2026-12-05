//! The environment a macOS app starts with (TASK-000023, PLAT-13; macOS only, no Linux counterpart). An app opened
//! from the Finder, the Dock or Launchpad gets launchd's environment, not a shell's:
//!
//! - `PATH` is `/usr/bin:/bin:/usr/sbin:/sbin`, so `git` from Homebrew or Xcode's command line tools in `/usr/local`,
//!   `gh` and `claude` are not found by Kodare's own calls (`git.rs`, `github.rs`, `proc::run`). [`adopt`] puts the
//!   login shell's `PATH` in front ([`crate::claude_cli::login_path`]: `$SHELL -l -i -c`, an interactive login shell
//!   as the terminals start, which runs `/etc/zprofile`'s `path_helper` — `/etc/paths`, `/etc/paths.d` —,
//!   `~/.zprofile`, where Homebrew's `brew shellenv` goes, and `~/.zshrc`, where nvm and many setups put theirs; the
//!   value is read between markers, so what the rc files print does not matter; 3 s at most, then `-l -c` alone as
//!   in stage 1, TASK-000122), keeping the entries it had after them; only absolute entries (a relative one would run
//!   what a project brings).
//! - No `LANG`: a shell in Kodare's terminals would run in the "C" locale and show UTF-8 as escapes. Unless the
//!   environment names a locale (`LC_ALL`, `LC_CTYPE`, `LANG`), [`adopt`] sets `LANG` from the user's region
//!   (`AppleLocale`, e.g. `sv_SE` → `sv_SE.UTF-8`) when the system has that locale, else `en_US.UTF-8` — what
//!   Terminal.app does.
//!
//! Called once at the start of `run()`, before Tauri starts its threads. Started from a terminal (`kodare .`), the
//! environment is already a shell's and nothing changes but the merge.

use std::ffi::{OsStr, OsString};
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::path::Path;

use objc2_foundation::{NSString, NSUserDefaults};

/// Adopts the login shell's `PATH` and a UTF-8 `LANG` (see the module).
pub fn adopt() {
    let current = std::env::var_os("PATH").unwrap_or_default();
    let login = crate::claude_cli::login_path();
    std::env::set_var("PATH", merge_paths(&login, &current));
    let named = ["LC_ALL", "LC_CTYPE", "LANG"]
        .iter()
        .any(|k| std::env::var_os(k).is_some_and(|v| !v.is_empty()));
    if !named {
        std::env::set_var(
            "LANG",
            utf8_locale(apple_locale().as_deref(), |l| {
                Path::new("/usr/share/locale").join(l).is_dir()
            }),
        );
    }
}

/// `first`'s absolute entries, then `then`'s absolute entries not in it, joined by `:`.
pub fn merge_paths(first: &OsStr, then: &OsStr) -> OsString {
    let mut out: Vec<&[u8]> = Vec::new();
    for entry in first
        .as_bytes()
        .split(|b| *b == b':')
        .chain(then.as_bytes().split(|b| *b == b':'))
    {
        if entry.first() == Some(&b'/') && !out.contains(&entry) {
            out.push(entry);
        }
    }
    OsString::from_vec(out.join(&b':'))
}

/// The user's region as macOS keeps it (`AppleLocale`: `sv_SE`, `en_US@rg=sezzzz`).
fn apple_locale() -> Option<String> {
    NSUserDefaults::standardUserDefaults()
        .stringForKey(&NSString::from_str("AppleLocale"))
        .map(|s| s.to_string())
}

/// `<language>_<REGION>.UTF-8` from an `AppleLocale` value when `exists` says the system has it, else `en_US.UTF-8`.
pub fn utf8_locale(apple: Option<&str>, exists: impl Fn(&str) -> bool) -> String {
    let base = apple
        .map(|l| l.split('@').next().unwrap_or(l))
        .filter(|l| l.len() <= 16 && l.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'));
    match base {
        Some(l) if exists(&format!("{l}.UTF-8")) => format!("{l}.UTF-8"),
        _ => "en_US.UTF-8".into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_login_path_comes_first_and_relative_entries_are_dropped() {
        assert_eq!(
            merge_paths(
                OsStr::new("/opt/homebrew/bin:/usr/bin:bin:"),
                OsStr::new("/usr/bin:/bin:/usr/sbin:/sbin:.")
            ),
            OsString::from("/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin")
        );
        assert_eq!(
            merge_paths(OsStr::new(""), OsStr::new("/bin")),
            OsString::from("/bin")
        );
    }

    #[test]
    fn a_utf8_locale_from_the_region_when_the_system_has_it() {
        let has = |l: &str| l == "sv_SE.UTF-8";
        assert_eq!(utf8_locale(Some("sv_SE"), has), "sv_SE.UTF-8");
        assert_eq!(utf8_locale(Some("sv_SE@rg=sezzzz"), has), "sv_SE.UTF-8");
        assert_eq!(utf8_locale(Some("xx_YY"), has), "en_US.UTF-8");
        assert_eq!(utf8_locale(Some("../etc"), |_| true), "en_US.UTF-8");
        assert_eq!(utf8_locale(None, has), "en_US.UTF-8");
    }
}

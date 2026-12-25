//! An app opened from the Finder gets launchd's environment, not a shell's. Called once at the
//! start of `run()`, before any thread.
//! - Its `PATH` lacks Homebrew's and the user's own folders: the login shell's `PATH` goes in
//!   front, absolute entries only, as a relative one would run what a project brings.
//! - It has no `LANG`: a terminal's shell would run in the "C" locale and show UTF-8 as escapes.
//!   Unless a locale is named, it is set from the user's region, as Terminal.app does.

use std::ffi::{OsStr, OsString};
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::path::Path;

use objc2_foundation::{NSString, NSUserDefaults};

pub fn adopt(login_path: fn() -> OsString) {
    let current = std::env::var_os("PATH").unwrap_or_default();
    let login = login_path();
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

/// Only absolute entries, each once, joined by `:`.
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

/// `sv_SE`, `en_US@rg=sezzzz`.
fn apple_locale() -> Option<String> {
    NSUserDefaults::standardUserDefaults()
        .stringForKey(&NSString::from_str("AppleLocale"))
        .map(|s| s.to_string())
}

/// `<language>_<REGION>.UTF-8` when `exists` says the system has it, else `en_US.UTF-8`.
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
}

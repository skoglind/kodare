//! Whether a path names a network share, by its text alone. On Windows even a look at `\\server\x` logs
//! in to that server with the user's name and password hash, so a path that came from a project, or from
//! a program's output, is judged here before the file system is asked.

use std::path::Path;

/// Whether to look at `path` would contact a server that none of `known` is on. `known`: folders the
/// user chose, such as the project's own.
pub fn is_foreign(path: &Path, known: &[&Path]) -> bool {
    server(path).is_some_and(|s| known.iter().all(|k| server(k).as_ref() != Some(&s)))
}

/// Of `\\server\share`, `//server/share`, `\\?\UNC\server\share`, and every device path (`\\.\…`, `\\?\…`) that is not
/// plainly a local drive or volume. In lower case; empty for a device path, which is then never the same as a known one's.
fn server(path: &Path) -> Option<String> {
    let text = path.to_string_lossy().replace('/', "\\");
    // `\??\` is the kernel's own form, which a link's target can have.
    let device = [r"\\?\", r"\??\", r"\\.\"]
        .iter()
        .find_map(|p| text.strip_prefix(p));
    let rest = match device {
        Some(rest) if is_local_volume(rest) => return None,
        Some(rest) => match rest.get(..4) {
            Some(unc) if unc.eq_ignore_ascii_case(r"UNC\") => &rest[4..],
            _ => return Some(rest.to_lowercase()),
        },
        None => text.strip_prefix(r"\\")?,
    };
    let host = rest.trim_start_matches('\\').split('\\').next();
    Some(host.unwrap_or_default().to_lowercase())
}

/// `C:`, `C:\…` or `Volume{…}\…`.
fn is_local_volume(rest: &str) -> bool {
    let first = rest.split('\\').next().unwrap_or_default();
    let b = first.as_bytes();
    (b.len() == 2 && b[0].is_ascii_alphabetic() && b[1] == b':')
        || (first.to_ascii_lowercase().starts_with("volume{") && first.ends_with('}'))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shares_and_device_paths_are_told_by_their_text() {
        for p in [
            r"\\nas\share",
            r"\\nas\share\a b\c",
            "//nas/share",
            r"\/nas/share",
            r"\\?\UNC\nas\share",
            r"\\?\unc\nas\share",
            r"\??\UNC\nas\share",
            r"\\.\UNC\nas\share",
            r"\\?\GLOBALROOT\Device\Mup\nas\share",
            r"\\.\pipe\x",
            r"\\host@SSL\DavWWWRoot\p",
            r"\\",
        ] {
            assert!(is_foreign(Path::new(p), &[]), "{p}");
        }
        for p in [
            r"C:\Users\a",
            "C:/Users/a",
            r"\\?\C:\Users\a",
            r"\\.\C:\Users\a",
            r"\\?\Volume{0a1b}\a",
            r"\Users\a",
            "/home/a",
            "a/b",
            "../nas",
            "",
        ] {
            assert!(!is_foreign(Path::new(p), &[]), "{p}");
        }
    }

    #[test]
    fn a_server_the_project_is_on_already_is_not_foreign() {
        let foreign = |p: &str, known: &str| is_foreign(Path::new(p), &[Path::new(known)]);
        assert!(foreign(r"\\evil\x", r"C:\p"));
        assert!(foreign(r"\\evil\x", r"\\nas\p"));
        assert!(foreign(r"\\nas2\x", r"\\nas\p"));
        assert!(foreign(r"\\?\GLOBALROOT\Device\Mup\evil\x", r"\\nas\p"));
        assert!(!foreign(r"\\NAS\other", r"\\nas\p"));
        assert!(!foreign("//nas/other", r"\\?\UNC\nas\p"));
        assert!(!foreign(r"D:\x", r"\\nas\p"));
    }
}

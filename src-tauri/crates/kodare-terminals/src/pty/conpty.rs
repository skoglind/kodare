//! What the ConPTY back end (`session_windows.rs`) works out from data alone: the terminal's foreground program, the
//! working folder a shell reports, the default shell. Compiled and tested on every OS.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use crate::platform::process::started_at_ms;

/// PowerShell 7 (`pwsh.exe` on `path`), else Windows PowerShell, else `comspec` (`cmd.exe`).
pub fn default_shell(
    path: Option<OsString>,
    system_root: Option<OsString>,
    comspec: Option<OsString>,
    is_file: impl Fn(&Path) -> bool,
) -> PathBuf {
    let pwsh = kodare_core::process::windows_path_dirs(path)
        .into_iter()
        .map(|d| d.join("pwsh.exe"))
        .find(|p| is_file(p));
    pwsh.or_else(|| {
        system_root
            .map(|r| {
                PathBuf::from(r)
                    .join("System32")
                    .join("WindowsPowerShell")
                    .join("v1.0")
                    .join("powershell.exe")
            })
            .filter(|p| is_file(p))
    })
    .or_else(|| comspec.map(PathBuf::from).filter(|p| is_file(p)))
    .unwrap_or_else(|| PathBuf::from("powershell.exe"))
}

/// The newest process `shell` started that still runs, in `table` (pid, parent pid, name): the terminal's foreground
/// program on Windows. Console hosts (`conhost.exe`, `OpenConsole.exe`) are skipped. The newest is the one started
/// last (by start time, else the highest pid).
pub fn foreground_child(table: &[(u32, u32, String)], shell: i32) -> Option<i32> {
    let shell = u32::try_from(shell).ok()?;
    table
        .iter()
        .filter(|(pid, ppid, name)| {
            *ppid == shell
                && *pid != shell
                && !name.eq_ignore_ascii_case("conhost.exe")
                && !name.eq_ignore_ascii_case("OpenConsole.exe")
        })
        .max_by_key(|(pid, _, _)| (started_at_ms(*pid).unwrap_or(0), *pid))
        .and_then(|(pid, _, _)| i32::try_from(*pid).ok())
}

/// Finds the working folder a shell reports in its output: `OSC 9;9;<path>` (ConEmu's, which Windows Terminal and
/// ConPTY pass on; the path may be in double quotes) or `OSC 7;file://<host>/<path>` (percent-encoded), ended by BEL
/// or ST. A sequence split across reads is kept (at most 4 KiB) until its end arrives.
#[derive(Default)]
pub struct CwdScanner {
    /// The bytes of an unfinished OSC after its `ESC ]`.
    pending: Option<Vec<u8>>,
    /// The previous chunk ended in ESC.
    esc: bool,
}

impl CwdScanner {
    const MAX: usize = 4096;

    /// The last folder reported in `bytes` (with what came before), if any.
    pub fn feed(&mut self, bytes: &[u8]) -> Option<PathBuf> {
        let mut found = None;
        for &b in bytes {
            if let Some(osc) = self.pending.as_mut() {
                let st = self.esc && b == b'\\';
                if b == 0x07 || st {
                    if st {
                        osc.pop();
                    }
                    let osc = self.pending.take().unwrap_or_default();
                    found = reported_dir(&osc).or(found);
                } else if osc.len() >= Self::MAX {
                    self.pending = None;
                } else {
                    osc.push(b);
                }
            } else if self.esc && b == b']' {
                self.pending = Some(Vec::new());
            }
            self.esc = b == 0x1b;
        }
        found
    }
}

/// The folder in one OSC's text (after `ESC ]`, before its end).
fn reported_dir(osc: &[u8]) -> Option<PathBuf> {
    let text = std::str::from_utf8(osc).ok()?;
    let path = if let Some(p) = text.strip_prefix("9;9;") {
        p.trim_matches('"').to_owned()
    } else {
        let uri = text.strip_prefix("7;file://")?;
        let encoded = &uri[uri.find('/')?..];
        let decoded = crate::percent::decode_string(encoded)?;
        // `/C:/x` names `C:/x`; `///server/share` a UNC path (`//server/share`).
        let b = decoded.as_bytes();
        let drive = b.len() >= 3 && b[0] == b'/' && b[1].is_ascii_alphabetic() && b[2] == b':';
        if drive || decoded.starts_with("///") {
            decoded[1..].to_owned()
        } else {
            decoded
        }
    };
    #[cfg(windows)]
    let path = path.replace('/', "\\");
    let path = PathBuf::from(path);
    path.is_absolute().then_some(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_working_folder_is_found_in_osc_9_9_and_osc_7_also_across_reads() {
        // (OSC 9;9 path, OSC 7 path, the folder OSC 7 names)
        let (nine, seven, decoded) = if cfg!(windows) {
            (r"C:\Users\u\p", "/C:/Users/u/my%20p", r"C:\Users\u\my p")
        } else {
            ("/home/u/p", "/home/u/my%20p", "/home/u/my p")
        };
        let mut s = CwdScanner::default();
        let osc = format!("text\x1b]9;9;\"{nine}\"\x07more");
        assert_eq!(s.feed(osc.as_bytes()), Some(PathBuf::from(nine)));
        // Split across reads (also right after the ESC), ended by ST.
        let osc = format!("\x1b]7;file://host{seven}\x1b\\");
        let (a, b) = osc.as_bytes().split_at(5);
        assert_eq!(s.feed(a), None);
        assert_eq!(s.feed(b), Some(PathBuf::from(decoded)));
        assert_eq!(s.feed(b"\x1b"), None);
        assert_eq!(
            s.feed(format!("]9;9;{nine}\x07").as_bytes()),
            Some(PathBuf::from(nine))
        );
        // A relative path, another OSC, a broken escape: nothing.
        assert_eq!(s.feed(b"\x1b]9;9;relative\x07"), None);
        assert_eq!(s.feed(b"\x1b]0;title\x07"), None);
        assert_eq!(s.feed(b"\x1b]7;file://h/x%zz\x07"), None);
        // An unfinished sequence longer than the limit is dropped.
        let mut long = b"\x1b]9;9;/".to_vec();
        long.extend(vec![b'a'; 5000]);
        long.push(0x07);
        assert_eq!(s.feed(&long), None);
    }
}

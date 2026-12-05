//! The desktop's own handlers on macOS (TASK-000023, PLAT-13): opening a URI with its default application and showing
//! an entry in the Finder, both through `/usr/bin/open` (Launch Services; `open -R` reveals). The program gets
//! [`crate::child_env`]'s changes like every program Kodare starts. A blocking wait on the blocking pool, at most
//! `timeout` (the caller's).

use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const OPEN: &str = "/usr/bin/open";

/// The path a `file://` URI names (`reveal::file_uri` percent-encodes every byte outside `A-Za-z0-9-_.~/`).
pub fn uri_path(uri: &str) -> Option<std::path::PathBuf> {
    let rest = uri.strip_prefix("file://")?;
    let bytes = rest.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = std::str::from_utf8(bytes.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    use std::os::unix::ffi::OsStringExt;
    let path = std::path::PathBuf::from(std::ffi::OsString::from_vec(out));
    path.is_absolute().then_some(path)
}

/// Runs `open` with `args`, waiting at most `timeout`; the error names what went wrong.
fn run_open(args: &[&std::ffi::OsStr], timeout: Duration) -> Result<(), String> {
    let mut command = Command::new(OPEN);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    for (key, value) in crate::child_env::current() {
        match value {
            Some(v) => command.env(key, v),
            None => command.env_remove(key),
        };
    }
    let mut child = command.spawn().map_err(|e| format!("{OPEN}: {e}"))?;
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return Ok(()),
            Ok(Some(status)) => return Err(format!("{OPEN} failed ({status})")),
            Ok(None) if start.elapsed() >= timeout => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("it did not answer in time".into());
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(20)),
            Err(e) => return Err(e.to_string()),
        }
    }
}

/// Shows the entry at `uri` (a `file://` URI) selected in a Finder window (`open -R`). Blocking: call it on the
/// blocking pool.
pub fn show_items(uri: &str) -> Result<(), String> {
    let path = uri_path(uri).ok_or_else(|| format!("not a file URI: {uri}"))?;
    run_open(
        &["-R".as_ref(), "--".as_ref(), path.as_os_str()],
        Duration::from_secs(10),
    )
}

/// Opens `uri` with its default application; the error text names what went wrong.
pub async fn launch_uri(uri: String, timeout: Duration) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        // A `file://` URI is opened as its path (Launch Services resolves both; the path keeps `open` from reading a
        // percent-encoded name literally).
        match uri_path(&uri) {
            Some(path) => run_open(&["--".as_ref(), path.as_os_str()], timeout),
            None => run_open(&[uri.as_ref()], timeout),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_uri_names_its_path() {
        assert_eq!(
            uri_path("file:///Users/a/My%20Project/x%C3%A5.md"),
            Some(std::path::PathBuf::from("/Users/a/My Project/xå.md"))
        );
        assert_eq!(uri_path("https://example.com"), None);
        assert_eq!(uri_path("file://rel"), None);
        assert_eq!(uri_path("file:///a%2"), None);
    }
}

//! Opening a URI and showing an entry in the Finder, both through `/usr/bin/open`, which gets
//! [`crate::child_env`]'s changes like every program Kodare starts.

use std::ffi::OsStr;
use std::path::Path;
use std::time::Duration;

use crate::percent::uri_path;
use crate::proc::{self, ProcError, Spec};

const SHOW_WITHIN: Duration = Duration::from_secs(10);

const OPEN: &str = "/usr/bin/open";

/// The error names what went wrong.
fn run_open(args: Vec<&OsStr>, timeout: Duration) -> Result<(), String> {
    match proc::run(&Spec::new(OPEN, args, Path::new(""), timeout, 4096)) {
        Ok(out) if out.success() => Ok(()),
        Ok(out) => Err(format!("{OPEN} failed (exit code {:?})", out.code)),
        Err(ProcError::Timeout(..)) => Err("it did not answer in time".into()),
        Err(e) => Err(e.to_string()),
    }
}

/// Selected in a Finder window. `uri` is a `file://` URI. Blocking.
pub fn show_items(uri: &str) -> Result<(), String> {
    let path = uri_path(uri).ok_or_else(|| format!("not a file URI: {uri}"))?;
    run_open(proc::args(&["-R"], &[path.as_os_str()]), SHOW_WITHIN)
}

/// The error names what went wrong.
pub async fn launch_uri(uri: String, timeout: Duration) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        // As its path, which keeps `open` from reading a percent-encoded name literally.
        match uri_path(&uri) {
            Some(path) => run_open(proc::args(&[], &[path.as_os_str()]), timeout),
            None => run_open(vec![uri.as_ref()], timeout),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

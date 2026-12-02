//! Helpers shared by the integration tests (`mod support;` in a test file).
//!
//! **Fake programs** (T-INV-70): a test that writes a script and then runs it races every other test thread of the
//! same binary. Between its `fork` and its `exec`, a child another thread is starting holds a copy of every open
//! descriptor of this process (close-on-exec acts only at the `exec`), so for that moment the script's write handle is
//! still open, and running the script fails with `ETXTBSY` ("Text file busy"). Under load (parallel test binaries,
//! builds) that moment grows and the failure shows (seen in `claude_cli.rs`). [`write_program`] writes the file from
//! a child process instead: this process never holds a descriptor of it, so no fork can leak one.

#![allow(dead_code)]

use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// Writes `content` to `path` (parent folders created, an existing file replaced) with mode 0755, through a child
/// `sh`, so running it at once never fails with "Text file busy" (see the module comment). Returns `path`.
pub fn write_program(path: &Path, content: &str) -> PathBuf {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).unwrap();
    }
    let mut sh = Command::new("/bin/sh")
        .args(["-c", "cat > \"$1\" && chmod 755 \"$1\"", "write-program"])
        .arg(path)
        .stdin(Stdio::piped())
        .spawn()
        .expect("/bin/sh for writing a fake program");
    sh.stdin
        .take()
        .unwrap()
        .write_all(content.as_bytes())
        .unwrap();
    let status = sh.wait().unwrap();
    assert!(status.success(), "writing {} failed", path.display());
    path.to_path_buf()
}

/// A `#!/bin/sh` script at `path` running `body` (see [`write_program`]).
pub fn write_script(path: &Path, body: &str) -> PathBuf {
    write_program(path, &format!("#!/bin/sh\n{body}\n"))
}

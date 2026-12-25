//! Helpers for the integration tests.
//! A test that cannot run here must fail, naming what is missing ([`need`]), unless
//! `KODARE_TEST_MAY_SKIP=1` is set.

#![allow(dead_code)]

pub mod hooks;
pub mod http;

/// Records what it carries, as JSON values.
pub fn recorder<T: serde::Serialize + Clone>() -> (
    tauri::ipc::Channel<T>,
    std::sync::Arc<std::sync::Mutex<Vec<serde_json::Value>>>,
) {
    let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let into = std::sync::Arc::clone(&seen);
    let channel = tauri::ipc::Channel::new(move |body| {
        if let tauri::ipc::InvokeResponseBody::Json(json) = body {
            into.lock()
                .unwrap()
                .push(serde_json::from_str(&json).unwrap());
        }
        Ok(())
    });
    (channel, seen)
}

/// Every send fails: the listener's page is gone.
pub fn failing_channel<T>() -> tauri::ipc::Channel<T> {
    tauri::ipc::Channel::new(|_| Err(tauri::Error::WindowNotFound))
}

use std::path::{Path, PathBuf};

/// A refusal is retried for up to 20 s: inotify instances are counted per user (often 128), the
/// desktop may use most of them, and each test running beside this one holds one.
pub fn new_watch(
    sink: impl Fn(kodare_lib::files::watch::WatchBatch) + Send + Sync + Clone + 'static,
) -> kodare_lib::files::watch::WatchCore {
    let started = std::time::Instant::now();
    loop {
        match kodare_lib::files::watch::WatchCore::new(sink.clone()) {
            Ok(core) => return core,
            Err(e) if started.elapsed().as_secs() >= 20 => panic!("no watcher: {e}"),
            Err(_) => std::thread::sleep(std::time::Duration::from_millis(20)),
        }
    }
}

/// A shell in a PTY and its output.
pub mod term;

/// Writes `content` to `path` with mode 0755, for a test that runs it at once. A child `sh` writes
/// it: another test thread's child holds a copy of every open descriptor of this process between
/// its `fork` and `exec`, and running a file that is still open for writing fails with "Text file
/// busy". Returns `path`.
#[cfg(unix)]
pub fn write_program(path: &Path, content: &str) -> PathBuf {
    use std::io::Write;
    use std::process::{Command, Stdio};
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

/// Written directly: Windows has no `fork`. Returns `path`.
#[cfg(windows)]
pub fn write_program(path: &Path, content: &str) -> PathBuf {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).unwrap();
    }
    std::fs::write(path, content).unwrap();
    path.to_path_buf()
}

/// A `#!/bin/sh` script, by [`write_program`].
pub fn write_script(path: &Path, body: &str) -> PathBuf {
    write_program(path, &format!("#!/bin/sh\n{body}\n"))
}

#[allow(unused_imports)] // not every test binary has paths of its own
pub use kodare_testkit::{may_skip, need_that, test_abs as abs};

/// `tool`: a name looked up on `PATH`, or an absolute path.
pub fn need(tool: &str) -> bool {
    let found = if tool.contains('/') {
        Path::new(tool).is_file()
    } else {
        std::env::var_os("PATH")
            .is_some_and(|p| std::env::split_paths(&p).any(|d| d.join(tool).is_file()))
    };
    need_that(found, tool)
}

#[cfg(unix)]
pub fn need_not_root() -> bool {
    // SAFETY: `geteuid` has no preconditions.
    need_that(unsafe { libc::geteuid() } != 0, "a user other than root")
}

/// Each file in `dir` has its `mod` line in `main`, the text of the folder's `main.rs`: one without
/// it is not compiled, and its tests would be missing without a word.
pub fn every_file_is_a_module(dir: &str, main: &str) {
    for entry in std::fs::read_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join(dir)).unwrap() {
        let file = entry.unwrap().file_name().into_string().unwrap();
        if file.ends_with(".cases.json") {
            continue;
        }
        let name = file.strip_suffix(".rs").unwrap_or(&file);
        assert!(
            name == "main" || main.lines().any(|l| l == format!("mod {name};")),
            "{file} has no `mod {name};` in {dir}/main.rs"
        );
    }
}

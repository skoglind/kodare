//! What `proc::run` children and terminals really get when Kodare runs from an AppImage (T-INV-12, PLAT-03). One test
//! only: it changes this test binary's own environment.
//!
//! Unix only: the AppImage is a Linux package (its `:`-separated `PATH`), and the children here are `/bin/sh`.
#![cfg(unix)]

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use kodare_lib::proc::{self, Spec};
use kodare_lib::pty::session::{Session, SessionEvent, SpawnSpec};

const SCRIPT: &str =
    "printf '[%s|%s|%s|%s|%s]' \"${LD_LIBRARY_PATH-unset}\" \"$PATH\" \"${GTK_THEME-unset}\" \
                      \"${APPDIR-unset}\" \"${XDG_DATA_DIRS-unset}\"";

#[test]
fn children_and_terminals_get_the_scrubbed_environment() {
    let appdir = "/tmp/.mount_kodareTest01";
    let path = std::env::var("PATH").unwrap_or_else(|_| "/usr/bin:/bin".into());
    std::env::set_var("APPDIR", appdir);
    std::env::set_var("LD_LIBRARY_PATH", format!("{appdir}/usr/lib/:"));
    std::env::set_var("PATH", format!("{appdir}/usr/bin/:{path}"));
    std::env::set_var("GTK_THEME", "Adwaita:dark");
    std::env::set_var("XDG_DATA_DIRS", format!("{appdir}/usr/share:/usr/share:"));
    let expected = format!("[unset|{path}|unset|unset|unset]");

    assert_eq!(
        kodare_lib::child_env::var_os("PATH").as_deref(),
        Some(OsStr::new(&path))
    );

    let out = proc::run(&Spec {
        program: OsStr::new("/bin/sh"),
        args: vec![OsStr::new("-c"), OsStr::new(SCRIPT)],
        cwd: Path::new("/"),
        env: vec![],
        env_remove: vec![],
        timeout: Duration::from_secs(10),
        max_stdout: 4096,
    })
    .unwrap();
    assert_eq!(String::from_utf8_lossy(&out.stdout), expected);

    // A terminal: a spec-set variable still wins (T-INV-02's PATH is built from the scrubbed one).
    let seen = Arc::new(Mutex::new(Vec::new()));
    let sink = {
        let seen = Arc::clone(&seen);
        move |e| {
            if let SessionEvent::Output(b) = e {
                seen.lock().unwrap().extend_from_slice(&b);
            }
        }
    };
    let session = Session::spawn(
        SpawnSpec {
            program: PathBuf::from("/bin/sh"),
            args: vec!["-c".into(), SCRIPT.into()],
            cwd: PathBuf::from("/"),
            env: vec![("GTK_THEME".into(), "Set".into())],
            env_remove: vec![],
            cols: 200,
            rows: 24,
        },
        sink,
    )
    .unwrap();
    let want = format!("[unset|{path}|Set|unset|unset]");
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let text = String::from_utf8_lossy(&seen.lock().unwrap()).into_owned();
        if text.contains(&want) {
            break;
        }
        assert!(Instant::now() < deadline, "terminal printed {text:?}");
        std::thread::sleep(Duration::from_millis(20));
    }
    drop(session);
}

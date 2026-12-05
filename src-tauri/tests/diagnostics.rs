//! The panic hook writes to the diagnostics log (REQ-DIAG-01, AC-M4-31). A file of its own: the hook is process-wide.

use std::sync::Arc;

use kodare_lib::diagnostics::{install_panic_hook, Log};

#[test]
fn a_panic_is_logged_once_without_secrets_or_home_paths() {
    let t = tempfile::tempdir().unwrap();
    let home = t.path().to_str().unwrap().to_owned();
    let log = Arc::new(Log::new(t.path().join("state/kodare"), Some(home.clone())));
    install_panic_hook(Some(log.clone()));
    // Put together at run time: the source holds no token shape (the export check, secret scanners).
    let canary = ["sk-", "ant-CANARY0123456789abcdef"].concat();
    let caught = std::thread::Builder::new()
        .name("worker".into())
        .spawn({
            let (home, canary) = (home.clone(), canary.clone());
            move || panic!("forced panic reading {home}/project/x.txt with {canary}")
        })
        .unwrap()
        .join();
    assert!(caught.is_err());
    let entries = log.tail(10);
    assert_eq!(entries.len(), 1, "{entries:?}");
    let e = &entries[0];
    // The file as the compiler names it: `tests\diagnostics.rs` on Windows.
    let file = std::path::Path::new("tests").join("diagnostics.rs");
    assert!(
        e.contains(&format!(" panic: thread 'worker' at {}:", file.display())),
        "{e}"
    );
    assert!(
        e.ends_with("forced panic reading ~/project/x.txt with [redacted]"),
        "{e}"
    );
    assert!(!e.contains(&canary) && !e.contains(&home));
}

#[test]
fn backend_warnings_are_rate_limited_per_hour() {
    // STAB-04: a repeating failure cannot fill the log; a new hour starts the count again.
    use kodare_lib::diagnostics::{warning_allowed, WARNINGS_PER_HOUR};
    let mut state = (0, 0);
    let hour = 1_800_000_000 / 3600 * 3600;
    for _ in 0..WARNINGS_PER_HOUR {
        assert!(warning_allowed(&mut state, hour + 5));
    }
    assert!(!warning_allowed(&mut state, hour + 3599));
    assert!(warning_allowed(&mut state, hour + 3600));
}

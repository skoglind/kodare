//! The panic hook writes to the diagnostics log. It is the whole process's: the other tests' panics come there too.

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
        .name("forced".into())
        .spawn({
            let (home, canary) = (home.clone(), canary.clone());
            move || panic!("forced panic reading {home}/project/x.txt with {canary}")
        })
        .unwrap()
        .join();
    assert!(caught.is_err());
    let mut entries = log.tail(100);
    entries.retain(|e| e.contains("thread 'forced'"));
    assert_eq!(entries.len(), 1, "{entries:?}");
    let e = &entries[0];
    assert!(
        e.ends_with("forced panic reading ~/project/x.txt with [redacted]"),
        "{e}"
    );
    assert!(!e.contains(&canary) && !e.contains(&home));
}

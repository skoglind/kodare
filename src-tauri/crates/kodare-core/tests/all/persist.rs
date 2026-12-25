use std::time::{Duration, SystemTime};

use kodare_core::persist::remove_stale_temps;

/// What a crash left between the write and the rename.
#[test]
fn stale_temporary_files_are_removed_and_nothing_else() {
    let tmp = tempfile::tempdir().unwrap();
    let hex = "0123456789abcdef0123456789abcdef";
    let old = SystemTime::now() - Duration::from_secs(48 * 3600);
    let make = |name: &str, old: Option<SystemTime>| {
        let path = tmp.path().join(name);
        let file = std::fs::File::create(&path).unwrap();
        old.iter().for_each(|t| file.set_modified(*t).unwrap());
        path
    };
    let stale = make(&format!(".app.json.tmp-{hex}"), Some(old));
    let kept = [
        make(&format!(".settings.json.tmp-{hex}"), None),
        make(".app.json.tmp-short", Some(old)),
        make("app.json", Some(old)),
    ];
    let day = Duration::from_secs(24 * 3600);
    assert_eq!(remove_stale_temps(tmp.path(), day), 1);
    assert!(!stale.exists() && kept.iter().all(|p| p.exists()));
}

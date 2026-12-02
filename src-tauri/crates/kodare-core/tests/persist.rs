#[test]
fn stale_temporary_files_are_removed_and_nothing_else() {
    // BL-12 (F-T-M1-01-07): what a crash left between the temp write and the rename.
    use std::time::{Duration, SystemTime};
    let t = tempfile::tempdir().unwrap();
    let hex = "0123456789abcdef0123456789abcdef";
    let old = t.path().join(format!(".app.json.tmp-{hex}"));
    let fresh = t.path().join(format!(".settings.json.tmp-{hex}"));
    let not_ours = t.path().join(".app.json.tmp-short");
    let real = t.path().join("app.json");
    for p in [&old, &fresh, &not_ours, &real] {
        std::fs::write(p, "x").unwrap();
    }
    let two_days = SystemTime::now() - Duration::from_secs(48 * 3600);
    for p in [&old, &not_ours, &real] {
        std::fs::File::options()
            .write(true)
            .open(p)
            .unwrap()
            .set_modified(two_days)
            .unwrap();
    }
    let removed =
        kodare_core::persist::remove_stale_temps(t.path(), Duration::from_secs(24 * 3600));
    assert_eq!(removed, 1);
    assert!(!old.exists());
    assert!(fresh.exists() && not_ours.exists() && real.exists());
    assert_eq!(
        kodare_core::persist::remove_stale_temps(&t.path().join("missing"), Duration::ZERO),
        0
    );
}

//! T-M1-01 — AC-M1-14 (atomic write), AC-M1-16 / REQ-PER-08 (corrupt or unreadable files are preserved,
//! defaults used, never silently overwritten), AC-M1-19 groundwork (user files are never renamed).

use kodare_core::platform::os::symlink;
use std::fs;
use std::path::Path;

use kodare_lib::persist::{
    atomic_write, atomic_write_private, load_app_state, load_user_json, read_json_file,
    save_versioned, save_versioned_private, Source, Versioned, MAX_JSON_BYTES,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, PartialEq, Serialize, Deserialize)]
struct Doc {
    version: u32,
    #[serde(default)]
    name: String,
}
impl Default for Doc {
    fn default() -> Self {
        Doc {
            version: 1,
            name: String::new(),
        }
    }
}
impl Versioned for Doc {
    const VERSION: u32 = 1;
    fn version(&self) -> u32 {
        self.version
    }
}

fn names(dir: &Path) -> Vec<String> {
    let mut v: Vec<_> = fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    v.sort();
    v
}

fn corrupt_files(dir: &Path) -> Vec<String> {
    names(dir)
        .into_iter()
        .filter(|n| n.starts_with("d.json.corrupt-"))
        .collect()
}

// ---- atomic_write (AC-M1-14) ----

#[test]
fn atomic_write_replaces_content_and_leaves_no_temp_files() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("state.json");
    atomic_write(&path, b"first").unwrap();
    atomic_write(&path, b"second").unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"second");
    assert_eq!(names(dir.path()), vec!["state.json"]);
}

#[test]
fn atomic_write_never_exposes_partial_content() {
    // Readers racing a writer must only ever observe a complete old or complete new file.
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("state.json");
    let a = vec![b'a'; 256 * 1024];
    let b = vec![b'b'; 256 * 1024];
    atomic_write(&path, &a).unwrap();
    let reader_path = path.clone();
    let (a2, b2) = (a.clone(), b.clone());
    let reader = std::thread::spawn(move || {
        for _ in 0..2000 {
            let got = fs::read(&reader_path).unwrap();
            assert!(
                got == a2 || got == b2,
                "observed partial file of {} bytes",
                got.len()
            );
        }
    });
    for i in 0..200 {
        atomic_write(&path, if i % 2 == 0 { &b } else { &a }).unwrap();
    }
    reader.join().unwrap();
}

#[test]
fn failed_write_leaves_target_and_directory_clean() {
    let dir = tempfile::tempdir().unwrap();
    // Rename onto a non-empty directory fails after the temp file was written.
    let target = dir.path().join("state.json");
    fs::create_dir(&target).unwrap();
    fs::write(target.join("keep"), "x").unwrap();
    let err = atomic_write(&target, b"new").unwrap_err();
    assert!(
        err.to_string().contains("state.json"),
        "error names the path: {err}"
    );
    assert_eq!(names(dir.path()), vec!["state.json"]);
    assert!(atomic_write(&dir.path().join("missing/state.json"), b"x").is_err());
}

#[test]
fn atomic_write_preserves_permission_bits() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("secret.json");
    fs::write(&path, "old").unwrap();
    kodare_core::platform::os::set_mode(&path, 0o600).unwrap();
    atomic_write(&path, b"new").unwrap();
    assert_eq!(
        kodare_core::platform::os::mode_of(&fs::metadata(&path).unwrap()) & 0o777,
        0o600
    );
}

#[test]
fn private_writes_create_0600_files_and_keep_an_existing_mode() {
    let dir = tempfile::tempdir().unwrap();
    let mode = |p: &Path| kodare_core::platform::os::mode_of(&fs::metadata(p).unwrap()) & 0o777;
    // SEC-09: a new state file in the config folder is the user's only, whatever the umask.
    let new = dir.path().join("app.json");
    save_versioned_private(&new, &Doc::default()).unwrap();
    assert_eq!(mode(&new), 0o600);
    let raw = dir.path().join("settings.json");
    atomic_write_private(&raw, b"{}").unwrap();
    assert_eq!(mode(&raw), 0o600);
    // An existing file keeps the mode its owner gave it (tightened once at start, not on every write; Unix modes).
    #[cfg(unix)]
    {
        kodare_core::platform::os::set_mode(&raw, 0o640).unwrap();
        atomic_write_private(&raw, b"{\"a\":1}").unwrap();
        assert_eq!(mode(&raw), 0o640);
    }
}

#[test]
fn atomic_write_replaces_a_symlink_instead_of_writing_through_it() {
    // Documented behaviour: writes never follow a symlink at the target path.
    let dir = tempfile::tempdir().unwrap();
    let outside = dir.path().join("outside.txt");
    fs::write(&outside, "untouched").unwrap();
    let link = dir.path().join("state.json");
    symlink(&outside, &link).unwrap();
    atomic_write(&link, b"new").unwrap();
    assert_eq!(fs::read_to_string(&outside).unwrap(), "untouched");
    assert!(!fs::symlink_metadata(&link)
        .unwrap()
        .file_type()
        .is_symlink());
}

// ---- app state: load_app_state / save_versioned (AC-M1-16, REQ-PER-08) ----

#[test]
fn missing_file_gives_defaults_without_notice() {
    let dir = tempfile::tempdir().unwrap();
    let loaded = load_app_state::<Doc>(&dir.path().join("none.json"), Source::Config);
    assert_eq!(loaded.value, Doc::default());
    assert!(loaded.notice.is_none());
    assert!(loaded.writable);
}

#[test]
fn defaults_saved_then_loaded_round_trip() {
    // A missing file → defaults → save → load must not be reported as unsupported.
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("d.json");
    save_versioned(&path, &load_app_state::<Doc>(&path, Source::Config).value).unwrap();
    let again = load_app_state::<Doc>(&path, Source::Config);
    assert!(again.notice.is_none(), "{:?}", again.notice);
}

#[test]
fn saving_a_wrong_version_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("d.json");
    assert!(save_versioned(
        &path,
        &Doc {
            version: 0,
            name: "x".into()
        }
    )
    .is_err());
    assert!(!path.exists());
}

#[test]
fn valid_file_round_trips_and_ignores_unknown_fields() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("d.json");
    fs::write(&path, r#"{"version":1,"name":"x","future":true}"#).unwrap();
    let loaded = load_app_state::<Doc>(&path, Source::Config);
    assert_eq!(
        loaded.value,
        Doc {
            version: 1,
            name: "x".into()
        }
    );
    assert!(loaded.notice.is_none());
    save_versioned(&path, &loaded.value).unwrap();
    assert_eq!(
        load_app_state::<Doc>(&path, Source::Config).value,
        loaded.value
    );
}

#[test]
fn unusable_files_are_preserved_and_defaults_used_with_notice() {
    let cases: &[(&str, &str)] = &[
        ("{ not json", "not valid JSON"),
        (r#"{"name":"x"}"#, "no version"),
        // An older version without a migration (T-INV-21); a newer one is kept in place (below).
        (r#"{"version":0,"name":"x"}"#, "unsupported version 0"),
        (r#"{"version":1,"name":42}"#, "does not match"),
    ];
    for (content, expected) in cases {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("d.json");
        fs::write(&path, content).unwrap();
        let loaded = load_app_state::<Doc>(&path, Source::Config);
        assert_eq!(loaded.value, Doc::default());
        assert!(loaded.writable);
        let notice = loaded.notice.unwrap();
        assert!(notice.contains(expected), "{content}: {notice}");
        assert!(!path.exists());
        let kept = corrupt_files(dir.path());
        assert_eq!(kept.len(), 1);
        // Name format: d.json.corrupt-<unix-ms>-<8 hex>
        let suffix = kept[0].trim_start_matches("d.json.corrupt-");
        let (ms, rand) = suffix.split_once('-').unwrap();
        assert!(
            ms.chars().all(|c| c.is_ascii_digit()) && rand.len() == 8,
            "{}",
            kept[0]
        );
        assert_eq!(
            fs::read_to_string(dir.path().join(&kept[0])).unwrap(),
            *content
        );
    }
}

// ---- versions: migration forward, a newer file kept (T-INV-21, STAB-06, D-199) ----

/// Version 2 of [`Doc`]: `name` became `title`; version 1 is migrated, version 0 is not.
#[derive(Debug, PartialEq, Serialize, Deserialize)]
struct Doc2 {
    version: u32,
    #[serde(default)]
    title: String,
}
impl Default for Doc2 {
    fn default() -> Self {
        Doc2 {
            version: 2,
            title: String::new(),
        }
    }
}
impl Versioned for Doc2 {
    const VERSION: u32 = 2;
    fn version(&self) -> u32 {
        self.version
    }
    fn migrate(from: u32, mut value: serde_json::Value) -> Option<serde_json::Value> {
        (from == 1).then(|| {
            let name = value["name"].take();
            serde_json::json!({ "version": 1, "title": name })
        })
    }
}

/// [`Doc`] that reads a newer file as far as it goes.
#[derive(Debug, Default, PartialEq, Serialize, Deserialize)]
struct Lenient(Doc);
impl Versioned for Lenient {
    const VERSION: u32 = 1;
    const READ_NEWER: bool = true;
    fn version(&self) -> u32 {
        self.0.version
    }
}

#[test]
fn an_older_version_is_migrated_forward_and_saved_as_the_current_one() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("d.json");
    fs::write(&path, r#"{"version":1,"name":"kept"}"#).unwrap();
    let loaded = load_app_state::<Doc2>(&path, Source::Config);
    assert_eq!(loaded.notice, None);
    assert!(loaded.writable);
    assert_eq!(
        loaded.value,
        Doc2 {
            version: 2,
            title: "kept".into()
        }
    );
    // Nothing moved; the next save writes the current version.
    assert_eq!(names(dir.path()), vec!["d.json"]);
    save_versioned(&path, &loaded.value).unwrap();
    let saved: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(saved, serde_json::json!({"version": 2, "title": "kept"}));
}

#[test]
fn a_newer_file_is_kept_in_place_and_never_overwritten() {
    for content in [
        r#"{"version":2,"name":"x"}"#,
        r#"{"version":2,"name":{"changed":"schema"}}"#,
        r#"{"version":99}"#,
    ] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("d.json");
        fs::write(&path, content).unwrap();
        let loaded = load_app_state::<Doc>(&path, Source::Config);
        // Not READ_NEWER: the defaults.
        assert_eq!(loaded.value, Doc::default());
        assert!(!loaded.writable, "{content}");
        let notice = loaded.notice.unwrap();
        assert!(notice.contains("newer Kodare"), "{content}: {notice}");
        assert!(notice.contains("kept"), "{content}: {notice}");
        assert!(loaded.salvage.is_some());
        // A save — even of a current value, by a caller that did not look — leaves it as it is.
        for save in [save_versioned::<Doc>, save_versioned_private::<Doc>] {
            let err = save(&path, &Doc::default()).unwrap_err();
            assert!(err.to_string().contains("newer Kodare"), "{err}");
        }
        assert_eq!(fs::read_to_string(&path).unwrap(), content);
        assert_eq!(names(dir.path()), vec!["d.json"], "nothing moved aside");
    }
}

#[test]
fn a_newer_file_is_read_as_far_as_it_goes_when_the_type_allows() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("d.json");
    fs::write(&path, r#"{"version":2,"name":"x","added":[1]}"#).unwrap();
    let loaded = load_app_state::<Lenient>(&path, Source::Config);
    assert_eq!(loaded.value.0.name, "x");
    assert!(!loaded.writable);
    assert!(loaded
        .notice
        .unwrap()
        .contains("what this Kodare understands of it is used"));
    // Its value carries the newer version: a save of it is refused as well.
    assert!(save_versioned(&path, &loaded.value).is_err());
    // A newer file that does not deserialize: the defaults.
    fs::write(&path, r#"{"version":2,"name":{"changed":"schema"}}"#).unwrap();
    let loaded = load_app_state::<Lenient>(&path, Source::Config);
    assert_eq!(loaded.value, Lenient::default());
    assert!(loaded.notice.unwrap().contains("defaults are used"));
}

#[test]
#[cfg(unix)] // unreadable by its mode
fn unreadable_file_is_preserved_not_overwritten() {
    // F-T-M1-01-01: a file that cannot be read must never be replaced by defaults on the next save.
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("d.json");
    fs::write(&path, r#"{"version":1,"name":"precious"}"#).unwrap();
    kodare_core::platform::os::set_mode(&path, 0o000).unwrap();
    let loaded = load_app_state::<Doc>(&path, Source::Config);
    assert!(loaded
        .notice
        .as_deref()
        .unwrap()
        .contains("could not be read"));
    assert!(loaded.writable, "moved aside, so saving is safe");
    let kept = corrupt_files(dir.path());
    assert_eq!(kept.len(), 1);
    kodare_core::platform::os::set_mode(dir.path().join(&kept[0]), 0o600).unwrap();
    assert!(fs::read_to_string(dir.path().join(&kept[0]))
        .unwrap()
        .contains("precious"));
}

#[test]
#[cfg(unix)] // a read-only folder by its mode
fn file_that_cannot_be_moved_aside_is_marked_not_writable() {
    // F-T-M1-01-02: corrupt file in a read-only directory stays where it is, and callers are told not to write.
    let dir = tempfile::tempdir().unwrap();
    let sub = dir.path().join("ro");
    fs::create_dir(&sub).unwrap();
    let path = sub.join("d.json");
    fs::write(&path, "{ corrupt").unwrap();
    kodare_core::platform::os::set_mode(&sub, 0o555).unwrap();
    let loaded = load_app_state::<Doc>(&path, Source::Config);
    kodare_core::platform::os::set_mode(&sub, 0o755).unwrap();
    assert!(!loaded.writable);
    assert!(loaded
        .notice
        .as_deref()
        .unwrap()
        .contains("will not be overwritten"));
    assert_eq!(fs::read_to_string(&path).unwrap(), "{ corrupt");
}

// ---- user files: load_user_json (never renamed) ----

#[test]
fn invalid_user_file_is_left_in_place_with_a_notice() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("settings.json");
    fs::write(&path, "{ my half-edited settings").unwrap();
    let loaded = load_user_json::<serde_json::Value>(&path, Source::Config);
    assert_eq!(loaded.value, serde_json::Value::Null);
    let notice = loaded.notice.unwrap();
    assert!(
        notice.contains("settings.json") && notice.contains("is invalid"),
        "{notice}"
    );
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        "{ my half-edited settings"
    );
    assert_eq!(names(dir.path()), vec!["settings.json"]);
}

#[test]
fn missing_user_file_gives_defaults_without_notice() {
    let dir = tempfile::tempdir().unwrap();
    let loaded =
        load_user_json::<serde_json::Value>(&dir.path().join("settings.json"), Source::Config);
    assert!(loaded.notice.is_none());
}

// ---- bounded, type-checked reads (untrusted project files; review F-T-M1-02-01) ----

#[cfg(unix)] // a FIFO (Windows has none in its file system)
#[test]
fn reads_refuse_fifos_without_blocking() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("project.json");
    let status = std::process::Command::new("mkfifo")
        .arg(&path)
        .status()
        .unwrap();
    assert!(status.success());
    // Would block forever if opened for reading without O_NONBLOCK.
    let err = read_json_file(&path, Source::Project).unwrap_err();
    assert!(err.to_string().contains("not a regular file"), "{err}");
    let loaded = load_user_json::<serde_json::Value>(&path, Source::Config);
    assert!(loaded.notice.unwrap().contains("not a regular file"));
}

#[cfg(unix)] // a link to `/dev/zero` (no device files on Windows)
#[test]
fn reads_refuse_devices_even_when_symlinks_are_followed() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("settings.json");
    symlink("/dev/zero", &path).unwrap();
    let err = read_json_file(&path, Source::Config).unwrap_err();
    assert!(err.to_string().contains("not a regular file"), "{err}");
}

#[test]
fn project_reads_do_not_follow_symlinks_but_config_reads_do() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("real.json");
    fs::write(&target, r#"{"version":1,"name":"x"}"#).unwrap();
    let link = dir.path().join("link.json");
    symlink(&target, &link).unwrap();
    assert!(read_json_file(&link, Source::Config).is_ok());
    let err = read_json_file(&link, Source::Project).unwrap_err();
    assert!(err.to_string().contains("symbolic link"), "{err}");

    // App state behind a symlink in a project: the link (not its target) is moved aside, defaults are used.
    let loaded = load_app_state::<Doc>(&link, Source::Project);
    assert_eq!(loaded.value, Doc::default());
    assert!(loaded.writable);
    assert!(!link.exists() && fs::symlink_metadata(&link).is_err());
    assert_eq!(
        fs::read_to_string(&target).unwrap(),
        r#"{"version":1,"name":"x"}"#
    );
}

#[test]
fn reads_refuse_files_over_the_size_limit() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("big.json");
    let f = fs::File::create(&path).unwrap();
    f.set_len(MAX_JSON_BYTES + 1).unwrap();
    let err = read_json_file(&path, Source::Config).unwrap_err();
    assert!(err.to_string().contains("larger than"), "{err}");
    fs::File::create(&path)
        .unwrap()
        .set_len(MAX_JSON_BYTES)
        .unwrap();
    assert_eq!(
        read_json_file(&path, Source::Config).unwrap().len() as u64,
        MAX_JSON_BYTES
    );
}

#[test]
fn rejected_but_parseable_app_state_is_offered_for_salvage() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("s.json");
    fs::write(&path, r#"{"version":2,"keep":"me"}"#).unwrap();
    let loaded = load_app_state::<Doc>(&path, Source::Config);
    assert_eq!(loaded.salvage.unwrap()["keep"], "me");
    fs::write(&path, "{ broken").unwrap();
    assert!(load_app_state::<Doc>(&path, Source::Config)
        .salvage
        .is_none());
}

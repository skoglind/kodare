//! Claude Code's theme follows Kodare's (T-THEME-d, TH-04, DEC-000017 `claude_theme`): only plain dark/light values
//! change, every other byte of the user's settings is kept, a backup comes first, the global config is never written.
//! Every test works in a temporary HOME.

use std::fs;
use std::path::{Path, PathBuf};

use kodare_lib::appearance::Theme;
use kodare_lib::claude_theme::{backup_dir, follow, locations_from, Locations, Outcome};

mod support;
use support::abs;

struct Home {
    _dir: tempfile::TempDir,
    home: PathBuf,
    config: PathBuf,
}

impl Home {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let config = dir.path().join("kodare-config");
        fs::create_dir_all(home.join(".claude")).unwrap();
        Self {
            _dir: dir,
            home,
            config,
        }
    }

    fn at(&self) -> Locations {
        locations_from(None, Some(self.home.clone().into()))
    }

    fn settings(&self) -> PathBuf {
        self.at().settings.unwrap()
    }

    fn legacy(&self) -> PathBuf {
        self.at().legacy.unwrap()
    }

    fn follow(&self, theme: Theme) -> Outcome {
        follow(
            theme,
            &self.settings(),
            Some(&self.legacy()),
            &backup_dir(&self.config),
        )
        .unwrap()
    }

    fn backups(&self) -> usize {
        fs::read_dir(backup_dir(&self.config)).map_or(0, |d| d.count())
    }
}

fn read(p: &Path) -> String {
    fs::read_to_string(p).unwrap()
}

#[test]
fn claude_codes_files_are_found_in_home_or_an_absolute_claude_config_dir() {
    let home = || -> Option<std::ffi::OsString> { Some(abs("/home/u").into()) };
    let at = locations_from(None, home());
    assert_eq!(at.settings, Some(abs("/home/u/.claude/settings.json")));
    assert_eq!(at.legacy, Some(abs("/home/u/.claude.json")));
    let at = locations_from(Some(abs("/x/cc").into()), home());
    assert_eq!(at.settings, Some(abs("/x/cc/settings.json")));
    assert_eq!(at.legacy, Some(abs("/x/cc/.claude.json")));
    // A relative CLAUDE_CONFIG_DIR is ignored, as for the statusline; no HOME, nothing.
    let at = locations_from(Some("rel".into()), home());
    assert_eq!(at.legacy, Some(abs("/home/u/.claude.json")));
    assert_eq!(
        locations_from(None, None),
        Locations {
            settings: None,
            legacy: None
        }
    );
}

#[test]
fn a_plain_theme_changes_in_place_and_every_other_byte_stays() {
    let h = Home::new();
    let text = "{\n    \"model\": \"opus\",\n    \"theme\": \"dark\",\n    \"statusLine\": {\"type\": \"command\"}\n}\n";
    fs::write(h.settings(), text).unwrap();
    kodare_core::platform::os::set_mode(h.settings(), 0o640).unwrap();
    assert_eq!(
        h.follow(Theme::Light),
        Outcome::Changed {
            from: Some("dark".into()),
            to: Theme::Light
        }
    );
    assert_eq!(read(&h.settings()), text.replace("\"dark\"", "\"light\""));
    // The file keeps its mode (Unix); the whole old file is in the backup.
    #[cfg(unix)]
    assert_eq!(
        kodare_core::platform::os::mode_of(&fs::metadata(h.settings()).unwrap()) & 0o777,
        0o640
    );
    assert_eq!(h.backups(), 1);
    let backup = fs::read_dir(backup_dir(&h.config))
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    assert_eq!(read(&backup), text);
    // Already light: nothing written, no new backup.
    assert_eq!(h.follow(Theme::Light), Outcome::Unchanged);
    assert_eq!(h.backups(), 1);
    // And back.
    assert!(matches!(h.follow(Theme::Dark), Outcome::Changed { .. }));
    assert_eq!(read(&h.settings()), text);
}

#[test]
fn a_users_own_choice_is_never_overwritten() {
    let h = Home::new();
    for own in [
        "\"auto\"",
        "\"dark-daltonized\"",
        "\"light-daltonized\"",
        "\"dark-ansi\"",
        "\"light-ansi\"",
        "\"my-custom-theme\"",
        "{\"custom\": 1}",
        "null",
    ] {
        let text = format!("{{\"theme\": {own}, \"a\": 1}}");
        fs::write(h.settings(), &text).unwrap();
        for theme in [Theme::Light, Theme::Dark] {
            assert!(
                matches!(h.follow(theme), Outcome::Kept(_)),
                "{own} was not kept"
            );
            assert_eq!(read(&h.settings()), text);
        }
    }
    assert_eq!(h.backups(), 0);
}

#[test]
fn unset_is_claude_codes_default_dark_and_the_key_is_added() {
    let h = Home::new();
    // No settings file at all: dark already; light creates the file with just the theme (0600).
    assert_eq!(h.follow(Theme::Dark), Outcome::Unchanged);
    assert!(!h.settings().exists());
    assert_eq!(
        h.follow(Theme::Light),
        Outcome::Changed {
            from: None,
            to: Theme::Light
        }
    );
    let v: serde_json::Value = serde_json::from_str(&read(&h.settings())).unwrap();
    assert_eq!(v, serde_json::json!({ "theme": "light" }));
    let mode = kodare_core::platform::os::mode_of(&fs::metadata(h.settings()).unwrap()) & 0o777;
    assert_eq!(mode, 0o600);
    // A file without the key gets it after its last member.
    fs::write(h.settings(), "{\n  \"model\": \"opus\"\n}\n").unwrap();
    assert!(matches!(h.follow(Theme::Light), Outcome::Changed { .. }));
    assert_eq!(
        read(&h.settings()),
        "{\n  \"model\": \"opus\",\n  \"theme\": \"light\"\n}\n"
    );
}

#[test]
fn the_global_config_is_read_for_older_versions_but_never_written() {
    let h = Home::new();
    let legacy = "{\"numStartups\": 3, \"theme\": \"light-daltonized\"}";
    fs::write(h.legacy(), legacy).unwrap();
    // The user's own theme in the global config, nothing in the settings: kept.
    assert!(matches!(h.follow(Theme::Dark), Outcome::Kept(_)));
    assert!(!h.settings().exists());
    // A plain value there: the settings get the theme (they win over the global config), the global config stays.
    let legacy = "{\"numStartups\": 3, \"theme\": \"dark\"}";
    fs::write(h.legacy(), legacy).unwrap();
    assert_eq!(h.follow(Theme::Dark), Outcome::Unchanged);
    assert!(matches!(h.follow(Theme::Light), Outcome::Changed { .. }));
    assert_eq!(read(&h.legacy()), legacy);
    // The settings' own value comes first.
    fs::write(h.settings(), "{\"theme\": \"auto\"}").unwrap();
    assert!(matches!(h.follow(Theme::Dark), Outcome::Kept(_)));
}

#[test]
fn a_file_that_is_not_a_json_object_is_left_alone() {
    let h = Home::new();
    for text in ["[1]", "{\"theme\": \"dark\",", "not json"] {
        fs::write(h.settings(), text).unwrap();
        assert!(follow(
            Theme::Light,
            &h.settings(),
            Some(&h.legacy()),
            &backup_dir(&h.config)
        )
        .is_err());
        assert_eq!(read(&h.settings()), text);
    }
    assert_eq!(h.backups(), 0);
}

#[test]
fn a_file_edited_by_claude_code_meanwhile_is_read_again() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    let h = Home::new();
    fs::write(h.settings(), "{\"theme\": \"dark\", \"n\": 0}").unwrap();
    // Claude Code writes the file between Kodare's write and its rename, once.
    let calls = Arc::new(AtomicUsize::new(0));
    let seen = Arc::clone(&calls);
    kodare_lib::statusline_install::set_before_recheck(Some(Box::new(move |p: &Path| {
        if seen.fetch_add(1, Ordering::SeqCst) == 0 {
            fs::write(p, "{\"theme\": \"dark\", \"n\": 1}").unwrap();
        }
    })));
    let out = h.follow(Theme::Light);
    kodare_lib::statusline_install::set_before_recheck(None);
    assert!(matches!(out, Outcome::Changed { .. }));
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    // Claude Code's change is kept.
    assert_eq!(read(&h.settings()), "{\"theme\": \"light\", \"n\": 1}");
}

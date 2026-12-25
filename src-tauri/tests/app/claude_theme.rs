//! Claude Code's theme follows Kodare's: only plain dark/light values change, every other value of
//! the user's settings is kept, a backup comes first, the global config is never written. Every
//! test works in a temporary HOME.

use std::fs;
use std::path::{Path, PathBuf};

use kodare_core::platform::os::Canonical;
use kodare_lib::appearance::Theme;
use kodare_lib::claude_theme::{follow, Outcome};
use kodare_lib::fs::backup::Store;
use kodare_lib::statusline_install::{settings_location_from, SettingsLocation};

struct Home {
    _dir: tempfile::TempDir,
    home: PathBuf,
    config: PathBuf,
}

impl Home {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().canonical().unwrap();
        let home = base.join("home");
        let config = base.join("kodare-config");
        fs::create_dir_all(home.join(".claude")).unwrap();
        Self {
            _dir: dir,
            home,
            config,
        }
    }

    fn at(&self) -> SettingsLocation {
        settings_location_from(None, Some(self.home.clone()))
    }

    fn settings(&self) -> PathBuf {
        self.at().path.unwrap()
    }

    fn legacy(&self) -> PathBuf {
        self.at().global.unwrap()
    }

    fn follow(&self, theme: Theme) -> Outcome {
        follow(theme, &self.settings(), Some(&self.legacy()), &self.config).unwrap()
    }

    fn backups(&self) -> usize {
        Store::at(self.config.join("backups"))
            .list("claude-theme", &self.settings())
            .unwrap()
            .len()
    }
}

fn read(p: &Path) -> String {
    fs::read_to_string(p).unwrap()
}

#[test]
fn a_plain_theme_changes_and_every_other_key_stays_in_order() {
    let h = Home::new();
    let text = "{\n    \"model\": \"opus\",\n    \"theme\": \"dark\",\n    \"statusLine\": {\"type\": \"command\"}\n}\n";
    fs::write(h.settings(), text).unwrap();
    assert_eq!(
        h.follow(Theme::Light),
        Outcome::Changed {
            from: Some("dark".into()),
            to: Theme::Light
        }
    );
    let light = "{\n  \"model\": \"opus\",\n  \"theme\": \"light\",\n  \"statusLine\": {\n    \"type\": \"command\"\n  }\n}\n";
    assert_eq!(read(&h.settings()), light);
    // The whole old file is in the backup.
    let store = Store::at(h.config.join("backups"));
    let kept = store.list("claude-theme", &h.settings()).unwrap();
    let backup = store.read("claude-theme", &h.settings(), &kept[0].name);
    assert_eq!(backup.unwrap(), text.as_bytes());
    // Already light: nothing written, no new backup.
    assert_eq!(h.follow(Theme::Light), Outcome::Unchanged);
    assert_eq!(h.backups(), 1);
    assert!(matches!(h.follow(Theme::Dark), Outcome::Changed { .. }));
    assert_eq!(read(&h.settings()), light.replace("\"light\"", "\"dark\""));
}

#[test]
fn a_users_own_choice_is_never_overwritten() {
    let h = Home::new();
    for own in [
        "\"auto\"",
        "\"dark-daltonized\"",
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
fn a_file_that_is_not_a_json_object_is_left_alone() {
    let h = Home::new();
    for text in ["[1]", "{\"theme\": \"dark\",", "not json"] {
        fs::write(h.settings(), text).unwrap();
        assert!(follow(Theme::Light, &h.settings(), Some(&h.legacy()), &h.config).is_err());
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
    kodare_core::persist::set_before_recheck(Some(Box::new(move |p: &Path| {
        if seen.fetch_add(1, Ordering::SeqCst) == 0 {
            fs::write(p, "{\"theme\": \"dark\", \"n\": 1}").unwrap();
        }
    })));
    let out = h.follow(Theme::Light);
    kodare_core::persist::set_before_recheck(None);
    assert!(matches!(out, Outcome::Changed { .. }));
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    assert_eq!(
        read(&h.settings()),
        "{\n  \"theme\": \"light\",\n  \"n\": 1\n}\n"
    );
}

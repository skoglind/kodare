//! Claude Code's settings handled as carefully as Kodare's own files.

use std::fs;
use std::path::{Path, PathBuf};

use kodare_core::persist::set_before_recheck;
use kodare_core::platform::os::{mode_of, set_mode, symlink, Canonical};
use kodare_lib::error::AppResult;
use kodare_lib::fs::backup::Store;
use kodare_lib::statusline_install::{backup_dir, status, uninstall};

const EXE: &str = "/home/u/.local/opt/kodare/kodare";

struct Setup {
    _t: tempfile::TempDir,
    file: PathBuf,
    config: PathBuf,
}

fn setup(settings: Option<&str>) -> Setup {
    let t = tempfile::tempdir().unwrap();
    let base = t.path().canonical().unwrap();
    let (claude, config) = (base.join("claude-config"), base.join("config"));
    fs::create_dir(&claude).unwrap();
    fs::create_dir(&config).unwrap();
    set_mode(&config, 0o700).unwrap();
    let file = claude.join("settings.json");
    if let Some(s) = settings {
        fs::write(&file, s).unwrap();
    }
    Setup {
        _t: t,
        file,
        config,
    }
}

impl Setup {
    fn version(&self) -> Option<String> {
        status(&self.file, Some(&self.config), Path::new(EXE)).version
    }

    fn install(&self) -> AppResult<()> {
        let version = self.version();
        kodare_lib::statusline_install::install(
            &self.file,
            &self.config,
            Path::new(EXE),
            version.as_deref(),
        )
        .map(drop)
    }

    fn text(&self) -> String {
        fs::read_to_string(&self.file).unwrap()
    }

    /// The copies kept of it, newest first.
    fn copies(&self) -> Vec<String> {
        let store = Store::at(self.config.join("backups"));
        let list = store.list("claude-settings", &self.file).unwrap();
        list.iter()
            .map(|b| store.read("claude-settings", &self.file, &b.name))
            .map(|bytes| String::from_utf8(bytes.unwrap()).unwrap())
            .collect()
    }
}

fn mode(p: &Path) -> u32 {
    mode_of(&fs::metadata(p).unwrap()) & 0o777
}

#[test]
fn install_and_remove_keep_every_key_and_a_private_copy_of_each_file_before_it() {
    let before = "{\n\t\"model\":   \"opus\",\n\t\"statusLine\": {\"type\": \"command\", \"command\": \"mine\"},\n\t\"z\": [1,2]\n}\n";
    let s = setup(Some(before));
    set_mode(&s.file, 0o600).unwrap();
    s.install().unwrap();
    let installed = s.text();
    uninstall(&s.file, &s.config, s.version().as_deref()).unwrap();
    assert_eq!(
        s.text(),
        "{\n  \"model\": \"opus\",\n  \"statusLine\": {\n    \"type\": \"command\",\n    \"command\": \"mine\"\n  },\n  \"z\": [\n    1,\n    2\n  ]\n}\n"
    );
    assert_eq!(s.copies(), [installed.as_str(), before]);
    assert_eq!(mode(&s.file), 0o600);
    assert_eq!(mode(&backup_dir(&s.config)), 0o700);
}

#[test]
fn a_file_that_does_not_parse_or_cannot_be_copied_first_is_left_untouched() {
    let comment = "{\"a\": 1, // a comment\n}";
    let s = setup(Some(comment));
    assert!(s.install().is_err());
    assert_eq!(s.text(), comment);

    let s = setup(Some("{\"a\": 1}"));
    // A file is in the backup folder's place.
    fs::create_dir_all(s.config.join("backups")).unwrap();
    fs::write(backup_dir(&s.config), "x").unwrap();
    assert!(s.install().is_err());
    assert_eq!(s.text(), "{\"a\": 1}");
}

#[test]
fn a_change_by_claude_while_kodare_writes_is_not_overwritten() {
    let s = setup(Some("{\"a\": 1}"));
    let theirs = "{\"a\": 1, \"claude\": true}";
    set_before_recheck(Some(Box::new(move |p: &Path| {
        fs::write(p, theirs).unwrap()
    })));
    let r = s.install();
    set_before_recheck(None);
    let e = r.unwrap_err();
    assert!(e.to_string().contains("changed by another program"), "{e}");
    assert_eq!(s.text(), theirs);
}

/// As in a dotfiles checkout, which may not be there yet.
#[test]
fn a_link_stays_a_link() {
    let s = setup(None);
    let target = s.file.with_file_name("dotfiles-settings.json");
    symlink(&target, &s.file).unwrap();
    assert!(s.install().is_err());
    assert!(!target.exists());
    fs::write(&target, "{}\n").unwrap();
    s.install().unwrap();
    assert!(s.file.is_symlink());
    assert!(fs::read_to_string(&target).unwrap().contains("statusLine"));
}

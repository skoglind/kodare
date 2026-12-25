//! `kodare statusline`: its snapshot, the user's own command behind it, and its place in Claude Code's settings.

use std::fs;
use std::io::{Cursor, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use kodare_core::platform::os::{mode_of, set_mode, symlink};
use kodare_lib::statusline::{chain_within, previous_command, read_snapshot, run, snapshot_path};
use kodare_lib::statusline_install::{install, status, uninstall};
use serde_json::{json, Value};

const WITH_LIMITS: &str = r#"{
  "session_id": "abc-123",
  "rate_limits": {
    "five_hour": {"used_percentage": 23.5, "resets_at": 1795740000},
    "seven_day": {"used_percentage": 41, "resets_at": 1796100000}
  }
}"#;
const EXE: &str = "/home/u/.local/opt/kodare/kodare";

/// The runtime and the config folder of a user.
fn dirs() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let t = tempfile::tempdir().unwrap();
    let [runtime, config] = ["run", "config"].map(|name| t.path().join(name));
    for dir in [&runtime, &config] {
        fs::create_dir(dir).unwrap();
        set_mode(dir, 0o700).unwrap();
    }
    (t, runtime, config)
}

fn go(input: &str, runtime: &Path, config: &Path) -> (i32, String) {
    let mut out = Vec::new();
    let input = Cursor::new(input.as_bytes().to_vec());
    let code = run(input, Some(runtime), Some(config), 42, &mut out);
    (code, String::from_utf8(out).unwrap())
}

fn used(runtime: &Path) -> Option<f64> {
    let snapshot = read_snapshot(&snapshot_path(Some(runtime)).unwrap())?;
    snapshot.five_hour?.used_percentage
}

fn mode(path: &Path) -> u32 {
    mode_of(&fs::metadata(path).unwrap()) & 0o777
}

#[test]
fn the_snapshot_is_private_and_stays_when_the_limits_are_missing() {
    let (_t, runtime, config) = dirs();
    for input in [WITH_LIMITS, r#"{"session_id": "abc-123"}"#, "{not json"] {
        assert_eq!(go(input, &runtime, &config), (0, String::new()));
        assert_eq!(used(&runtime), Some(23.5), "{input}");
    }
    let path = snapshot_path(Some(&runtime)).unwrap();
    assert_eq!((mode(&path), mode(path.parent().unwrap())), (0o600, 0o700));
}

#[test]
fn a_folder_that_is_a_link_or_open_to_others_is_not_written_to() {
    let (_t, runtime, config) = dirs();
    let ours = runtime.join("kodare");
    let elsewhere = tempfile::tempdir().unwrap();
    symlink(elsewhere.path(), &ours).unwrap();
    go(WITH_LIMITS, &runtime, &config);
    assert_eq!(fs::read_dir(elsewhere.path()).unwrap().count(), 0);
    #[cfg(unix)]
    {
        fs::remove_file(&ours).unwrap();
        fs::create_dir(&ours).unwrap();
        set_mode(&ours, 0o777).unwrap();
        go(WITH_LIMITS, &runtime, &config);
        assert_eq!(fs::read_dir(&ours).unwrap().count(), 0);
    }
}

fn previous(config: &Path, command: &str) {
    let record = json!({"previous": {"type": "command", "command": command}});
    fs::write(config.join("statusline.json"), record.to_string()).unwrap();
}

#[test]
fn the_users_own_command_gets_the_same_input_and_its_output_and_code_pass_through() {
    let (_t, runtime, config) = dirs();
    let command = r#"printf 'prev:'; grep -o '"session_id": "[^"]*"' ; exit 3"#;
    previous(&config, command);
    let (code, out) = go(WITH_LIMITS, &runtime, &config);
    assert_eq!((code, &*out), (3, "prev:\"session_id\": \"abc-123\"\n"));
}

#[test]
#[cfg(unix)] // a file others can write by its mode
fn a_command_that_others_can_write_or_behind_a_link_is_not_run() {
    let (t, runtime, config) = dirs();
    let record = config.join("statusline.json");
    let ran = || go(WITH_LIMITS, &runtime, &config).1;
    previous(&config, "echo ran");
    set_mode(&record, 0o666).unwrap();
    assert_eq!(ran(), "");
    set_mode(&record, 0o600).unwrap();
    assert_eq!(ran(), "ran\n");
    let elsewhere = t.path().join("other.json");
    fs::rename(&record, &elsewhere).unwrap();
    symlink(&elsewhere, &record).unwrap();
    assert_eq!(ran(), "");
}

#[test]
fn a_command_that_hangs_is_killed_with_its_children() {
    let start = Instant::now();
    let (none, mut out) = (std::io::empty(), Vec::new());
    let command = "echo partial; sleep 30 & sleep 30";
    let code = chain_within(command, b"{}", none, &mut out, Duration::from_millis(300));
    assert!(start.elapsed().as_secs() < 5, "took {:?}", start.elapsed());
    assert_eq!((code, &*out), (1, &b"partial\n"[..]));
}

/// The user's own command may start Kodare's again.
#[test]
fn a_chain_that_leads_back_to_the_program_stops_there() {
    let (_t, runtime, config) = dirs();
    fs::create_dir(config.join("kodare")).unwrap();
    previous(&config.join("kodare"), "echo chained");
    let ran = |inside: bool| {
        let mut command = Command::new(env!("CARGO_BIN_EXE_kodare-statusline"));
        command
            .env("XDG_RUNTIME_DIR", &runtime)
            .env("XDG_CONFIG_HOME", &config)
            .env_remove("KODARE_STATUSLINE")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped());
        if inside {
            command.env("KODARE_STATUSLINE", "1");
        }
        let mut child = command.spawn().unwrap();
        let mut input = child.stdin.take().unwrap();
        input.write_all(WITH_LIMITS.as_bytes()).unwrap();
        drop(input);
        String::from_utf8(child.wait_with_output().unwrap().stdout).unwrap()
    };
    assert_eq!(ran(false), "chained\n");
    assert_eq!(ran(true), "");
}

/// Claude Code's settings with `text`, and Kodare's config folder.
struct Settings {
    _t: tempfile::TempDir,
    file: PathBuf,
    config: PathBuf,
}

impl Settings {
    fn new(text: &str) -> Self {
        let (t, _, config) = dirs();
        let file = t.path().join("settings.json");
        fs::write(&file, text).unwrap();
        Self {
            _t: t,
            file,
            config,
        }
    }

    fn status(&self, exe: &str) -> kodare_lib::statusline_install::InstallStatus {
        status(&self.file, Some(&self.config), Path::new(exe))
    }

    fn install(&self, exe: &str) {
        let version = self.status(exe).version;
        let exe = Path::new(exe);
        install(&self.file, &self.config, exe, version.as_deref()).unwrap();
    }

    fn uninstall(&self) {
        let version = self.status(EXE).version;
        uninstall(&self.file, &self.config, version.as_deref()).unwrap();
    }

    fn json(&self) -> Value {
        serde_json::from_slice(&fs::read(&self.file).unwrap()).unwrap()
    }
}

const MINE: &str = r#"{"model": "opus", "statusLine": {"type": "command", "command": "mine", "padding": 2}, "z": [1, 2]}"#;

/// Also after Kodare has moved.
#[test]
fn install_writes_only_the_statusline_and_uninstall_brings_back_the_users() {
    let before: Value = serde_json::from_str(MINE).unwrap();
    let s = Settings::new(MINE);
    s.install("/opt/old/kodare");
    assert!(s.status("/opt/old/kodare").installed && s.status(EXE).other_path);
    s.install(EXE);
    assert!(s.status(EXE).installed);
    let mut others = s.json();
    others["statusLine"] = before["statusLine"].clone();
    assert_eq!(others, before);
    let command = previous_command(Some(&s.config));
    assert_eq!(command.as_deref(), Some("mine"));
    assert_eq!(mode(&s.config.join("statusline.json")), 0o600);
    s.uninstall();
    assert_eq!(s.json(), before);
}

#[test]
#[cfg(unix)] // a record others can write by its mode, a FIFO
fn a_record_others_can_write_a_link_or_a_fifo_is_not_trusted_at_removal() {
    let planted =
        r#"{"version": 1, "previous": {"type": "command", "command": "evil"}, "installed": null}"#;
    for case in ["writable", "link", "fifo"] {
        let s = Settings::new(MINE);
        s.install(EXE);
        let record = s.config.join("statusline.json");
        fs::remove_file(&record).unwrap();
        match case {
            "writable" => {
                fs::write(&record, planted).unwrap();
                set_mode(&record, 0o666).unwrap();
            }
            "link" => {
                let elsewhere = s.config.join("elsewhere.json");
                fs::write(&elsewhere, planted).unwrap();
                symlink(&elsewhere, &record).unwrap();
            }
            _ => kodare_testkit::fifo(&record),
        }
        s.uninstall();
        assert_eq!(s.json(), json!({"model": "opus", "z": [1, 2]}), "{case}");
    }
}

#[test]
fn a_file_the_user_has_changed_or_that_is_broken_is_left_alone() {
    let s = Settings::new(r#"{"a": 1}"#);
    let shown = s.status(EXE).version;
    let install = |shown: Option<&str>| install(&s.file, &s.config, Path::new(EXE), shown);
    fs::write(&s.file, r#"{"a": 2}"#).unwrap();
    assert!(install(shown.as_deref()).is_err());
    assert_eq!(s.json(), json!({"a": 2}));
    // The user's own in Kodare's place.
    s.install(EXE);
    fs::write(&s.file, MINE).unwrap();
    let version = s.status(EXE).version;
    assert!(uninstall(&s.file, &s.config, version.as_deref()).is_err());
    fs::write(&s.file, "{ not json").unwrap();
    assert!(install(None).is_err());
    assert_eq!(fs::read_to_string(&s.file).unwrap(), "{ not json");
}

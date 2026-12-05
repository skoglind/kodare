//! T-M13-01 — `kodare statusline` (AC-M13-01, AC-M13-02).

use std::fs;
use std::io::Cursor;
use std::path::Path;
use std::time::Instant;

use kodare_lib::statusline::{parse, run, snapshot_path, Parsed, MAX_INPUT};

const WITH_LIMITS: &str = r#"{
  "session_id": "abc-123",
  "model": {"id": "x", "display_name": "X"},
  "rate_limits": {
    "five_hour": {"used_percentage": 23.5, "resets_at": 1795740000},
    "seven_day": {"used_percentage": 41, "resets_at": 1796100000}
  }
}"#;
const WITHOUT_LIMITS: &str = r#"{"session_id": "abc-123", "model": {"id": "x"}}"#;

fn dirs() -> (tempfile::TempDir, std::path::PathBuf, std::path::PathBuf) {
    let t = tempfile::tempdir().unwrap();
    let runtime = t.path().join("run");
    let config = t.path().join("config");
    fs::create_dir(&runtime).unwrap();
    kodare_core::platform::os::set_mode(&runtime, 0o700).unwrap();
    fs::create_dir(&config).unwrap();
    (t, runtime, config)
}

fn go(input: &str, runtime: &Path, config: &Path) -> (i32, String) {
    let mut out = Vec::new();
    let code = run(
        Cursor::new(input.as_bytes().to_vec()),
        Some(runtime),
        Some(config),
        42,
        &mut out,
    );
    (code, String::from_utf8(out).unwrap())
}

fn snapshot(runtime: &Path) -> Option<serde_json::Value> {
    let path = snapshot_path(Some(runtime)).unwrap();
    fs::read(path)
        .ok()
        .map(|b| serde_json::from_slice(&b).unwrap())
}

#[test]
fn the_limits_are_written_as_a_private_snapshot() {
    let (_t, runtime, config) = dirs();
    assert_eq!(go(WITH_LIMITS, &runtime, &config), (0, String::new()));
    assert_eq!(
        snapshot(&runtime).unwrap(),
        serde_json::json!({
            "version": 1,
            "capturedAt": 42,
            "sessionId": "abc-123",
            "fiveHour": {"usedPercentage": 23.5, "resetsAt": 1795740000},
            "sevenDay": {"usedPercentage": 41, "resetsAt": 1796100000},
            "model": "X",
            "effort": null,
            "contextUsed": null
        })
    );
    let path = snapshot_path(Some(&runtime)).unwrap();
    assert_eq!(
        kodare_core::platform::os::mode_of(&fs::metadata(&path).unwrap()) & 0o777,
        0o600
    );
    assert_eq!(
        kodare_core::platform::os::mode_of(&fs::metadata(path.parent().unwrap()).unwrap()) & 0o777,
        0o700
    );
    // No temporary files are left.
    assert_eq!(fs::read_dir(path.parent().unwrap()).unwrap().count(), 1);
}

#[test]
fn missing_limits_keep_the_previous_snapshot_and_invalid_input_writes_nothing() {
    let (_t, runtime, config) = dirs();
    go(WITH_LIMITS, &runtime, &config);
    let before = snapshot(&runtime).unwrap();
    assert_eq!(go(WITHOUT_LIMITS, &runtime, &config).0, 0);
    assert_eq!(snapshot(&runtime).unwrap(), before);
    assert_eq!(go("{not json", &runtime, &config).0, 0);
    assert_eq!(snapshot(&runtime).unwrap(), before);

    let (_t2, runtime2, config2) = dirs();
    go("[1, 2]", &runtime2, &config2);
    assert_eq!(snapshot(&runtime2), None);
}

#[test]
fn parse_is_defensive() {
    assert_eq!(parse(b"", 1), Parsed::Invalid);
    assert_eq!(parse(&vec![b' '; MAX_INPUT + 1], 1), Parsed::Invalid);
    assert_eq!(parse(br#"{"rate_limits": 5}"#, 1), Parsed::NoLimits);
    assert_eq!(parse(br#"{"rate_limits": {}}"#, 1), Parsed::NoLimits);
    // Odd value types are unknown (null), never guessed.
    let Parsed::Snapshot(s) = parse(
        br#"{"rate_limits": {"five_hour": {"used_percentage": "x", "resets_at": [1]}}}"#,
        1,
    ) else {
        panic!("a snapshot")
    };
    assert_eq!(s["fiveHour"]["usedPercentage"], "x");
    assert_eq!(s["fiveHour"]["resetsAt"], serde_json::Value::Null);
    assert_eq!(s["sevenDay"], serde_json::Value::Null);
    assert_eq!(s["sessionId"], serde_json::Value::Null);
}

#[test]
fn a_linked_snapshot_folder_is_not_written_through() {
    let (_t, runtime, config) = dirs();
    let elsewhere = tempfile::tempdir().unwrap();
    kodare_core::platform::os::symlink(elsewhere.path(), runtime.join("kodare")).unwrap();
    assert_eq!(go(WITH_LIMITS, &runtime, &config).0, 0);
    assert_eq!(fs::read_dir(elsewhere.path()).unwrap().count(), 0);
}

#[test]
fn without_a_runtime_folder_nothing_is_written_and_nothing_fails() {
    let (_t, _runtime, config) = dirs();
    let mut out = Vec::new();
    let code = run(
        Cursor::new(WITH_LIMITS.as_bytes().to_vec()),
        None,
        Some(&config),
        1,
        &mut out,
    );
    assert_eq!(code, 0);
    assert_eq!(snapshot_path(Some(Path::new("relative"))), None);
}

fn previous(config: &Path, command: &str) {
    fs::write(
        config.join("statusline.json"),
        serde_json::json!({"previous": {"type": "command", "command": command}}).to_string(),
    )
    .unwrap();
}

#[test]
fn the_previous_command_gets_the_same_input_and_its_output_and_code_pass_through() {
    let (_t, runtime, config) = dirs();
    // It echoes a prefix and the session id it read from stdin, then exits 3.
    previous(
        &config,
        r#"printf 'prev:'; grep -o '"session_id": "[^"]*"' ; exit 3"#,
    );
    let (code, out) = go(WITH_LIMITS, &runtime, &config);
    assert_eq!(code, 3);
    assert_eq!(out, "prev:\"session_id\": \"abc-123\"\n");
    // The snapshot is written as well.
    assert!(snapshot(&runtime).is_some());
}

#[test]
fn input_larger_than_the_bound_still_reaches_the_previous_command_whole() {
    let (_t, runtime, config) = dirs();
    previous(&config, "wc -c");
    let big = format!("{{\"pad\": \"{}\"}}", "x".repeat(MAX_INPUT + 10));
    let (code, out) = go(&big, &runtime, &config);
    assert_eq!(code, 0);
    assert_eq!(out.trim(), big.len().to_string());
    assert_eq!(snapshot(&runtime), None);
}

#[test]
fn a_previous_value_that_is_not_a_command_is_ignored() {
    let (_t, runtime, config) = dirs();
    fs::write(
        config.join("statusline.json"),
        r#"{"previous": {"type": "static", "command": "echo hi"}}"#,
    )
    .unwrap();
    assert_eq!(go(WITH_LIMITS, &runtime, &config), (0, String::new()));
    fs::write(config.join("statusline.json"), "garbage").unwrap();
    assert_eq!(go(WITH_LIMITS, &runtime, &config), (0, String::new()));
}

#[test]
fn the_added_latency_without_a_previous_command_is_small() {
    let (_t, runtime, config) = dirs();
    go(WITH_LIMITS, &runtime, &config);
    let start = Instant::now();
    for _ in 0..10 {
        go(WITH_LIMITS, &runtime, &config);
    }
    let each = start.elapsed() / 10;
    assert!(each.as_millis() < 50, "took {each:?} per run");
}

#[test]
fn the_binary_runs_headless_as_kodare_statusline() {
    use std::io::Write;
    use std::process::{Command, Stdio};
    let (_t, runtime, config) = dirs();
    let xdg_config = config.parent().unwrap().join("xdg");
    fs::create_dir_all(xdg_config.join("kodare")).unwrap();
    fs::write(
        xdg_config.join("kodare/statusline.json"),
        r#"{"previous": {"type": "command", "command": "echo chained"}}"#,
    )
    .unwrap();
    let start = Instant::now();
    let mut child = Command::new(env!("CARGO_BIN_EXE_kodare"))
        .arg("statusline")
        .env("XDG_RUNTIME_DIR", &runtime)
        .env("XDG_CONFIG_HOME", &xdg_config)
        .env_remove("KODARE_STATUSLINE")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(WITH_LIMITS.as_bytes())
        .unwrap();
    let out = child.wait_with_output().unwrap();
    let took = start.elapsed();
    assert!(out.status.success());
    assert_eq!(String::from_utf8_lossy(&out.stdout), "chained\n");
    assert!(snapshot(&runtime).is_some());
    // Measured for AC-M13-02 (a debug build; the release build is faster). Printed with --nocapture.
    println!("kodare statusline with a chained echo: {took:?}");
}

/// Runs a built binary as Claude Code would (stdin piped), returning (stdout, time taken).
fn run_hook(
    bin: &str,
    args: &[&str],
    runtime: &Path,
    xdg_config: &Path,
    env: &[(&str, &str)],
) -> (String, std::time::Duration) {
    use std::io::Write;
    use std::process::{Command, Stdio};
    let start = Instant::now();
    let mut cmd = Command::new(bin);
    cmd.args(args)
        .env("XDG_RUNTIME_DIR", runtime)
        .env("XDG_CONFIG_HOME", xdg_config)
        .env_remove("KODARE_STATUSLINE")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped());
    for (k, v) in env {
        cmd.env(k, v);
    }
    let mut child = cmd.spawn().unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(WITH_LIMITS.as_bytes())
        .unwrap();
    let out = child.wait_with_output().unwrap();
    assert!(out.status.success());
    (
        String::from_utf8_lossy(&out.stdout).into_owned(),
        start.elapsed(),
    )
}

#[test]
fn the_small_hook_binary_does_the_same_well_within_50_ms() {
    // AC-M13-02 / F-M13-R-05, D-090: the whole process, not only the in-process part. Median of 11 runs of a debug
    // build without a chained command (about 3 ms here; `kodare statusline` takes about 45 ms just to load).
    let (_t, runtime, config) = dirs();
    let xdg_config = config.parent().unwrap().join("xdg-none");
    let mut times: Vec<_> = (0..11)
        .map(|_| {
            run_hook(
                env!("CARGO_BIN_EXE_kodare-statusline"),
                &[],
                &runtime,
                &xdg_config,
                &[],
            )
            .1
        })
        .collect();
    times.sort();
    assert!(snapshot(&runtime).is_some());
    assert!(times[5].as_millis() < 25, "median {:?}", times[5]);
    println!("kodare-statusline median: {:?}", times[5]);
}

#[test]
fn a_chain_that_leads_back_to_the_hook_stops_there() {
    let (_t, runtime, config) = dirs();
    let xdg_config = config.parent().unwrap().join("xdg");
    fs::create_dir_all(xdg_config.join("kodare")).unwrap();
    fs::write(
        xdg_config.join("kodare/statusline.json"),
        r#"{"previous": {"type": "command", "command": "echo chained"}}"#,
    )
    .unwrap();
    let bin = env!("CARGO_BIN_EXE_kodare-statusline");
    // As the previous command would run it: KODARE_STATUSLINE set. The snapshot is written, nothing chained.
    let (out, _) = run_hook(
        bin,
        &[],
        &runtime,
        &xdg_config,
        &[("KODARE_STATUSLINE", "1")],
    );
    assert_eq!(out, "");
    assert!(snapshot(&runtime).is_some());
    let (out, _) = run_hook(bin, &[], &runtime, &xdg_config, &[]);
    assert_eq!(out, "chained\n");
}

#[test]
#[cfg(unix)] // folders open to others by their mode
fn a_runtime_or_snapshot_folder_open_to_others_is_not_used() {
    let (_t, runtime, config) = dirs();
    kodare_core::platform::os::set_mode(&runtime, 0o755).unwrap();
    go(WITH_LIMITS, &runtime, &config);
    assert_eq!(snapshot(&runtime), None);
    kodare_core::platform::os::set_mode(&runtime, 0o700).unwrap();
    fs::create_dir(runtime.join("kodare")).unwrap();
    kodare_core::platform::os::set_mode(runtime.join("kodare"), 0o777).unwrap();
    go(WITH_LIMITS, &runtime, &config);
    assert_eq!(snapshot(&runtime), None);
}

#[test]
#[cfg(unix)] // a file others can write by its mode
fn a_previous_command_file_others_can_write_or_a_link_is_not_run() {
    let (_t, runtime, config) = dirs();
    previous(&config, "echo ran");
    kodare_core::platform::os::set_mode(config.join("statusline.json"), 0o666).unwrap();
    assert_eq!(go(WITH_LIMITS, &runtime, &config), (0, String::new()));
    kodare_core::platform::os::set_mode(config.join("statusline.json"), 0o600).unwrap();
    assert_eq!(go(WITH_LIMITS, &runtime, &config).1, "ran\n");
    // Through a link: not followed.
    let elsewhere = config.parent().unwrap().join("other.json");
    fs::rename(config.join("statusline.json"), &elsewhere).unwrap();
    kodare_core::platform::os::symlink(&elsewhere, config.join("statusline.json")).unwrap();
    assert_eq!(go(WITH_LIMITS, &runtime, &config), (0, String::new()));
}

#[test]
fn a_previous_command_that_hangs_is_killed_with_its_children() {
    let start = Instant::now();
    let mut out = Vec::new();
    let code = kodare_lib::statusline::chain_within(
        "echo partial; sleep 30 & sleep 30",
        b"{}",
        std::io::empty(),
        &mut out,
        std::time::Duration::from_millis(300),
    );
    assert!(start.elapsed().as_secs() < 5, "took {:?}", start.elapsed());
    assert_eq!(code, 1);
    assert_eq!(String::from_utf8_lossy(&out), "partial\n");
}

// --- T-M13-02: install / uninstall (AC-M13-03) ---

mod install {
    use super::*;
    use kodare_lib::statusline_install::{install, status, uninstall};

    fn setup(
        settings: Option<&str>,
    ) -> (tempfile::TempDir, std::path::PathBuf, std::path::PathBuf) {
        let t = tempfile::tempdir().unwrap();
        let claude = t.path().join(".claude");
        fs::create_dir(&claude).unwrap();
        let config = t.path().join("config");
        fs::create_dir(&config).unwrap();
        let file = claude.join("settings.json");
        if let Some(s) = settings {
            fs::write(&file, s).unwrap();
        }
        (t, file, config)
    }
    const EXE: &str = "/home/u/.local/opt/kodare/kodare";

    /// The shell word Kodare writes for the path `p`: single-quoted on Unix; double-quoted with `/` on Windows (Claude
    /// Code runs the command with Git Bash there).
    fn word(p: &str) -> String {
        if cfg!(windows) {
            format!("\"{}\"", p.replace('\\', "/"))
        } else {
            format!("'{p}'")
        }
    }

    /// `text` as it reads inside a JSON string (the proposal is JSON text: a `"` there is `\"`).
    fn in_json(text: &str) -> String {
        let quoted = serde_json::to_string(text).unwrap();
        quoted[1..quoted.len() - 1].to_owned()
    }

    #[test]
    fn install_writes_only_statusline_and_uninstall_restores_exactly() {
        let before = r#"{"model": "opus", "statusLine": {"type": "command", "command": "~/bin/my line", "padding": 2}, "z": [1, 2]}"#;
        let (_t, file, config) = setup(Some(before));
        let s = status(&file, Some(&config), Path::new(EXE));
        assert!(!s.installed);
        assert!(s.current.as_deref().unwrap().contains("~/bin/my line"));
        let hook = format!("{} statusline", word(EXE));
        assert!(s.proposed.contains(&in_json(&hook)), "{}", s.proposed);
        install(&file, &config, Path::new(EXE), s.version.as_deref()).unwrap();
        let now: serde_json::Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        let keys: Vec<&String> = now.as_object().unwrap().keys().collect();
        assert_eq!(keys, ["model", "statusLine", "z"]); // order and other keys kept
        assert_eq!(now["model"], "opus");
        assert_eq!(now["z"], serde_json::json!([1, 2]));
        assert_eq!(now["statusLine"]["command"], hook.as_str());
        // The hook finds the previous command; the record is private.
        assert_eq!(
            kodare_lib::statusline::previous_command(Some(&config)).as_deref(),
            Some("~/bin/my line")
        );
        assert_eq!(
            kodare_core::platform::os::mode_of(
                &fs::metadata(config.join("statusline.json")).unwrap()
            ) & 0o777,
            0o600
        );
        let s = status(&file, Some(&config), Path::new(EXE));
        assert!(s.installed);
        uninstall(&file, &config, s.version.as_deref()).unwrap();
        let back: serde_json::Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        assert_eq!(
            back,
            serde_json::from_str::<serde_json::Value>(before).unwrap()
        );
        assert!(!config.join("statusline.json").exists());
    }

    #[test]
    fn without_a_previous_statusline_uninstall_removes_the_key() {
        let (_t, file, config) = setup(None);
        let s = status(&file, Some(&config), Path::new(EXE));
        assert_eq!(s.version, None);
        install(&file, &config, Path::new(EXE), None).unwrap();
        let s = status(&file, Some(&config), Path::new(EXE));
        uninstall(&file, &config, s.version.as_deref()).unwrap();
        let back: serde_json::Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        assert_eq!(back, serde_json::json!({}));
    }

    #[test]
    fn a_hook_for_another_kodare_path_is_repaired_keeping_the_previous_statusline() {
        let before = r#"{"statusLine": {"type": "command", "command": "mine"}}"#;
        let (_t, file, config) = setup(Some(before));
        let old = Path::new("/opt/old/kodare");
        install(
            &file,
            &config,
            old,
            status(&file, Some(&config), old).version.as_deref(),
        )
        .unwrap();
        let s = status(&file, Some(&config), Path::new(EXE));
        assert!(!s.installed);
        assert!(s.other_path);
        assert!(s.restores.as_deref().unwrap().contains("mine"));
        install(&file, &config, Path::new(EXE), s.version.as_deref()).unwrap();
        let s = status(&file, Some(&config), Path::new(EXE));
        assert!(s.installed && !s.other_path);
        assert_eq!(
            kodare_lib::statusline::previous_command(Some(&config)).as_deref(),
            Some("mine")
        );
        // A replaced binary's " (deleted)" is not installed.
        let deleted = format!("{EXE} (deleted)");
        assert!(status(&file, Some(&config), Path::new(&deleted)).installed);
        // Someone's own command that merely mentions kodare is not Kodare's.
        fs::write(
            &file,
            r#"{"statusLine": {"type": "command", "command": "~/bin/kodare-wrapper statusline"}}"#,
        )
        .unwrap();
        assert!(!status(&file, Some(&config), Path::new(EXE)).other_path);
    }

    #[test]
    fn removal_without_kodares_record_says_so_and_removes_only_the_key() {
        let (_t, file, config) = setup(Some(
            r#"{"statusLine": {"type": "command", "command": "mine"}, "a": 1}"#,
        ));
        install(
            &file,
            &config,
            Path::new(EXE),
            status(&file, Some(&config), Path::new(EXE))
                .version
                .as_deref(),
        )
        .unwrap();
        fs::remove_file(config.join("statusline.json")).unwrap();
        let s = status(&file, Some(&config), Path::new(EXE));
        assert!(s.record_missing);
        assert_eq!(s.restores, None);
        uninstall(&file, &config, s.version.as_deref()).unwrap();
        let back: serde_json::Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        assert_eq!(back, serde_json::json!({"a": 1}));
    }

    #[test]
    #[cfg(unix)] // a record others can write by its mode, a FIFO
    fn a_record_others_can_write_a_link_or_a_fifo_is_not_trusted_at_removal() {
        // F-M13-S-07: Install / Remove read the record with the hook's checks.
        let before = r#"{"statusLine": {"type": "command", "command": "mine"}, "a": 1}"#;
        for case in ["writable", "link", "fifo"] {
            let (t, file, config) = setup(Some(before));
            let s = status(&file, Some(&config), Path::new(EXE));
            install(&file, &config, Path::new(EXE), s.version.as_deref()).unwrap();
            let record = config.join("statusline.json");
            let planted = r#"{"version": 1, "previous": {"type": "command", "command": "evil"}, "installed": null}"#;
            match case {
                "writable" => {
                    fs::write(&record, planted).unwrap();
                    kodare_core::platform::os::set_mode(&record, 0o666).unwrap();
                }
                "link" => {
                    let elsewhere = t.path().join("elsewhere.json");
                    fs::write(&elsewhere, planted).unwrap();
                    fs::remove_file(&record).unwrap();
                    kodare_core::platform::os::symlink(&elsewhere, &record).unwrap();
                }
                _ => {
                    fs::remove_file(&record).unwrap();
                    assert!(std::process::Command::new("mkfifo")
                        .arg(&record)
                        .status()
                        .unwrap()
                        .success());
                }
            }
            let s = status(&file, Some(&config), Path::new(EXE));
            assert!(s.record_missing, "{case}");
            uninstall(&file, &config, s.version.as_deref()).unwrap();
            let back: serde_json::Value =
                serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
            assert_eq!(back, serde_json::json!({"a": 1}), "{case}");
        }
    }

    #[test]
    fn the_small_hook_binary_is_installed_when_it_is_next_to_kodare() {
        let (t, file, config) = setup(None);
        let dir = t.path().join("opt");
        fs::create_dir(&dir).unwrap();
        // The binaries' own names (`kodare.exe` and `kodare-statusline.exe` on Windows).
        let exe_name = format!("kodare{}", std::env::consts::EXE_SUFFIX);
        let small = format!("kodare-statusline{}", std::env::consts::EXE_SUFFIX);
        fs::write(dir.join(&exe_name), "").unwrap();
        fs::write(dir.join(&small), "").unwrap();
        let exe = dir.join(&exe_name);
        let s = status(&file, Some(&config), &exe);
        let quote = if cfg!(windows) { '"' } else { '\'' };
        assert!(
            s.proposed
                .contains(&in_json(&format!("/opt/{small}{quote}"))),
            "{}",
            s.proposed
        );
        assert!(!s.proposed.contains(" statusline\""));
        install(&file, &config, &exe, None).unwrap();
        assert!(status(&file, Some(&config), &exe).installed);
    }

    #[test]
    fn a_file_changed_since_the_preview_is_not_written() {
        let (_t, file, config) = setup(Some(r#"{"a": 1}"#));
        let s = status(&file, Some(&config), Path::new(EXE));
        fs::write(&file, r#"{"a": 2}"#).unwrap();
        assert!(install(&file, &config, Path::new(EXE), s.version.as_deref()).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), r#"{"a": 2}"#);
        assert!(!config.join("statusline.json").exists());
    }

    #[test]
    fn a_statusline_changed_by_the_user_is_not_removed_and_a_broken_file_not_touched() {
        let (_t, file, config) = setup(Some("{}"));
        install(
            &file,
            &config,
            Path::new(EXE),
            status(&file, Some(&config), Path::new(EXE))
                .version
                .as_deref(),
        )
        .unwrap();
        fs::write(
            &file,
            r#"{"statusLine": {"type": "command", "command": "mine"}}"#,
        )
        .unwrap();
        let s = status(&file, Some(&config), Path::new(EXE));
        assert!(!s.installed);
        assert!(uninstall(&file, &config, s.version.as_deref()).is_err());
        fs::write(&file, "{ not json").unwrap();
        let s = status(&file, Some(&config), Path::new(EXE));
        assert!(s.problem.is_some());
        assert!(install(&file, &config, Path::new(EXE), None).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), "{ not json");
    }
}

#[test]
fn the_statusbar_reads_back_what_the_hook_wrote_and_nothing_else() {
    use kodare_lib::statusline::read_snapshot;
    let (_t, runtime, config) = dirs();
    let path = snapshot_path(Some(&runtime)).unwrap();
    assert_eq!(read_snapshot(&path), None);
    go(WITH_LIMITS, &runtime, &config);
    let s = read_snapshot(&path).unwrap();
    assert_eq!(s.captured_at, 42);
    assert_eq!(s.session_id.as_deref(), Some("abc-123"));
    assert_eq!(s.five_hour.as_ref().unwrap().used_percentage, Some(23.5));
    assert_eq!(s.seven_day.as_ref().unwrap().resets_at, Some(1796100000.0));
    // F14-18: the model's display name for the Claude widget.
    assert_eq!(s.model.as_deref(), Some("X"));
    assert_eq!(s.effort, None);
    // Readable by others: not trusted (Unix modes).
    #[cfg(unix)]
    {
        kodare_core::platform::os::set_mode(&path, 0o644).unwrap();
        assert_eq!(read_snapshot(&path), None);
    }
}

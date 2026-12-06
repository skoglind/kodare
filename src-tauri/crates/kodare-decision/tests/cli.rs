//! The built `kodare-decision` (T-DEC-02, AC-M6-09 in part): the usage, the folder discovery table, and that a run
//! creates nothing. Each run gets its own `HOME` / `XDG_CONFIG_HOME` and no inherited `KODARE_AIWS`.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

const BIN: &str = env!("CARGO_BIN_EXE_kodare-decision");

struct Fixture {
    tmp: tempfile::TempDir,
}

impl Fixture {
    fn new() -> Self {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(tmp.path().join("home")).unwrap();
        Self { tmp }
    }

    /// The canonical temp folder (the binary canonicalizes the current folder).
    fn path(&self) -> PathBuf {
        kodare_core::platform::os::canonicalize(self.tmp.path()).unwrap()
    }

    fn run(&self, cwd: &Path, env_aiws: Option<&str>, args: &[&str]) -> Output {
        let mut cmd = Command::new(BIN);
        cmd.args(args)
            .current_dir(cwd)
            .env("HOME", self.path().join("home"))
            .env("XDG_CONFIG_HOME", self.path().join("home").join(".config"))
            .env_remove("KODARE_AIWS")
            .env_remove("KODARE_PROJECT")
            .env_remove("DBUS_SESSION_BUS_ADDRESS");
        if let Some(v) = env_aiws {
            cmd.env("KODARE_AIWS", v);
        }
        cmd.output().unwrap()
    }

    /// Every path under the temp folder.
    fn snapshot(&self) -> BTreeSet<PathBuf> {
        fn walk(dir: &Path, out: &mut BTreeSet<PathBuf>) {
            for entry in std::fs::read_dir(dir).unwrap() {
                let entry = entry.unwrap();
                out.insert(entry.path());
                if entry.file_type().unwrap().is_dir() {
                    walk(&entry.path(), out);
                }
            }
        }
        let mut out = BTreeSet::new();
        walk(&self.path(), &mut out);
        out
    }

    /// A project at `<tmp>/<name>` with its UUID and, optionally, its local settings.
    fn project(&self, name: &str, settings: Option<&str>) -> PathBuf {
        let root = self.path().join(name);
        std::fs::create_dir_all(root.join(".kodare")).unwrap();
        std::fs::write(
            root.join(".kodare").join("project.json"),
            format!(r#"{{"version":1,"projectId":"{}"}}"#, uuid::Uuid::new_v4()),
        )
        .unwrap();
        if let Some(s) = settings {
            std::fs::write(root.join(".kodare").join("settings.json"), s).unwrap();
        }
        root
    }
}

fn stderr(out: &Output) -> String {
    String::from_utf8_lossy(&out.stderr).into_owned()
}

fn stdout(out: &Output) -> String {
    String::from_utf8_lossy(&out.stdout).into_owned()
}

#[test]
fn help_and_version() {
    let f = Fixture::new();
    let help = f.run(&f.path(), None, &["--help"]);
    assert_eq!(help.status.code(), Some(0));
    assert!(stdout(&help).starts_with("usage: kodare-decision"));
    for command in [
        "list",
        "show",
        "validate",
        "new",
        "answer",
        "withdraw",
        "supersede",
    ] {
        assert!(
            stdout(&help).contains(&format!("\n  {command} ")),
            "{command}"
        );
    }
    let version = f.run(&f.path(), None, &["--version"]);
    assert_eq!(version.status.code(), Some(0));
    assert!(stdout(&version).starts_with("kodare-decision "));
}

#[test]
fn usage_errors_exit_2_and_touch_nothing() {
    let f = Fixture::new();
    let root = f.project("p", None);
    std::fs::create_dir_all(root.join("workspace").join("decisions")).unwrap();
    let before = f.snapshot();
    for args in [
        &[][..],
        &["respond", "DEC-000001", "yes"],
        &["answer"],
        &["answer", "DEC-000001"],
        &["list", "--frobnicate"],
        &["--yes"],
    ] {
        let out = f.run(&root, None, args);
        assert_eq!(out.status.code(), Some(2), "{args:?}");
        assert!(stderr(&out).contains("usage: kodare-decision"), "{args:?}");
        assert!(stdout(&out).is_empty(), "{args:?}");
    }
    assert_eq!(f.snapshot(), before);
}

/// The folder a command used, from its refusal: none of these folders exists (exit 1, T-M6-05).
fn folder_of(out: &Output) -> String {
    assert_eq!(out.status.code(), Some(1), "{}", stderr(out));
    let err = stderr(out);
    let (_, rest) = err
        .split_once("the decisions folder ")
        .unwrap_or_else(|| panic!("no folder named: {err}"));
    rest.split_once(" does not exist").unwrap().0.to_owned()
}

#[test]
fn discovery_table() {
    let f = Fixture::new();
    let root = f.project("p", None);
    std::fs::create_dir_all(root.join("workspace")).unwrap();
    let nested = root.join("src").join("deep");
    std::fs::create_dir_all(&nested).unwrap();
    let other = f.path().join("other").join("decisions");
    let before = f.snapshot();
    let env_aiws = if cfg!(windows) {
        r"C:\env\aiws"
    } else {
        "/env/aiws"
    };

    // --dir wins over the environment and the project.
    let out = f.run(
        &nested,
        Some(env_aiws),
        &["list", "--dir", other.to_str().unwrap()],
    );
    assert_eq!(folder_of(&out), other.display().to_string());
    assert!(stderr(&out).contains("from --dir"));
    // A relative --dir is taken from the current folder.
    let out = f.run(&nested, None, &["--dir", "d", "validate"]);
    assert_eq!(folder_of(&out), nested.join("d").display().to_string());

    // $KODARE_AIWS over the project.
    let out = f.run(&nested, Some(env_aiws), &["show", "DEC-000001"]);
    assert_eq!(
        folder_of(&out),
        std::path::Path::new(env_aiws)
            .join("decisions")
            .display()
            .to_string()
    );
    assert!(stderr(&out).contains("from $KODARE_AIWS"));
    let out = f.run(&nested, Some("rel/aiws"), &["list"]);
    assert_eq!(out.status.code(), Some(2));
    assert!(stderr(&out).contains("absolute"), "{}", stderr(&out));

    // The project above a nested folder.
    let out = f.run(&nested, None, &["list", "--pending"]);
    assert_eq!(
        folder_of(&out),
        root.join("workspace")
            .join("decisions")
            .display()
            .to_string()
    );
    assert!(stderr(&out).contains("from the project above"));

    assert_eq!(
        f.snapshot(),
        before,
        "discovery created or removed something"
    );
}

#[test]
fn an_untrusted_outside_ai_workspace_is_refused_with_the_reason() {
    let f = Fixture::new();
    let root = f.project("p", Some(r#"{"aiWorkspace":{"directory":"../ai"}}"#));
    std::fs::create_dir_all(f.path().join("ai")).unwrap();
    let before = f.snapshot();
    let out = f.run(&root, None, &["list"]);
    assert_eq!(out.status.code(), Some(2));
    let err = stderr(&out);
    assert!(err.contains("not confirmed"), "{err}");
    assert!(
        err.contains(&f.path().join("ai").display().to_string()),
        "{err}"
    );
    assert_eq!(f.snapshot(), before);
}

#[test]
fn no_project_above_creates_nothing() {
    let f = Fixture::new();
    let plain = f.path().join("plain").join("sub");
    std::fs::create_dir_all(&plain).unwrap();
    let before = f.snapshot();
    for args in [&["list"][..], &["new", "-"], &["answer", "DEC-000001", "-"]] {
        let out = f.run(&plain, None, args);
        assert_eq!(out.status.code(), Some(2), "{args:?}");
        assert!(
            stderr(&out).contains("no Kodare project"),
            "{}",
            stderr(&out)
        );
    }
    assert_eq!(f.snapshot(), before);
    assert!(!plain.join(".kodare").exists());
}

#[test]
fn the_kodare_layout_finds_the_projects_kodare_decisions_folder() {
    // TASK-000079 (TASK-000078): with `.kodare` as the AI workspace the decisions folder is `.kodare/decisions`, found
    // from the root and from inside `.kodare/`; discovery creates nothing.
    let f = Fixture::new();
    let root = f.project("p", Some(r#"{"aiWorkspace":{"directory":".kodare"}}"#));
    let before = f.snapshot();
    for cwd in [root.clone(), root.join(".kodare")] {
        let out = f.run(&cwd, None, &["list"]);
        assert_eq!(
            folder_of(&out),
            root.join(".kodare").join("decisions").display().to_string()
        );
    }
    assert_eq!(f.snapshot(), before);
    std::fs::create_dir(root.join(".kodare").join("decisions")).unwrap();
    let out = f.run(&root, None, &["list", "--pending"]);
    assert_eq!(out.status.code(), Some(0), "{}", stderr(&out));
}

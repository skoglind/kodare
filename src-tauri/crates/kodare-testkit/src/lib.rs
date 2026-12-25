//! Checks the integration tests of several crates share. A dev-dependency only.

#[cfg(target_os = "linux")]
pub mod bus;

use std::collections::BTreeSet;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
#[cfg(unix)]
use std::sync::{Mutex, Once};

/// A test that cannot run here fails, naming what is missing, unless this is set to 1.
pub fn may_skip() -> bool {
    std::env::var("KODARE_TEST_MAY_SKIP").is_ok_and(|v| v == "1")
}

/// When the need (`what`) is not met the test fails, or with [`may_skip`] gets `false` and returns.
pub fn need_that(ok: bool, what: &str) -> bool {
    assert!(
        ok || may_skip(),
        "this test needs {what}, which is missing here (KODARE_TEST_MAY_SKIP=1 skips it)"
    );
    ok
}

/// A named pipe: opening it to read waits for a writer, unless the reader takes care.
#[cfg(unix)]
pub fn fifo(path: &Path) {
    let made = Command::new("mkfifo").arg(path).status().expect("mkfifo");
    assert!(made.success(), "mkfifo {}", path.display());
}

/// Git for a test's own repository: a fixed identity and nobody's configuration.
pub fn git_output(dir: &Path, args: &[&str]) -> Output {
    Command::new("git")
        .args(["-c", "user.name=Test", "-c", "user.email=t@example.com"])
        .args(["-c", "init.defaultBranch=main"])
        .args(["-c", "commit.gpgSign=false"])
        .args(args)
        .current_dir(dir)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_EDITOR", "true")
        .output()
        .expect("git")
}

/// What it printed. A Git that fails fails the test.
pub fn git(dir: &Path, args: &[&str]) -> String {
    let out = git_output(dir, args);
    let error = String::from_utf8_lossy(&out.stderr);
    assert!(out.status.success(), "git {args:?}: {error}");
    String::from_utf8(out.stdout).unwrap()
}

/// What a test program is told to run its test `name` alone. That one is marked `#[ignore]`, so that it is never counted
/// as a passed test of its own.
pub fn part_args(name: &str) -> [&str; 5] {
    [
        "--exact",
        name,
        "--ignored",
        "--nocapture",
        "--test-threads=1",
    ]
}

/// The test `name` of the program that runs now, in a process of its own.
pub fn part(name: &str) -> Command {
    let mut command = Command::new(std::env::current_exe().unwrap());
    command.args(part_args(name));
    command
}

/// To a test program a name it does not have is no failure.
pub fn assert_part_passed(out: &Output) {
    let said = String::from_utf8_lossy(&out.stdout);
    assert!(
        out.status.success() && said.contains("1 passed"),
        "{:?}\n{said}\n{}",
        out.status.code(),
        String::from_utf8_lossy(&out.stderr)
    );
}

/// Removes the folder when the test program ends: what a `static` holds is never dropped.
#[cfg(unix)]
pub fn remove_at_end(folder: &Path) {
    static FOLDERS: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());
    static ONCE: Once = Once::new();
    extern "C" fn remove() {
        for folder in FOLDERS.lock().iter().flat_map(|f| f.iter()) {
            open_up(folder);
            let _ = std::fs::remove_dir_all(folder);
        }
    }
    /// Kodare makes some of its folders read-only.
    fn open_up(folder: &Path) {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(folder, std::fs::Permissions::from_mode(0o700));
        for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
            if entry.file_type().is_ok_and(|t| t.is_dir()) {
                open_up(&entry.path());
            }
        }
    }
    extern "C" {
        fn atexit(run: extern "C" fn()) -> std::ffi::c_int;
    }
    FOLDERS.lock().unwrap().push(folder.to_owned());
    // SAFETY: C's own function; `remove` takes nothing, touches only the static and does not unwind.
    ONCE.call_once(|| unsafe {
        atexit(remove);
    });
}

/// The project every [`Cli`] makes.
pub const PROJECT_ID: &str = "0b5e1c9a-3f64-4d0e-9a57-6c1f2d8e7b40";

/// A command line program, run with a home and settings of its own and nothing of the user's.
pub struct Cli {
    exe: &'static str,
    folder: PathBuf,
}

impl Cli {
    /// `folder`: a temporary folder of the test's, canonical, as the program makes the current one.
    pub fn new(exe: &'static str, folder: PathBuf) -> Self {
        std::fs::create_dir_all(folder.join("home/.config")).unwrap();
        Self { exe, folder }
    }

    pub fn path(&self) -> PathBuf {
        self.folder.clone()
    }

    /// Of Kodare on this machine.
    pub fn config(&self) -> PathBuf {
        self.folder.join("home/.config/kodare")
    }

    pub fn command(&self, cwd: &Path, args: &[&str]) -> Command {
        let mut command = Command::new(self.exe);
        command
            .args(args)
            .current_dir(cwd)
            .env("HOME", self.folder.join("home"))
            .env("XDG_CONFIG_HOME", self.folder.join("home/.config"))
            .env_remove("KODARE_AIWS")
            .env_remove("KODARE_PROJECT")
            .env_remove("DBUS_SESSION_BUS_ADDRESS");
        command
    }

    pub fn run(&self, cwd: &Path, args: &[&str]) -> Output {
        self.command(cwd, args).output().unwrap()
    }

    pub fn run_stdin(&self, cwd: &Path, args: &[&str], input: &str) -> Output {
        let mut child = self
            .command(cwd, args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        // The program stops reading at its limit: a broken pipe is expected then.
        let _ = child.stdin.take().unwrap().write_all(input.as_bytes());
        child.wait_with_output().unwrap()
    }

    /// At `p/` in the folder, with the default AI workspace `workspace/`.
    pub fn project(&self) -> PathBuf {
        let root = self.folder.join("p");
        std::fs::create_dir_all(root.join(".kodare")).unwrap();
        std::fs::write(
            root.join(".kodare/project.json"),
            format!(r#"{{"version":1,"projectId":"{PROJECT_ID}"}}"#),
        )
        .unwrap();
        std::fs::create_dir_all(root.join("workspace")).unwrap();
        root
    }

    pub fn write(&self, name: &str, text: &str) -> PathBuf {
        let path = self.folder.join(name);
        std::fs::write(&path, text).unwrap();
        path
    }

    /// Every path in the folder with its bytes, a folder's as none.
    pub fn snapshot(&self) -> BTreeSet<(PathBuf, Vec<u8>)> {
        fn walk(dir: &Path, out: &mut BTreeSet<(PathBuf, Vec<u8>)>) {
            for entry in std::fs::read_dir(dir).unwrap() {
                let entry = entry.unwrap();
                if entry.file_type().unwrap().is_dir() {
                    out.insert((entry.path(), Vec::new()));
                    walk(&entry.path(), out);
                } else {
                    out.insert((entry.path(), std::fs::read(entry.path()).unwrap()));
                }
            }
        }
        let mut out = BTreeSet::new();
        walk(&self.folder, &mut out);
        out
    }
}

pub fn stdout(out: &Output) -> String {
    String::from_utf8_lossy(&out.stdout).into_owned()
}

pub fn stderr(out: &Output) -> String {
    String::from_utf8_lossy(&out.stderr).into_owned()
}

/// Fails with all it printed when it did not exit with `code`.
#[track_caller]
pub fn expect(out: Output, code: i32) -> Output {
    let (said, error) = (stdout(&out), stderr(&out));
    assert_eq!(
        out.status.code(),
        Some(code),
        "stdout:\n{said}\nstderr:\n{error}"
    );
    out
}

/// Its no-fill block after "The text of …", roff escapes undone.
fn page_help(page: &str) -> String {
    let from = page.find("\n.PP\n.nf\n").expect("the page's help block") + "\n.PP\n.nf\n".len();
    let to = page[from..]
        .find("\n.fi\n")
        .expect("the end of the help block")
        + from;
    page[from..to]
        .lines()
        .map(|l| {
            l.strip_prefix("\\&")
                .unwrap_or(l)
                .replace("\\-", "-")
                .replace("\\e", "\\")
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Fails when a --help changed and build/man.sh, which writes `man_dir/<name>.1`, was not run
/// again.
pub fn assert_man_page_is_help(man_dir: &Path, name: &str, exe: &str) {
    let page = std::fs::read_to_string(man_dir.join(format!("{name}.1")))
        .unwrap_or_else(|e| panic!("{name}.1: {e} (run build/man.sh)"));
    let out = Command::new(exe).arg("--help").output().unwrap();
    assert!(out.status.success(), "{name} --help failed");
    let help = String::from_utf8(out.stdout).unwrap();
    assert_eq!(
        page_help(&page),
        help.trim_end_matches('\n'),
        "{name}.1 is not {name} --help: run build/man.sh"
    );
}

/// Every variant of an enum, those with fields as samples: `all_of!(State: Off, At { ms: 1 })`. One that is left out does
/// not compile.
#[macro_export]
macro_rules! all_of {
    ($of:ty: $($name:ident $({ $($field:tt)* })? $(( $($value:tt)* ))?),+ $(,)?) => {{
        type Of = $of;
        #[allow(dead_code)]
        fn covered(one: &Of) {
            match one {
                $(Of::$name { .. } => (),)+
            }
        }
        [$(Of::$name $({ $($field)* })? $(( $($value)* ))?),+]
    }};
}

/// Crate names or name prefixes: the GUI stack, what pulls it in and the D-Bus crates.
const FORBIDDEN: &[&str] = &[
    "tauri",
    "gtk",
    "gdk",
    "webkit2gtk",
    "javascriptcore",
    "wry",
    "tao",
    "soup",
    "glib",
    "cairo",
    "pango",
    "atk",
    "zbus",
    "dbus",
];

fn named(name: &str, list: &[&str]) -> bool {
    list.iter().any(|f| {
        name == *f || name.starts_with(&format!("{f}-")) || name.starts_with(&format!("{f}_"))
    })
}

fn forbidden(name: &str) -> bool {
    named(name, FORBIDDEN)
}

/// By the `cargo tree` of the cargo that runs the test. `allowed`: what `package` may have of the list, by name, with
/// the ones named after them.
pub fn assert_no_gui_in_tree_but(manifest_dir: &str, package: &str, allowed: &[&str]) {
    let manifest = format!("{manifest_dir}/Cargo.toml");
    let out = Command::new(env!("CARGO"))
        .args([
            "tree",
            "--locked",
            "--manifest-path",
            &manifest,
            "-p",
            package,
            "-e",
            "normal",
            "--prefix",
            "none",
            "--format",
            "{p}",
        ])
        .output()
        .expect("cargo tree runs");
    assert!(
        out.status.success(),
        "cargo tree failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    let tree = String::from_utf8(out.stdout).expect("cargo tree prints UTF-8");
    let names: Vec<&str> = tree
        .lines()
        .filter_map(|l| l.split_whitespace().next())
        .collect();
    assert_eq!(names.first(), Some(&package), "{tree}");
    let bad: Vec<&str> = names
        .iter()
        .copied()
        .filter(|n| forbidden(n) && !named(n, allowed))
        .collect();
    assert!(
        bad.is_empty(),
        "{package} must not depend on a GUI or D-Bus crate: {bad:?}\n{tree}"
    );
}

/// By `ldd`; skipped where there is none.
pub fn assert_binary_links_no_gui(name: &str, exe: &str) {
    let out = match Command::new("ldd").arg(exe).output() {
        Ok(o) if o.status.success() => o,
        // A static or foreign build host: the dependency tree check still holds.
        _ => return,
    };
    let libs = String::from_utf8_lossy(&out.stdout);
    for lib in [
        "libgtk",
        "libgdk",
        "libwebkit2gtk",
        "libjavascriptcore",
        "libsoup",
        "libdbus",
    ] {
        assert!(!libs.contains(lib), "{name} links {lib}:\n{libs}");
    }
}

/// `p`, a `/`-rooted path of a unit test, absolute on this platform: on Windows a path without a drive is not.
pub fn test_abs(p: &str) -> std::path::PathBuf {
    if cfg!(windows) {
        format!("C:{p}").into()
    } else {
        p.into()
    }
}

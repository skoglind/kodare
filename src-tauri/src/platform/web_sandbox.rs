//! WebKitGTK's web-process sandbox (T-INV-29, SEC-10, TASK-000001).
//!
//! The webkit2gtk-4.1 API leaves the sandbox off unless the application turns it on before the first web process
//! starts (`webkit_web_context_set_sandbox_enabled`). Tauri (wry 0.57) creates its web context and loads the first page
//! in one step, so there is no hook before that; WebKit's own switch, the environment variable `WEBKIT_FORCE_SANDBOX=1`
//! (read each time it launches a web process), is set in Kodare's process instead, at the start of `run()`, before any
//! thread. Every web process then runs under bubblewrap with a seccomp filter, with no network of its own (pages load
//! through the UI process) and only the system paths WebKit binds. Kodare's terminals and the programs it starts do
//! not get the variable (`child_env::current`).
//!
//! The sandbox needs `/usr/bin/bwrap` and `/usr/bin/xdg-dbus-proxy` (WebKit's compiled-in paths) and unprivileged user
//! namespaces; where bubblewrap cannot make one (Ubuntu's AppArmor restriction), a web process would fail to start and
//! the window would stay blank. So Kodare probes bubblewrap first (a few ms), with the arguments of WebKit's own
//! container check (a podman / toolbox container, where WebKit leaves the sandbox off itself), and leaves the sandbox
//! off when it fails, with the reason in "Copy diagnostics". Left as they are: Flatpak (WebKit sandboxes itself there)
//! and a `WEBKIT_*` sandbox variable the user set.
//!
//! Off in the packages that cannot have it (TASK-000049, T-INV-29b): the AppImage, whose WebKit has every `/usr` path
//! rewritten by Tauri's bundler relative to the AppImage (`././/bin/bwrap`, which does not exist): a forced sandbox
//! stops Kodare at the first web process ("Failed to start dbus proxy"), so there Kodare also removes a
//! `WEBKIT_FORCE_SANDBOX` set outside it ([`drops_force`]). And the Snap: WebKit never uses bubblewrap inside one.
//!
//! One more case the probe cannot see (TASK-000055, T-INV-29c): WebKit's D-Bus proxy listens on a Unix socket in the
//! runtime folder, `$XDG_RUNTIME_DIR/webkitgtk/{bus,a11y}-proxy-XXXXXX`, and a Unix socket path must fit in
//! `sun_path` (108 bytes). With a longer folder (an E2E run from a deep worktree) xdg-dbus-proxy binds a truncated path
//! and removes the full one, bubblewrap then cannot bind it into the web process's sandbox, the web process never
//! starts and the app aborts. So the sandbox stays off when that path would not fit ([`proxy_socket`]).

use std::ffi::{OsStr, OsString};
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

/// WebKit's switch: "1" turns the sandbox on.
pub use super::webkit_vars::FORCE_SANDBOX as FORCE;
/// WebKit's own way to turn it off; Kodare leaves it alone.
const DISABLE: &str = "WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS";
const BWRAP: &str = "/usr/bin/bwrap";
const DBUS_PROXY: &str = "/usr/bin/xdg-dbus-proxy";
const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
/// WebKit's folder for its proxy sockets in the runtime folder (`BASE_DIRECTORY` in WebKitGTK's `BubblewrapLauncher`).
const PROXY_DIR: &str = "webkitgtk";
/// The longer of WebKit's two proxy socket names (the other is `bus-proxy-XXXXXX`); `g_mkstemp` fills in the X's.
const PROXY_SOCKET: &str = "a11y-proxy-XXXXXX";
/// The longest socket path that fits in `sun_path` (108 bytes on Linux) with its terminating NUL. GLib also binds a
/// 108-byte path without the NUL; Kodare does not count on that.
pub const SOCKET_PATH_MAX: usize = 107;

/// The arguments of the probe: WebKit's own check inside a container (`isInsideUnsupportedContainer` in WTF's
/// `Sandbox.cpp`: `bwrap --ro-bind / / --proc /proc --dev /dev --unshare-all true`), so the probe fails where WebKit
/// would leave the sandbox off anyway (a rootless podman container cannot mount `/proc` there), and
/// `--die-with-parent`.
pub const PROBE_ARGS: [&str; 11] = [
    "--unshare-all",
    "--die-with-parent",
    "--ro-bind",
    "/",
    "/",
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--",
    "true",
];

/// The AppImage's reason (TASK-000049).
const APPIMAGE: &str =
    "the AppImage's WebKit cannot start bubblewrap: its paths are rewritten relative to the AppImage (././/bin/bwrap)";
/// The Snap's reason (TASK-000049): `shouldUseBubblewrap` in WTF's `Sandbox.cpp` is false inside a Snap.
const SNAP: &str = "WebKit does not use bubblewrap inside a Snap";

/// What Kodare found and did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum State {
    /// Kodare turned the sandbox on (`WEBKIT_FORCE_SANDBOX=1` in its own environment only).
    On,
    /// Left to the environment: Flatpak, or the user's own variable (the text says which).
    External(String),
    /// Off, and why.
    Off(String),
}

impl State {
    /// One line for "Copy diagnostics".
    pub fn describe(&self) -> String {
        match self {
            State::On => "on (bubblewrap)".into(),
            State::External(why) => format!("as the environment sets it ({why})"),
            State::Off(why) => format!("off ({why})"),
        }
    }
}

/// The facts the decision rests on, read by [`Facts::read`].
#[derive(Debug, Clone, Default)]
pub struct Facts {
    pub flatpak: bool,
    pub snap: bool,
    pub appimage: bool,
    pub force: Option<OsString>,
    pub disable: Option<OsString>,
    pub bwrap: bool,
    pub dbus_proxy: bool,
    /// The runtime folder WebKit puts its proxy sockets in (GLib's `g_get_user_runtime_dir`: `XDG_RUNTIME_DIR`, else
    /// the cache folder); `None`: not known, not checked.
    pub runtime_dir: Option<PathBuf>,
}

impl Facts {
    pub fn read() -> Self {
        let set = |k: &str| std::env::var_os(k).filter(|v| !v.is_empty());
        Facts {
            flatpak: Path::new("/.flatpak-info").exists(),
            snap: set("SNAP").is_some(),
            appimage: set("APPIMAGE").is_some() || set("APPDIR").is_some(),
            force: set(FORCE),
            disable: set(DISABLE),
            bwrap: Path::new(BWRAP).is_file(),
            dbus_proxy: Path::new(DBUS_PROXY).is_file(),
            // The very function WebKit asks (it builds the proxy path from it); GLib reads the variable once.
            runtime_dir: Some(gtk::glib::user_runtime_dir()),
        }
    }
}

/// The longest D-Bus proxy socket path WebKit builds in `runtime` for a sandboxed web process:
/// `<runtime>/webkitgtk/a11y-proxy-XXXXXX` (`g_build_filename`, so a trailing `/` on `runtime` adds nothing).
pub fn proxy_socket(runtime: &Path) -> PathBuf {
    let bytes = runtime.as_os_str().as_bytes();
    let end = bytes.iter().rposition(|&b| b != b'/').map_or(0, |i| i + 1);
    let mut path = PathBuf::from(OsStr::from_bytes(&bytes[..end]));
    if end == 0 && !bytes.is_empty() {
        path.push("/");
    }
    path.push(PROXY_DIR);
    path.push(PROXY_SOCKET);
    path
}

/// The start of the reason when the runtime folder is too long (also logged).
const TOO_LONG: &str = "the runtime folder is too long for WebKit's D-Bus proxy socket";

/// Whether to turn the sandbox on: `probe` (bubblewrap makes a sandbox) runs only when everything else allows it.
pub fn decide(facts: &Facts, probe: impl FnOnce() -> Result<(), String>) -> State {
    if facts.flatpak {
        return State::External("Flatpak: WebKit sandboxes its web processes itself".into());
    }
    if facts.disable.is_some() {
        return State::Off(format!("{DISABLE} is set"));
    }
    if facts.appimage {
        return State::Off(match &facts.force {
            Some(v) => format!(
                "{APPIMAGE}; {FORCE}={} is removed, it would stop Kodare",
                v.to_string_lossy()
            ),
            None => APPIMAGE.into(),
        });
    }
    if let Some(v) = &facts.force {
        return State::External(format!("{FORCE}={} is set", v.to_string_lossy()));
    }
    if facts.snap {
        return State::Off(SNAP.into());
    }
    if !facts.bwrap {
        return State::Off(format!("{BWRAP} is missing"));
    }
    if !facts.dbus_proxy {
        return State::Off(format!("{DBUS_PROXY} is missing"));
    }
    if let Some(runtime) = &facts.runtime_dir {
        let socket = proxy_socket(runtime);
        let len = socket.as_os_str().len();
        if len > SOCKET_PATH_MAX {
            return State::Off(format!(
                "{TOO_LONG}: {} would be {len} bytes, at most {SOCKET_PATH_MAX} fit in a socket address",
                socket.display()
            ));
        }
    }
    match probe() {
        Ok(()) => State::On,
        Err(why) => State::Off(format!("bubblewrap cannot make a sandbox here: {why}")),
    }
}

/// Whether Kodare removes a `WEBKIT_FORCE_SANDBOX` it did not set (TASK-000049): in the AppImage, where a forced
/// sandbox stops Kodare at the first web process, unless WebKit's own "off" switch is set as well (it wins).
pub fn drops_force(facts: &Facts) -> bool {
    facts.appimage && !facts.flatpak && facts.disable.is_none() && facts.force.is_some()
}

/// Runs bubblewrap with [`PROBE_ARGS`] (the namespaces WebKit asks for, around `true`); Ok when it exits 0 within the
/// time limit.
pub fn probe() -> Result<(), String> {
    let mut child = Command::new(BWRAP)
        .args(PROBE_ARGS)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("cannot run {BWRAP}: {e}"))?;
    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if start.elapsed() < PROBE_TIMEOUT => {
                std::thread::sleep(Duration::from_millis(5))
            }
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("{BWRAP} did not finish in {PROBE_TIMEOUT:?}"));
            }
            Err(e) => return Err(format!("waiting for {BWRAP}: {e}")),
        }
    };
    if status.success() {
        return Ok(());
    }
    let mut stderr = String::new();
    if let Some(mut pipe) = child.stderr.take() {
        use std::io::Read;
        let _ = pipe.read_to_string(&mut stderr);
    }
    let first = stderr.lines().next().unwrap_or("").trim();
    Err(if first.is_empty() {
        format!("{BWRAP} exited with {status}")
    } else {
        first.chars().take(200).collect()
    })
}

static STATE: OnceLock<State> = OnceLock::new();

/// Decides once and, when the sandbox goes on, sets `WEBKIT_FORCE_SANDBOX=1` in this process (or removes it,
/// [`drops_force`]). Call at the start of `run()`, before any thread and before the first web view.
pub fn enable() -> &'static State {
    STATE.get_or_init(|| {
        let facts = Facts::read();
        let state = decide(&facts, probe);
        if drops_force(&facts) {
            std::env::remove_var(FORCE);
        }
        match &state {
            State::On => std::env::set_var(FORCE, "1"),
            State::Off(why) if why.starts_with("bubblewrap") || why.starts_with(TOO_LONG) => {
                if let Some(log) = crate::diagnostics::log() {
                    let _ = log.append("web-sandbox", &state.describe());
                }
            }
            _ => {}
        }
        state
    })
}

/// The state [`enable`] reached (`None` before it ran: tests, the headless helpers).
pub fn state() -> Option<&'static State> {
    STATE.get()
}

/// Whether `WEBKIT_FORCE_SANDBOX` in this process is Kodare's: then children do not inherit it.
pub fn set_by_kodare() -> bool {
    state() == Some(&State::On)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn usable() -> Facts {
        Facts {
            bwrap: true,
            dbus_proxy: true,
            ..Facts::default()
        }
    }

    fn never() -> Result<(), String> {
        panic!("the probe must not run")
    }

    #[test]
    fn turns_the_sandbox_on_when_bubblewrap_works() {
        assert_eq!(decide(&usable(), || Ok(())), State::On);
        assert_eq!(decide(&usable(), || Ok(())).describe(), "on (bubblewrap)");
    }

    #[test]
    fn stays_off_when_bubblewrap_cannot_make_a_sandbox() {
        let state = decide(&usable(), || {
            Err("setting up uid map: Permission denied".into())
        });
        assert_eq!(
            state,
            State::Off(
                "bubblewrap cannot make a sandbox here: setting up uid map: Permission denied"
                    .into()
            )
        );
    }

    #[test]
    fn stays_off_without_bubblewrap_or_the_dbus_proxy() {
        let no_bwrap = Facts {
            bwrap: false,
            ..usable()
        };
        assert_eq!(
            decide(&no_bwrap, never),
            State::Off("/usr/bin/bwrap is missing".into())
        );
        let no_proxy = Facts {
            dbus_proxy: false,
            ..usable()
        };
        assert_eq!(
            decide(&no_proxy, never),
            State::Off("/usr/bin/xdg-dbus-proxy is missing".into())
        );
    }

    #[test]
    fn leaves_flatpak_and_the_users_own_variables_alone() {
        let flatpak = Facts {
            flatpak: true,
            ..usable()
        };
        assert!(matches!(decide(&flatpak, never), State::External(_)));
        let forced = Facts {
            force: Some("1".into()),
            ..usable()
        };
        assert_eq!(
            decide(&forced, never),
            State::External("WEBKIT_FORCE_SANDBOX=1 is set".into())
        );
        let disabled = Facts {
            disable: Some("1".into()),
            force: Some("1".into()),
            ..usable()
        };
        assert_eq!(
            decide(&disabled, never),
            State::Off("WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS is set".into())
        );
    }

    #[test]
    fn leaves_the_snap_and_the_appimage_off() {
        let snap = Facts {
            snap: true,
            ..usable()
        };
        assert_eq!(
            decide(&snap, never),
            State::Off("WebKit does not use bubblewrap inside a Snap".into())
        );
        let appimage = Facts {
            appimage: true,
            ..usable()
        };
        let reason = "the AppImage's WebKit cannot start bubblewrap: its paths are rewritten relative to the \
                      AppImage (././/bin/bwrap)";
        assert_eq!(decide(&appimage, never), State::Off(reason.into()));
        assert!(!drops_force(&appimage));
    }

    #[test]
    fn removes_a_forced_sandbox_in_the_appimage() {
        // Tried (TASK-000049): WEBKIT_FORCE_SANDBOX=1 stops the AppImage at its first web process.
        let forced = Facts {
            appimage: true,
            force: Some("1".into()),
            ..usable()
        };
        assert_eq!(
            decide(&forced, never),
            State::Off(
                "the AppImage's WebKit cannot start bubblewrap: its paths are rewritten relative to the \
                 AppImage (././/bin/bwrap); WEBKIT_FORCE_SANDBOX=1 is removed, it would stop Kodare"
                    .into()
            )
        );
        assert!(drops_force(&forced));
        // WebKit's own "off" switch wins over the forced one: nothing to remove.
        let disabled = Facts {
            disable: Some("1".into()),
            ..forced.clone()
        };
        assert!(matches!(decide(&disabled, never), State::Off(why) if why.contains("DANGEROUS")));
        assert!(!drops_force(&disabled));
        // Outside the AppImage the user's variable stays.
        let native = Facts {
            appimage: false,
            ..forced.clone()
        };
        assert!(matches!(decide(&native, never), State::External(_)));
        assert!(!drops_force(&native));
        // The Snap keeps it too (WebKit ignores it there).
        let snap = Facts {
            snap: true,
            ..native
        };
        assert!(!drops_force(&snap));
    }

    #[test]
    fn the_probe_runs_webkits_own_container_check() {
        // A rootless podman / toolbox container: bubblewrap makes the namespaces but cannot mount /proc, and WebKit
        // then leaves the sandbox off itself ("Bubblewrap does not work inside of this container"). The probe must
        // fail there too, so diagnostics do not say "on".
        let args = PROBE_ARGS.join(" ");
        for part in [
            "--ro-bind / /",
            "--proc /proc",
            "--dev /dev",
            "--unshare-all",
        ] {
            assert!(args.contains(part), "{args} lacks {part}");
        }
        assert!(args.ends_with("-- true"));
    }

    #[test]
    fn the_proxy_socket_is_webkits_path_in_the_runtime_folder() {
        // As bytes: a `Path` comparison would not see a doubled `/`.
        let socket = |runtime: &str| proxy_socket(Path::new(runtime)).into_os_string();
        let session = OsString::from("/run/user/1000/webkitgtk/a11y-proxy-XXXXXX");
        assert_eq!(socket("/run/user/1000"), session);
        assert_eq!(socket("/run/user/1000//"), session);
        assert_eq!(socket("/"), OsString::from("/webkitgtk/a11y-proxy-XXXXXX"));
    }

    #[test]
    fn stays_off_when_the_runtime_folder_is_too_long_for_the_proxy_socket() {
        let with = |runtime: &str| Facts {
            runtime_dir: Some(PathBuf::from(runtime)),
            ..usable()
        };
        // A user session: on.
        assert_eq!(decide(&with("/run/user/1000"), || Ok(())), State::On);
        // The longest folder that fits: 79 + "/webkitgtk/a11y-proxy-XXXXXX" (28) = 107 bytes.
        let fits = format!("/{}", "r".repeat(78));
        assert_eq!(proxy_socket(Path::new(&fits)).as_os_str().len(), 107);
        assert_eq!(decide(&with(&fits), || Ok(())), State::On);
        // One byte more: off, before the probe, with the path and its length.
        let long = format!("/{}", "r".repeat(79));
        assert_eq!(
            decide(&with(&long), never),
            State::Off(format!(
                "the runtime folder is too long for WebKit's D-Bus proxy socket: \
                 {long}/webkitgtk/a11y-proxy-XXXXXX would be 108 bytes, at most 107 fit in a socket address"
            ))
        );
        // The E2E run that found it (TASK-000014): e2e/.tmp/run in an agent's worktree.
        let worktree = "/home/someone/Documents/code/my-project/.claude/worktrees/agent-aaac9bdb58f609774/e2e/.tmp/run";
        assert!(matches!(decide(&with(worktree), never), State::Off(_)));
        // Flatpak and the user's own variables still come first.
        let flatpak = Facts {
            flatpak: true,
            ..with(&long)
        };
        assert!(matches!(decide(&flatpak, never), State::External(_)));
    }
}

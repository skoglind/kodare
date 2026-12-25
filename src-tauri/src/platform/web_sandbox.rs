//! WebKitGTK's web-process sandbox, which is off unless the application turns it on before the
//! first web process. Tauri has no hook that early, so Kodare sets WebKit's own switch in its
//! environment at the start of `run()`; its terminals and programs do not get it.
//! - Where bubblewrap cannot make a sandbox a web process would not start and the window stay
//!   blank: Kodare probes first, and leaves the sandbox off when the probe fails.
//! - Off in the AppImage: Tauri's bundler rewrites every `/usr` path in its WebKit
//!   (`././/bin/bwrap`), and a forced sandbox stops Kodare at the first web process.
//! - Off when the runtime folder is so long that WebKit's proxy socket does not fit in `sun_path`:
//!   xdg-dbus-proxy binds a truncated path, and the app aborts.

use std::ffi::{OsStr, OsString};
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

use kodare_core::child_env::keep_from_children;
use kodare_core::process::{self, Spec};

/// "1" turns the sandbox on.
pub const FORCE: &str = "WEBKIT_FORCE_SANDBOX";
/// WebKit's own way to turn it off; Kodare leaves it alone.
const DISABLE: &str = "WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS";
const BWRAP: &str = "/usr/bin/bwrap";
const DBUS_PROXY: &str = "/usr/bin/xdg-dbus-proxy";
const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
/// `BASE_DIRECTORY` in WebKitGTK's `BubblewrapLauncher`, in the runtime folder.
const PROXY_DIR: &str = "webkitgtk";
/// The longer of WebKit's two proxy socket names; `g_mkstemp` fills in the X's.
const PROXY_SOCKET: &str = "a11y-proxy-XXXXXX";
/// `sun_path` is 108 bytes on Linux, with a terminating NUL. GLib also binds a 108-byte path
/// without the NUL; Kodare does not count on that.
pub const SOCKET_PATH_MAX: usize = 107;

/// WebKit's own check inside a container (`isInsideUnsupportedContainer` in WTF's `Sandbox.cpp`),
/// so the probe fails where WebKit would leave the sandbox off anyway: a rootless podman container
/// cannot mount `/proc` there.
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

const APPIMAGE: &str =
    "the AppImage's WebKit cannot start bubblewrap: its paths are rewritten relative to the AppImage (././/bin/bwrap)";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum State {
    /// By `WEBKIT_FORCE_SANDBOX=1` in Kodare's own environment only.
    On,
    /// The user's own variable; the text says which.
    External(String),
    /// Why.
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

#[derive(Debug, Clone, Default)]
pub struct Facts {
    pub appimage: bool,
    pub force: Option<OsString>,
    pub disable: Option<OsString>,
    pub bwrap: bool,
    pub dbus_proxy: bool,
    /// Where WebKit puts its proxy sockets; `None`: not known, not checked.
    pub runtime_dir: Option<PathBuf>,
}

/// The variables are then another AppImage's, from whose terminal this Kodare was started. In every other case they count:
/// an AppImage can be unpacked, moved or reached through a link, and a forced sandbox would stop it.
fn is_packaged(exe: &Path) -> bool {
    exe == Path::new(crate::install_kind::PACKAGE_EXE)
}

impl Facts {
    pub fn read() -> Self {
        let set = |k: &str| std::env::var_os(k).filter(|v| !v.is_empty());
        Facts {
            appimage: (set("APPIMAGE").is_some() || set("APPDIR").is_some())
                && !is_packaged(&std::env::current_exe().unwrap_or_default()),
            force: set(FORCE),
            disable: set(DISABLE),
            bwrap: Path::new(BWRAP).is_file(),
            dbus_proxy: Path::new(DBUS_PROXY).is_file(),
            // The very function WebKit asks; GLib reads the variable once.
            runtime_dir: Some(gtk::glib::user_runtime_dir()),
        }
    }
}

/// The longest one WebKit builds, with `g_build_filename`: a trailing `/` on `runtime` adds
/// nothing.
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

/// The start of the reason; also logged.
const TOO_LONG: &str = "the runtime folder is too long for WebKit's D-Bus proxy socket";

/// `probe` runs only when everything else allows the sandbox.
pub fn decide(facts: &Facts, probe: impl FnOnce() -> Result<(), String>) -> State {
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

/// Whether to remove a `WEBKIT_FORCE_SANDBOX` Kodare did not set: in the AppImage, unless WebKit's
/// own "off" switch is set as well, which wins.
pub fn drops_force(facts: &Facts) -> bool {
    facts.appimage && facts.disable.is_none() && facts.force.is_some()
}

/// Ok when it exits 0 within the time limit.
pub fn probe() -> Result<(), String> {
    let args = PROBE_ARGS.iter().map(OsStr::new).collect();
    let spec = Spec::new(BWRAP, args, Path::new(""), PROBE_TIMEOUT, 4096);
    let out = process::run(&spec).map_err(|e| e.to_string())?;
    if out.success() {
        return Ok(());
    }
    let first = out.stderr_line();
    Err(match out.code {
        _ if !first.is_empty() => first.chars().take(200).collect(),
        Some(code) => format!("{BWRAP} exited with code {code}"),
        None => format!("{BWRAP} was ended by a signal"),
    })
}

static STATE: OnceLock<State> = OnceLock::new();

/// Call at the start of `run()`, before any thread and before the first web view.
pub fn enable() -> &'static State {
    STATE.get_or_init(|| {
        let facts = Facts::read();
        let state = decide(&facts, probe);
        if drops_force(&facts) {
            std::env::remove_var(FORCE);
        }
        match &state {
            State::On => {
                std::env::set_var(FORCE, "1");
                keep_from_children(FORCE);
            }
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

/// `None` before [`enable`] ran: tests, the headless helpers.
pub fn state() -> Option<&'static State> {
    STATE.get()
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
    fn removes_a_forced_sandbox_in_the_appimage() {
        // A forced sandbox stops the AppImage at its first web process.
        let forced = Facts {
            appimage: true,
            force: Some("1".into()),
            ..usable()
        };
        assert!(matches!(decide(&forced, never), State::Off(why) if why.contains("is removed")));
        assert!(drops_force(&forced));
        // Nothing to remove when nobody forced it.
        let unforced = Facts {
            force: None,
            ..forced.clone()
        };
        assert!(!drops_force(&unforced));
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
    }
}

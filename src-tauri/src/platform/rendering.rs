//! The WebKit rendering workaround for a blank window on some GPUs and drivers (T-INV-72, STAB-11, D-199, D-279).
//!
//! WebKitGTK (2.42 and newer) shares the pages' rendered frames between its web process and Kodare's window as GPU
//! buffers (DMA-BUF). Some drivers cannot (older NVIDIA proprietary drivers, some virtual machines): the window then
//! stays blank or garbled. WebKit's own switch, `WEBKIT_DISABLE_DMABUF_RENDERER=1`, makes it hand the frames over in
//! shared memory instead, which works everywhere at some cost in speed. WebKit reads it once, when Kodare's first web
//! view starts, so it cannot be a live setting: Kodare sets it in its own process at the start of `run()`, before any
//! thread and before the first web view, when the user asked for it — `rendering.safe` in the global settings, or
//! `kodare --safe-rendering` for one start. Nothing is detected and nothing is changed by itself (D-199): no report has
//! needed it yet.
//!
//! A value the user set in the environment is left as it is, either way. Kodare's terminals and the programs it starts
//! do not inherit the variable Kodare set (`child_env::current`), so a WebKit app started from a Kodare terminal keeps
//! its own rendering. "Copy diagnostics" names what is in force (`describe`).

use std::ffi::OsString;
use std::path::Path;
use std::sync::OnceLock;

/// WebKit's switch: set (to anything but "0"), its web views hand frames over in shared memory, not as GPU buffers.
pub use super::webkit_vars::DISABLE_DMABUF as DMABUF;
/// The command-line switch (`kodare --help`).
pub const SWITCH: &str = "--safe-rendering";
/// The other WebKit rendering variables "Copy diagnostics" names when the environment sets them (never set by Kodare).
const REPORTED: &[&str] = &[
    "WEBKIT_DISABLE_COMPOSITING_MODE",
    "WEBKIT_SKIA_ENABLE_CPU_RENDERING",
    "LIBGL_ALWAYS_SOFTWARE",
    "GDK_BACKEND",
];

/// Who asked for safe rendering.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Asked {
    /// `rendering.safe` in the global settings.
    Setting,
    /// `kodare --safe-rendering`.
    CommandLine,
}

/// What Kodare found and did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum State {
    /// WebKit's default rendering: nobody asked.
    Default,
    /// Kodare set `WEBKIT_DISABLE_DMABUF_RENDERER=1` in its own environment.
    Safe(Asked),
    /// The environment already sets the variable (its value): left as it is.
    External(OsString),
}

impl State {
    /// One line for "Copy diagnostics".
    pub fn describe(&self) -> String {
        match self {
            State::Default => "default (GPU buffers)".into(),
            State::Safe(Asked::Setting) => {
                format!("safe ({DMABUF}=1, from the setting rendering.safe)")
            }
            State::Safe(Asked::CommandLine) => format!("safe ({DMABUF}=1, from {SWITCH})"),
            State::External(v) => {
                format!(
                    "as the environment sets it ({DMABUF}={})",
                    v.to_string_lossy()
                )
            }
        }
    }
}

/// Whether `args` (`args[0]` is the program) ask for safe rendering: [`SWITCH`] before any `--`.
pub fn switch_given<S: AsRef<std::ffi::OsStr>>(args: &[S]) -> bool {
    args.iter()
        .skip(1)
        .map(AsRef::as_ref)
        .take_while(|a| *a != "--")
        .any(|a| a == SWITCH)
}

/// The decision: the environment's own value wins; then the command line, then the setting.
pub fn decide(env: Option<OsString>, switch: bool, setting: bool) -> State {
    match env {
        Some(v) if !v.is_empty() => State::External(v),
        _ if switch => State::Safe(Asked::CommandLine),
        _ if setting => State::Safe(Asked::Setting),
        _ => State::Default,
    }
}

/// `rendering.safe` in the global settings file of `config_dir` (false without one, or when it cannot be read).
pub fn setting(config_dir: Option<&Path>) -> bool {
    let Some(dir) = config_dir else {
        return false;
    };
    // The notices are said when Settings or the page reads the file; not here, before there is a window.
    let mut notices = Vec::new();
    kodare_core::settings::load_global(
        &kodare_core::settings::global_settings_path(dir),
        &mut notices,
    )
    .rendering
    .safe
}

static STATE: OnceLock<State> = OnceLock::new();

/// Decides once and, for safe rendering, sets `WEBKIT_DISABLE_DMABUF_RENDERER=1` in this process. Call at the start
/// of `run()`, before any thread and before the first web view.
pub fn enable() -> &'static State {
    STATE.get_or_init(|| {
        let args: Vec<OsString> = std::env::args_os().collect();
        let switch = switch_given(&args);
        let env = std::env::var_os(DMABUF);
        // The settings file is read only when it can matter.
        let setting = env.as_ref().is_none_or(|v| v.is_empty())
            && !switch
            && setting(crate::paths::config_dir().as_deref());
        let state = decide(env, switch, setting);
        if let State::Safe(_) = state {
            std::env::set_var(DMABUF, "1");
        }
        state
    })
}

/// The state [`enable`] reached (`None` before it ran: tests, the headless helpers).
pub fn state() -> Option<&'static State> {
    STATE.get()
}

/// Whether `WEBKIT_DISABLE_DMABUF_RENDERER` in this process is Kodare's: then children do not inherit it.
pub fn set_by_kodare() -> bool {
    matches!(state(), Some(State::Safe(_)))
}

/// The line "Copy diagnostics" shows: what [`enable`] did, and the other rendering variables the environment sets.
pub fn report_line() -> String {
    // macOS (TASK-000122): WKWebView, the system's WebKit, reads none of WebKitGTK's switches.
    if cfg!(target_os = "macos") {
        return "the system's WKWebView (WebKitGTK's rendering switches do not apply)".into();
    }
    let base = state()
        .map(State::describe)
        .unwrap_or_else(|| "not decided".into());
    let others: Vec<String> = REPORTED
        .iter()
        .filter_map(|k| {
            std::env::var_os(k)
                .filter(|v| !v.is_empty())
                .map(|v| format!("{k}={}", v.to_string_lossy()))
        })
        .collect();
    if others.is_empty() {
        base
    } else {
        format!("{base}; {}", others.join(", "))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nobody_asked_keeps_webkits_default() {
        assert_eq!(decide(None, false, false), State::Default);
        assert_eq!(decide(Some("".into()), false, false), State::Default);
        assert_eq!(
            State::Default.describe(),
            "default (GPU buffers)".to_owned()
        );
    }

    #[test]
    fn the_switch_or_the_setting_turns_it_on() {
        assert_eq!(decide(None, true, false), State::Safe(Asked::CommandLine));
        assert_eq!(decide(None, false, true), State::Safe(Asked::Setting));
        assert_eq!(decide(None, true, true), State::Safe(Asked::CommandLine));
        assert_eq!(
            State::Safe(Asked::Setting).describe(),
            "safe (WEBKIT_DISABLE_DMABUF_RENDERER=1, from the setting rendering.safe)"
        );
        assert_eq!(
            State::Safe(Asked::CommandLine).describe(),
            "safe (WEBKIT_DISABLE_DMABUF_RENDERER=1, from --safe-rendering)"
        );
    }

    #[test]
    fn the_users_own_variable_wins() {
        for (switch, setting) in [(false, false), (true, false), (false, true)] {
            assert_eq!(
                decide(Some("0".into()), switch, setting),
                State::External("0".into())
            );
        }
        assert_eq!(
            State::External("1".into()).describe(),
            "as the environment sets it (WEBKIT_DISABLE_DMABUF_RENDERER=1)"
        );
    }

    #[test]
    fn the_switch_counts_only_before_the_end_of_options() {
        assert!(switch_given(&["kodare", "--safe-rendering"]));
        assert!(switch_given(&["kodare", "/p", "--safe-rendering", "/q"]));
        assert!(!switch_given(&["kodare"]));
        assert!(
            !switch_given(&["--safe-rendering"]),
            "args[0] is the program"
        );
        assert!(!switch_given(&["kodare", "--", "--safe-rendering"]));
        assert!(!switch_given(&["kodare", "--safe-renderin"]));
    }

    #[test]
    fn the_setting_is_read_from_the_global_file() {
        let t = tempfile::tempdir().unwrap();
        assert!(!setting(None));
        assert!(!setting(Some(t.path())), "no file: off");
        std::fs::write(
            t.path().join("settings.json"),
            r#"{ "rendering": { "safe": true } }"#,
        )
        .unwrap();
        assert!(setting(Some(t.path())));
        // A fresh folder: an edit that breaks a value keeps the file's last good one (F-T-M4-05-01).
        let bad = tempfile::tempdir().unwrap();
        std::fs::write(
            bad.path().join("settings.json"),
            r#"{ "rendering": { "safe": "yes" } }"#,
        )
        .unwrap();
        assert!(!setting(Some(bad.path())), "a wrong type: off");
    }
}

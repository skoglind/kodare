//! The workaround for a blank or garbled window on some GPU drivers: WebKit's own switch, which
//! hands frames over in shared memory instead of as GPU buffers. Only at the user's wish, and
//! WebKit reads it once, at the first web view, so it cannot be a live setting. A value the user
//! set in the environment is left as it is, and Kodare's terminals and programs do not inherit the
//! one Kodare set.

use std::ffi::OsString;
use std::path::Path;
use std::sync::OnceLock;

/// Set to anything but "0", WebKit hands frames over in shared memory.
pub const DMABUF: &str = "WEBKIT_DISABLE_DMABUF_RENDERER";
pub const SWITCH: &str = "--safe-rendering";
/// Named by "Copy diagnostics" when set; never set by Kodare.
const REPORTED: &[&str] = &[
    "WEBKIT_DISABLE_COMPOSITING_MODE",
    "WEBKIT_SKIA_ENABLE_CPU_RENDERING",
    "LIBGL_ALWAYS_SOFTWARE",
    "GDK_BACKEND",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Asked {
    /// `rendering.safe` in the global settings.
    Setting,
    CommandLine,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum State {
    /// Nobody asked: WebKit's default.
    Default,
    /// Kodare set the variable in its own environment.
    Safe(Asked),
    /// The environment's own value, left as it is.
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

pub fn switch_given<S: AsRef<std::ffi::OsStr>>(args: &[S]) -> bool {
    kodare_core::cli::has_switch(args, SWITCH)
}

/// The environment's own value wins, then the command line, then the setting.
pub fn decide(env: Option<OsString>, switch: bool, setting: bool) -> State {
    match env {
        Some(v) if !v.is_empty() => State::External(v),
        _ if switch => State::Safe(Asked::CommandLine),
        _ if setting => State::Safe(Asked::Setting),
        _ => State::Default,
    }
}

/// False without a settings file, or when it cannot be read.
pub fn setting(config_dir: Option<&Path>) -> bool {
    let Some(dir) = config_dir else {
        return false;
    };
    // The notices are said when the page reads the file; there is no window yet.
    let mut notices = Vec::new();
    kodare_core::settings::load_global(
        &kodare_core::settings::global_settings_path(dir),
        &mut notices,
    )
    .rendering
    .safe
}

static STATE: OnceLock<State> = OnceLock::new();

/// Call at the start of `run()`, before any thread and before the first web view.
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
            kodare_core::child_env::keep_from_children(DMABUF);
        }
        state
    })
}

/// `None` before [`enable`] ran: tests, the headless helpers.
pub fn state() -> Option<&'static State> {
    STATE.get()
}

/// For "Copy diagnostics".
pub fn report_line() -> String {
    // macOS: WKWebView reads none of WebKitGTK's switches.
    if cfg!(target_os = "macos") {
        return "the system's WKWebView (WebKitGTK's rendering switches do not apply)".into();
    }
    if cfg!(windows) {
        return "the system's WebView2 (WebKitGTK's rendering switches do not apply)".into();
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

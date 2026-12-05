//! Tauri commands for terminals (T-M2-03). Output and the exit travel over one [`Channel`] per session, so the exit
//! can never overtake output: raw bytes for output, a JSON `{ "exit": … }` message last. No event-listen permission
//! is needed.

use std::path::{Component, Path, PathBuf};

use serde::Serialize;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::State;

use super::claude;
use super::hooks::{hook_command, ClaudeStatus, HookFiles};
use super::manager::{Foreground, PtyManager, Role, Slot};
use super::session::{passwd_shell, ExitInfo, SessionEvent, SpawnSpec};
use crate::error::{AppError, AppResult};
use crate::project::registry::Registry;
use kodare_core::platform::os::Canonical;

/// Result of `pty_spawn`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpawnResult {
    pub session_id: String,
    /// The directory the shell started in, relative to the project root (`"."` for the root).
    pub cwd: String,
    /// Set when the requested directory could not be used and the root was used instead (AC-M2-25).
    pub notice: Option<String>,
    /// The worklog resume line Claude Code was not started with because the user does not trust the project
    /// (T-INV-30, DEC-000013 `resume_trusted`): the pane offers "Resume anyway", which types the line named from the AI
    /// workspace of that moment (`worklog_resume_line`, TASK-000106), not this one. Claude terminals only.
    pub resume_withheld: Option<String>,
}

/// The last message on a session's channel.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ExitMessage {
    pub exit: ExitInfo,
}

/// The directory a terminal starts in: `requested` (relative to `root`, from `project.json`, untrusted) when it is
/// an existing directory inside the root, else the root with a notice. `root` must be canonical.
pub fn start_dir(root: &Path, requested: Option<&str>) -> (PathBuf, Option<String>) {
    let Some(rel) = requested.filter(|r| !r.is_empty() && *r != ".") else {
        return (root.to_path_buf(), None);
    };
    let fallback = |why: &str| {
        (
            root.to_path_buf(),
            Some(format!(
                "The terminal's last directory {rel} {why}; it starts in the project root."
            )),
        )
    };
    let path = Path::new(rel);
    if rel.contains('\0')
        || path.is_absolute()
        || path.components().any(|c| c == Component::ParentDir)
    {
        return fallback("is not inside the project");
    }
    match root.join(path).canonical() {
        Ok(dir) if !dir.starts_with(root) => fallback("is not inside the project"),
        Ok(dir) if dir.is_dir() => (dir, None),
        Ok(_) => fallback("is not a directory"),
        Err(_) => fallback("no longer exists"),
    }
}

/// `dir` relative to `root` (`"."` for the root), or `None` when it is outside.
pub fn relative_to(root: &Path, dir: &Path) -> Option<String> {
    let rel = dir.strip_prefix(root).ok()?;
    Some(if rel.as_os_str().is_empty() {
        ".".into()
    } else {
        rel.to_string_lossy().into_owned()
    })
}

/// What a new session runs, from the global settings: the shell (`terminal.shell`, else the login shell — project
/// settings cannot set it) and, for the upper terminal only, Claude Code first (REQ-TERM-17/-18). Pure apart from the
/// passwd lookup, so the role wiring is unit-tested (F-M2-T-03).
pub fn spec_for(
    role: Role,
    settings: &crate::settings::EffectiveSettings,
    dir: PathBuf,
    cols: u16,
    rows: u16,
) -> (SpawnSpec, Option<String>) {
    spec_with_prompt(role, settings, dir, cols, rows, None)
}

/// [`spec_for`] with a first prompt for Claude Code (the worklog resume line, REQ-WLOG-03).
pub fn spec_with_prompt(
    role: Role,
    settings: &crate::settings::EffectiveSettings,
    dir: PathBuf,
    cols: u16,
    rows: u16,
    prompt: Option<&str>,
) -> (SpawnSpec, Option<String>) {
    let (spec, notice, _) = spec_with_hooks(role, settings, dir, cols, rows, prompt, None);
    (spec, notice)
}

/// [`spec_with_prompt`] with Kodare's hooks for Claude Code (T-HOOK-02); the flag says whether Claude Code starts
/// with them.
pub fn spec_with_hooks(
    role: Role,
    settings: &crate::settings::EffectiveSettings,
    dir: PathBuf,
    cols: u16,
    rows: u16,
    prompt: Option<&str>,
    hooks: Option<claude::Hooks<'_>>,
) -> (SpawnSpec, Option<String>, bool) {
    let shell = settings
        .terminal
        .shell
        .as_ref()
        .map(PathBuf::from)
        .unwrap_or_else(passwd_shell);
    let (mut spec, notice, hooked) = claude::session_spec_with_hooks(
        &settings.claude,
        role == Role::Claude,
        shell,
        dir,
        cols,
        rows,
        prompt,
        hooks,
    );
    // The prompt (F14-09, D-106): settings text without anything the shell expands (checked when read, and again
    // here); empty leaves the shell's own.
    let prompt = &settings.terminal.prompt;
    if !prompt.is_empty() && crate::settings::prompt_problem(prompt).is_none() {
        spec.env.push(("PS1".into(), prompt.into()));
    }
    (spec, notice, hooked)
}

/// The variable naming the project's AI workspace for `kodare-decision` (T-DEC-02, D-169).
pub const ENV_AIWS: &str = "KODARE_AIWS";

/// The variable naming the project's root (T-INV-07, BUG-06): `kodare-decision` resolves the AI workspace from it each
/// time, so a terminal started before the AI workspace moved writes into the new one, not the old.
pub const ENV_PROJECT: &str = "KODARE_PROJECT";

/// The variable holding the absolute path of the `kodare-decision` next to the running Kodare: a fallback for a
/// login profile that assigns `PATH` outright (T-INV-02, BUG-04).
pub const ENV_DECISION: &str = "KODARE_DECISION";

/// The CLI's file name, next to Kodare's own executable (RPM/.deb `/usr/bin`, the AppImage's `usr/bin`, a build's
/// target folder).
pub const DECISION_BIN: &str = "kodare-decision";

/// The variable holding the absolute path of the `kodare-task` next to the running Kodare (T-TASK-b), as
/// [`ENV_DECISION`].
pub const ENV_TASK: &str = "KODARE_TASK";

/// The task CLI's file name, next to Kodare's own executable (T-TASK-b, D-200).
pub const TASK_BIN: &str = "kodare-task";

/// What a terminal gets for `kodare-decision` (T-DEC-02, D-169), on top of its other environment: `KODARE_PROJECT=<the
/// project root>` (the CLI resolves the AI workspace from it live, BUG-06); `KODARE_AIWS=<the
/// AI workspace>` when it is usable (`aiws`: state `ok`; an inherited value is removed otherwise, so a Kodare started
/// from another Kodare's terminal never passes on the wrong folder); and, when the CLI next to the running Kodare is
/// known (`decision`), its path in `KODARE_DECISION` and `bin` — a private folder holding nothing but a link to it —
/// first on `PATH` (`path`: the inherited one). The user's own entries keep their order (T-INV-02, BUG-04: putting
/// `/usr/bin` first used to shadow `~/.local/bin`, `~/.cargo/bin` and `/usr/local/bin`). Returns (set, remove).
pub fn decision_env(
    project: Option<&Path>,
    aiws: Option<&Path>,
    decision: Option<(&Path, &Path)>,
    path: Option<std::ffi::OsString>,
) -> (
    Vec<(std::ffi::OsString, std::ffi::OsString)>,
    Vec<std::ffi::OsString>,
) {
    let mut set = Vec::new();
    let mut remove = Vec::new();
    match project.filter(|p| p.is_absolute()) {
        Some(root) => set.push((ENV_PROJECT.into(), root.as_os_str().to_owned())),
        None => remove.push(ENV_PROJECT.into()),
    }
    match aiws {
        Some(dir) => set.push((ENV_AIWS.into(), dir.as_os_str().to_owned())),
        None => remove.push(ENV_AIWS.into()),
    }
    let Some((bin, program)) = decision.filter(|(b, p)| b.is_absolute() && p.is_absolute()) else {
        remove.push(ENV_DECISION.into());
        return (set, remove);
    };
    set.push((ENV_DECISION.into(), program.as_os_str().to_owned()));
    let inherited: Vec<PathBuf> = path
        .as_deref()
        .map(|p| std::env::split_paths(p).collect())
        .unwrap_or_default();
    if inherited.first().map(PathBuf::as_path) != Some(bin) {
        let joined = std::iter::once(bin.to_path_buf())
            .chain(inherited.into_iter().filter(|p| p != bin))
            .collect::<Vec<_>>();
        // A directory with ':' in its name cannot be on PATH; the inherited PATH stays.
        if let Ok(value) = std::env::join_paths(joined) {
            set.push(("PATH".into(), value));
        }
    }
    (set, remove)
}

/// The private folder put on terminals' `PATH` (`$XDG_RUNTIME_DIR/kodare/bin`, 0700) with one entry: a link
/// `kodare-decision` → `program`, replaced atomically when it points elsewhere (from the Flatpak a script instead,
/// [`flatpak_wrapper`]). None without a usable runtime folder or when `program` does not exist (a build without the
/// CLI): the terminals then get no `PATH` change.
pub fn decision_bin_dir(runtime_dir: Option<&Path>, program: &Path) -> Option<PathBuf> {
    let runtime = runtime_dir.filter(|d| d.is_absolute())?;
    if !program.is_absolute() || !program.is_file() {
        return None;
    }
    let ours = runtime.join("kodare");
    let bin = ours.join("bin");
    crate::statusline::private_dir(&ours).ok()?;
    crate::statusline::private_dir(&bin).ok()?;
    link_into(&bin, DECISION_BIN, program).map(|_| bin)
}

/// The script `bin/<name>` the host's terminals run a CLI of the Flatpak `app_id` by (T-PUB-07d, TASK-000044): the
/// host has no `/app/bin`, so it starts the CLI in the app's sandbox, which sees the same AI workspace (the home
/// folder) and the variables the terminal passes (`KODARE_PROJECT`, `KODARE_AIWS`).
pub fn flatpak_wrapper(name: &str, app_id: &str) -> String {
    format!(
        "#!/bin/sh\n# Kodare (Flatpak): runs {name} in the app's sandbox.\nexec flatpak run --command={name} {app_id} \
         \"$@\"\n"
    )
}

/// Makes `bin/name` run `program`: a link to it, replaced atomically when it points elsewhere — from the Flatpak the
/// [`flatpak_wrapper`] script instead. The path a terminal runs it by (`program`, or the script); None when it cannot.
fn link_into(bin: &Path, name: &str, program: &Path) -> Option<PathBuf> {
    link_into_for(
        bin,
        name,
        program,
        crate::statusline_install::flatpak_app().as_deref(),
    )
}

/// [`link_into`] for the Flatpak `app_id` (None: not in a Flatpak).
pub fn link_into_for(
    bin: &Path,
    name: &str,
    program: &Path,
    app_id: Option<&str>,
) -> Option<PathBuf> {
    let link = bin.join(name);
    if let Some(app_id) = app_id {
        return write_script(&link, &flatpak_wrapper(name, app_id)).then_some(link);
    }
    #[cfg(unix)]
    {
        if std::fs::read_link(&link).ok().as_deref() == Some(program) {
            return Some(program.to_path_buf());
        }
        let temp = bin.join(format!(".{name}.{}", std::process::id()));
        let _ = std::fs::remove_file(&temp);
        if std::os::unix::fs::symlink(program, &temp).is_err() {
            return None;
        }
        if std::fs::rename(&temp, &link).is_err() {
            let _ = std::fs::remove_file(&temp);
            return None;
        }
        Some(program.to_path_buf())
    }
    #[cfg(windows)]
    link_into_windows(bin, name, program)
}

/// [`link_into_for`] on Windows (TASK-000132), where a symbolic link needs a privilege most users lack: `bin\<name>.exe`
/// is a hard link to `program` (the same file, so an upgraded Kodare's new file is linked again: its file ID differs),
/// else a copy when the folders are on different volumes. A link in use by a running CLI cannot be replaced: the old
/// one stays until the next terminal. The path a terminal runs it by: the program itself.
#[cfg(windows)]
fn link_into_windows(bin: &Path, name: &str, program: &Path) -> Option<PathBuf> {
    use kodare_core::platform::os::identity;
    let file = format!("{name}{}", std::env::consts::EXE_SUFFIX);
    let link = bin.join(&file);
    let id = identity(program)?;
    if identity(&link) == Some(id) {
        return Some(program.to_path_buf());
    }
    let temp = bin.join(format!(".{file}.{}", std::process::id()));
    let _ = std::fs::remove_file(&temp);
    let made =
        std::fs::hard_link(program, &temp).or_else(|_| std::fs::copy(program, &temp).map(|_| ()));
    if made.is_err() {
        return None;
    }
    if std::fs::rename(&temp, &link).is_err() {
        let _ = std::fs::remove_file(&temp);
        return link.is_file().then(|| program.to_path_buf());
    }
    Some(program.to_path_buf())
}

/// Makes `path` an executable file (0700) holding `text`, replaced atomically unless it already is exactly that.
fn write_script(path: &Path, text: &str) -> bool {
    use kodare_core::platform::os::OpenOptionsExt;
    use std::io::Write;
    let current = std::fs::symlink_metadata(path)
        .ok()
        .filter(|m| m.is_file())
        .and_then(|_| std::fs::read_to_string(path).ok());
    if current.as_deref() == Some(text) {
        return true;
    }
    let Some(dir) = path.parent() else {
        return false;
    };
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let temp = dir.join(format!(".{name}.{}", std::process::id()));
    let _ = std::fs::remove_file(&temp);
    let written = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o700)
        .open(&temp)
        .and_then(|mut f| f.write_all(text.as_bytes()));
    if written.is_err() || std::fs::rename(&temp, path).is_err() {
        let _ = std::fs::remove_file(&temp);
        return false;
    }
    true
}

/// Adds `kodare-task` → `program` to the private folder `bin` ([`decision_bin_dir`]) and answers the variables for it
/// (T-TASK-b): `KODARE_TASK=<program>` when the CLI exists next to Kodare and is linked, else `KODARE_TASK` removed (an
/// inherited value never names another Kodare's CLI). Returns (set, remove).
pub fn task_env(
    bin: Option<&Path>,
    program: Option<&Path>,
) -> (
    Vec<(std::ffi::OsString, std::ffi::OsString)>,
    Vec<std::ffi::OsString>,
) {
    let linked = match (bin, program) {
        (Some(bin), Some(program))
            if bin.is_absolute() && program.is_absolute() && program.is_file() =>
        {
            link_into(bin, TASK_BIN, program)
        }
        _ => None,
    };
    match linked {
        Some(program) => (
            vec![(ENV_TASK.into(), program.as_os_str().to_owned())],
            Vec::new(),
        ),
        None => (Vec::new(), vec![ENV_TASK.into()]),
    }
}

/// [`decision_env`] for the project at `root` (canonical): its AI workspace as the resolver sees it now, the CLI next
/// to this process's executable, and the `PATH` a child of this process gets.
fn decision_env_for(
    root: &Path,
    project_id: &uuid::Uuid,
) -> (
    Vec<(std::ffi::OsString, std::ffi::OsString)>,
    Vec<std::ffi::OsString>,
) {
    let ctx = crate::aiws::context(root, project_id);
    let aiws = ctx
        .base
        .filter(|_| ctx.status.state == crate::aiws::resolve::State::Ok)
        .map(|b| b.root.join(b.rel));
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf));
    let exe = |name: &str| format!("{name}{}", std::env::consts::EXE_SUFFIX);
    let program = exe_dir.as_ref().map(|d| d.join(exe(DECISION_BIN)));
    let runtime = crate::platform::runtime_dir();
    let bin = program
        .as_deref()
        .and_then(|p| decision_bin_dir(runtime.as_deref(), p));
    // From the Flatpak the terminals run the script in the private folder, not `/app/bin`'s program (T-PUB-07d).
    let program = match (&bin, crate::statusline_install::flatpak_app()) {
        (Some(bin), Some(_)) => Some(bin.join(DECISION_BIN)),
        _ => program,
    };
    let (mut set, mut remove) = decision_env(
        Some(root),
        aiws.as_deref(),
        bin.as_deref().zip(program.as_deref()),
        // Without the AppImage's entries (T-INV-12, PLAT-03).
        crate::child_env::var_os("PATH"),
    );
    // `kodare-task` in the same private folder (T-TASK-b).
    let task = exe_dir.as_ref().map(|d| d.join(exe(TASK_BIN)));
    let (task_set, task_remove) = task_env(bin.as_deref(), task.as_deref());
    set.extend(task_set);
    remove.extend(task_remove);
    (set, remove)
}

/// Settings are read for every new session; their notices are passed on (repeated per spawn, but the UI shows a
/// notice only once — F-M2-A-03). The Claude terminal gets Kodare's hooks (T-HOOK-02) when its runtime settings file
/// could be written; they are dropped (the file removed) when Claude Code is not started. `install`: the user chose
/// Claude Code in the upper pane's "Choose AI tool" (T-INV-11, D-023 amended); only then may the launcher run the
/// installer when it is missing, and only while `claude.autoInstall` allows Kodare's installer at all. The last item is
/// the resume line withheld in a project the user does not trust ([`crate::worklog::Resume::withheld`]), only when
/// Claude Code is started. `first_prompt`: the user's "Start Claude Code with this line" (the initialization,
/// REQ-INIT-05, TASK-000073): Claude Code starts with it instead of the resume line, also with auto-start off.
pub(super) fn session_spec(
    role: Role,
    (root, project_id): (&Path, &uuid::Uuid),
    dir: PathBuf,
    (cols, rows): (u16, u16),
    session_id: &str,
    install: bool,
    first_prompt: Option<&str>,
) -> (SpawnSpec, Option<String>, Option<HookFiles>, Option<String>) {
    let mut loaded = crate::settings::load(crate::paths::config_dir().as_deref(), None);
    loaded.settings.claude.auto_install &= install;
    let first_prompt = first_prompt.filter(|_| role == Role::Claude);
    if first_prompt.is_some() {
        loaded.settings.claude.auto_start = true;
    }
    // The worklog resume line (REQ-WLOG-03) through the AI workspace's resolver and write gate (T-M5-06, H9), naming
    // the worklog as seen from the start directory (STAB-17); why there is none is said with the other notices.
    let resume = if let Some(line) = first_prompt {
        crate::worklog::Resume {
            prompt: Some(line.to_owned()),
            ..crate::worklog::Resume::default()
        }
    } else if role == Role::Claude {
        let start = dir.strip_prefix(root).unwrap_or(Path::new(""));
        crate::worklog::resume_prompt(root, project_id, start)
    } else {
        crate::worklog::Resume::default()
    };
    let hooks = (role == Role::Claude)
        .then(|| {
            let runtime = crate::platform::runtime_dir();
            let exe = std::env::current_exe().ok()?;
            HookFiles::prepare(runtime.as_deref(), session_id, &hook_command(&exe))
        })
        .flatten();
    let (mut spec, notice, hooked) = spec_with_hooks(
        role,
        &loaded.settings,
        dir,
        cols,
        rows,
        resume.prompt.as_deref(),
        hooks.as_ref().map(|h| claude::Hooks {
            settings: h.settings_path(),
            pty_id: session_id,
        }),
    );
    // Claude Code is started (a launch command, which comes without a notice) only with auto-start on.
    let starts_claude =
        role == Role::Claude && loaded.settings.claude.auto_start && notice.is_none();
    let (set, remove) = decision_env_for(root, project_id);
    spec.env.extend(set);
    spec.env_remove.extend(remove);
    let notices: Vec<String> = loaded
        .notices
        .into_iter()
        .chain(resume.notice)
        .chain(notice)
        .collect();
    (
        spec,
        (!notices.is_empty()).then(|| notices.join(" ")),
        hooks.filter(|_| hooked),
        resume.withheld.filter(|_| starts_claude),
    )
}

/// Starts a terminal of the open project `id`. Refused behind the terminal gate (T-INV-11, SEC-07): a folder Kodare
/// does not know and the user does not trust gets no shell until the user answers in the pane. `install`: see
/// [`session_spec`] (the upper terminal's first start after "Choose AI tool").
#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub fn pty_spawn(
    registry: State<'_, Registry>,
    manager: State<'_, PtyManager>,
    gate: State<'_, crate::terminal_gate::TerminalGate>,
    id: String,
    role: Role,
    cwd: Option<String>,
    cols: u16,
    rows: u16,
    install: Option<bool>,
    prompt: Option<String>,
    on_output: Channel<InvokeResponseBody>,
) -> AppResult<SpawnResult> {
    if let Some(line) = &prompt {
        if let Some(why) = first_prompt_problem(line) {
            return Err(AppError::Invalid(format!("the first prompt {why}")));
        }
    }
    let root = registry.root(&id)?;
    let root = root.canonical().map_err(|e| AppError::io_at(&root, e))?;
    let project_id = registry.project_id(&id)?;
    crate::terminal_gate::check(
        crate::paths::config_dir().as_deref(),
        &project_id,
        &root,
        &gate,
    )?;
    let (dir, dir_notice) = start_dir(&root, cwd.as_deref());
    let session_id = uuid::Uuid::new_v4().to_string();
    let (spec, claude_notice, hooks, resume_withheld) = session_spec(
        role,
        (&root, &project_id),
        dir.clone(),
        (cols, rows),
        &session_id,
        install == Some(true) && role == Role::Claude,
        prompt.as_deref(),
    );
    let notice = match (dir_notice, claude_notice) {
        (Some(a), Some(b)) => Some(format!("{a} {b}")),
        (a, b) => a.or(b),
    };
    let session_id =
        manager.spawn_with(session_id, &id, role, spec, channel_sink(on_output), hooks)?;
    // The project may have been closed while the shell started (F-T-M2-02-03).
    if registry.root(&id).is_err() {
        let _ = manager.kill(&session_id);
        return Err(AppError::UnknownProject);
    }
    Ok(SpawnResult {
        session_id,
        cwd: relative_to(&root, &dir).unwrap_or_else(|| ".".into()),
        notice,
        resume_withheld,
    })
}

/// A session's events onto its page's channel: raw bytes for output, `{ exit }` last.
pub(super) fn channel_sink(
    on_output: Channel<InvokeResponseBody>,
) -> impl Fn(SessionEvent) + Send + 'static {
    move |event: SessionEvent| {
        // A failed send means the page is gone; the session ends with the project or the next spawn.
        let _ = match event {
            SessionEvent::Output(bytes) => on_output.send(InvokeResponseBody::Raw(bytes)),
            SessionEvent::Exit(exit) => match serde_json::to_string(&ExitMessage { exit }) {
                Ok(json) => on_output.send(InvokeResponseBody::Json(json)),
                Err(_) => Ok(()),
            },
        };
    }
}

/// The longest first prompt (the frontend's `promptable`, D-305).
pub const MAX_FIRST_PROMPT: usize = 4000;

/// Why `line` cannot be Claude Code's first prompt, if it cannot (TASK-000073; as the frontend's `promptable`): empty,
/// longer than [`MAX_FIRST_PROMPT`], a control character, a backslash (the launcher's quoting), or a slash command or
/// shell escape (`/…`, `!…`).
pub fn first_prompt_problem(line: &str) -> Option<&'static str> {
    if line.trim().is_empty() {
        Some("is empty")
    } else if line.chars().count() > MAX_FIRST_PROMPT {
        Some("is too long")
    } else if line.chars().any(char::is_control) || line.contains('\\') {
        Some("must be one plain line")
    } else if line.starts_with(['/', '!', '-']) {
        // `-…` would reach Claude Code as an option (`$3` has no `--` before it).
        Some("must not be a command or an option")
    } else {
        None
    }
}

// `pty_write`, `pty_write_binary` and `pty_resize` are synchronous commands: they run on the main thread in the order
// they arrive, so keystrokes and the last resize of a drag are never reordered (F-T-M2-03-01). They do not block:
// writes go to the session's bounded input queue, resizing is one ioctl.

/// Largest input accepted in one write; the frontend sends larger pastes in pieces (F-T-M2-08-06).
pub const MAX_WRITE_BYTES: usize = 1024 * 1024;

pub fn check_size(len: usize) -> AppResult<()> {
    if len > MAX_WRITE_BYTES {
        return Err(AppError::Invalid(format!(
            "terminal input of {len} bytes is larger than {MAX_WRITE_BYTES} bytes per write"
        )));
    }
    Ok(())
}

#[tauri::command]
pub fn pty_write(
    manager: State<'_, PtyManager>,
    session_id: String,
    data: String,
) -> AppResult<()> {
    check_size(data.len())?;
    manager.write(&session_id, data.as_bytes())
}

/// Input that is not valid UTF-8 (xterm's binary mouse reports).
#[tauri::command]
pub fn pty_write_binary(
    manager: State<'_, PtyManager>,
    session_id: String,
    data: Vec<u8>,
) -> AppResult<()> {
    check_size(data.len())?;
    manager.write(&session_id, &data)
}

/// Kodare's own input into a Claude Code terminal (the save-status line, the Claude widget's slash commands, their
/// Enter): written only while Claude Code is the foreground program, checked atomically with the write (S-A2). The
/// user's own keystrokes use `pty_write`. Synchronous like `pty_write`, so it stays in order with the keystrokes.
#[tauri::command]
pub fn pty_write_claude(
    manager: State<'_, PtyManager>,
    session_id: String,
    data: String,
) -> AppResult<()> {
    check_size(data.len())?;
    manager.write_if_claude(&session_id, data.as_bytes())
}

#[tauri::command]
pub fn pty_resize(
    manager: State<'_, PtyManager>,
    session_id: String,
    cols: u16,
    rows: u16,
) -> AppResult<()> {
    manager.resize(&session_id, cols, rows)
}

#[tauri::command(async)]
pub fn pty_kill(manager: State<'_, PtyManager>, session_id: String) -> AppResult<()> {
    manager.kill(&session_id)
}

#[tauri::command(async)]
pub fn pty_busy(manager: State<'_, PtyManager>, session_id: String) -> AppResult<bool> {
    manager.busy(&session_id)
}

/// The frontend has written `bytes` more of a session's output (flow control, AC-M2-11).
#[tauri::command]
pub fn pty_ack(manager: State<'_, PtyManager>, session_id: String, bytes: u64) -> AppResult<()> {
    manager.ack(&session_id, bytes)
}

/// Status of one terminal for the frontend's single poller (F-M2-A-02).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionStatus {
    pub session_id: String,
    pub foreground: Foreground,
    /// The shell's directory relative to the project root; `None` when unknown or outside the root (recorded in
    /// `project.json`, REQ-TERM-11).
    pub cwd: Option<String>,
    /// The shell's directory wherever it is (absolute), for the pane's header (REQ-TERM-13: the header follows `cd`
    /// out of the project too, TASK-000131); `None` when unknown.
    pub dir: Option<String>,
    /// Claude Code's state from its hooks (T-HOOK-02), in a Claude terminal Kodare started it in with them; `None`
    /// otherwise (the frontend then keeps its rules without hooks).
    pub claude: Option<ClaudeStatus>,
}

/// Most sessions one `pty_status` call reports on.
pub const MAX_STATUS_SESSIONS: usize = 256;

/// Foreground program and directory of many terminals in one call (one IPC round trip per tick for all projects).
/// Unknown or ended sessions are left out.
#[tauri::command(async)]
pub fn pty_status(
    registry: State<'_, Registry>,
    manager: State<'_, PtyManager>,
    session_ids: Vec<String>,
) -> AppResult<Vec<SessionStatus>> {
    statuses(&registry, &manager, session_ids, None)
}

/// [`pty_status`]'s answer; with `only`, sessions of another slot are left out like unknown ones (the Documents
/// window's terminals, TASK-000100).
pub(super) fn statuses(
    registry: &Registry,
    manager: &PtyManager,
    session_ids: Vec<String>,
    only: Option<Slot>,
) -> AppResult<Vec<SessionStatus>> {
    if session_ids.len() > MAX_STATUS_SESSIONS {
        return Err(AppError::Invalid(format!(
            "at most {MAX_STATUS_SESSIONS} terminals per status request"
        )));
    }
    let mut roots: std::collections::HashMap<String, Option<PathBuf>> = Default::default();
    let mut out = Vec::with_capacity(session_ids.len());
    for session_id in session_ids {
        if only.is_some_and(|slot| manager.slot(&session_id).ok() != Some(slot)) {
            continue;
        }
        let (Ok(foreground), Ok(project)) = (
            manager.foreground(&session_id),
            manager.project_of(&session_id),
        ) else {
            continue;
        };
        let root = roots
            .entry(project.clone())
            .or_insert_with(|| {
                registry
                    .root(&project)
                    .ok()
                    .and_then(|r| r.canonical().ok())
            })
            .clone();
        let (cwd, dir) = status_dirs(root.as_deref(), manager.cwd(&session_id).ok().flatten());
        let claude = manager.claude_status(&session_id).ok().flatten();
        out.push(SessionStatus {
            session_id,
            foreground,
            cwd,
            dir,
            claude,
        });
    }
    Ok(out)
}

/// A status's two directories from the shell's `dir` (as `/proc/<pid>/cwd` names it, here or on the host): relative
/// to the canonical `root` when it is an existing directory inside it (recorded, REQ-TERM-11), and the shell's
/// folder wherever it is, for the header. A deleted folder reads as "<path> (deleted)": the header shows `<path>`.
/// The header's folder is not checked here: in a Flatpak the shell runs on the host, whose folders outside the
/// shared ones (`/etc`, `/usr`, `/run/media`, …) are not the sandbox's (TASK-000131).
pub fn status_dirs(root: Option<&Path>, dir: Option<PathBuf>) -> (Option<String>, Option<String>) {
    let Some(dir) = dir else {
        return (None, None);
    };
    let cwd = match root {
        Some(root) if dir.is_dir() => relative_to(root, &dir),
        _ => None,
    };
    let text = dir.to_string_lossy();
    let shown = match text.strip_suffix(" (deleted)") {
        Some(gone) if !dir.is_dir() => gone.to_owned(),
        _ => text.into_owned(),
    };
    (cwd, Some(shown))
}

/// The shell's current directory relative to the project root, or `None` when unknown or outside the root (only
/// directories inside the project are recorded in `project.json`).
#[tauri::command(async)]
pub fn pty_cwd(
    registry: State<'_, Registry>,
    manager: State<'_, PtyManager>,
    id: String,
    session_id: String,
) -> AppResult<Option<String>> {
    let root = registry.root(&id)?;
    let root = root.canonical().map_err(|e| AppError::io_at(&root, e))?;
    // A deleted directory reads as "<path> (deleted)"; record only directories that exist.
    Ok(manager
        .cwd(&session_id)?
        .filter(|dir| dir.is_dir())
        .and_then(|dir| relative_to(&root, &dir)))
}

#[cfg(test)]
mod status_dir_tests {
    use super::*;

    #[test]
    fn the_header_folder_follows_the_shell_out_of_the_project() {
        // TASK-000131: `cd /tmp` left the header at the project's folder (the status had only the recorded cwd).
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonical().unwrap();
        std::fs::create_dir(root.join("src")).unwrap();
        let outside = tempfile::tempdir().unwrap();
        let outside = outside.path().canonical().unwrap();
        let s = |p: &Path| p.to_string_lossy().into_owned();
        assert_eq!(
            status_dirs(Some(&root), Some(root.join("src"))),
            (Some("src".into()), Some(s(&root.join("src"))))
        );
        assert_eq!(
            status_dirs(Some(&root), Some(root.clone())),
            (Some(".".into()), Some(s(&root)))
        );
        assert_eq!(
            status_dirs(Some(&root), Some(outside.clone())),
            (None, Some(s(&outside)))
        );
        // A host folder the sandbox does not have: shown, not recorded.
        let host_only = PathBuf::from("/nonexistent-host-folder/etc");
        assert_eq!(
            status_dirs(Some(&root), Some(host_only.clone())),
            (None, Some(s(&host_only)))
        );
        assert_eq!(
            status_dirs(None, Some(outside.clone())),
            (None, Some(s(&outside)))
        );
        assert_eq!(status_dirs(Some(&root), None), (None, None));
    }

    #[test]
    fn a_deleted_folder_is_shown_by_its_name_and_not_recorded() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonical().unwrap();
        let gone = root.join("gone (deleted)");
        assert_eq!(
            status_dirs(Some(&root), Some(gone)),
            (None, Some(root.join("gone").to_string_lossy().into_owned()))
        );
        // A real folder of that name keeps it.
        let real = root.join("kept (deleted)");
        std::fs::create_dir(&real).unwrap();
        assert_eq!(
            status_dirs(Some(&root), Some(real.clone())),
            (
                Some("kept (deleted)".into()),
                Some(real.to_string_lossy().into_owned())
            )
        );
    }
}

#[cfg(test)]
mod first_prompt_tests {
    use super::*;

    #[test]
    fn only_a_plain_line_is_a_first_prompt() {
        // TASK-000073: as the frontend's `promptable`.
        assert_eq!(
            first_prompt_problem(
                "Read .kodare/prompts/workspace-init.md and follow the instructions in it."
            ),
            None
        );
        for bad in [
            "",
            "  ",
            "a\nb",
            "a\u{1b}[2J",
            "/clear",
            "!rm -rf x",
            "a\\b",
            "--dangerous",
        ] {
            assert!(first_prompt_problem(bad).is_some(), "{bad:?}");
        }
        assert!(first_prompt_problem(&"a".repeat(MAX_FIRST_PROMPT + 1)).is_some());
    }
}

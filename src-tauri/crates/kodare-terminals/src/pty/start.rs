//! The start of a terminal: its folder, environment and first line, and which Claude Code session it goes on in.

use std::ffi::OsString;
use std::path::{Component, Path, PathBuf};

use kodare_core::error::{AppError, AppResult};
use kodare_core::fs::network::is_foreign;
use kodare_core::platform::os::Canonical;
use uuid::Uuid;

use super::hooks::{hook_command, HookFiles};
use super::interrupted::{self, Choice, Interrupted};
use super::manager::{PtyManager, Role, SpawnResult};
use super::relative_to;
use super::session::{never_in_a_terminal, passwd_shell, SessionEvent, SpawnSpec};
use super::shell;
use crate::agent::prompt::prompt;
use crate::agent::Outdated;
use crate::agent::{self, state_by, AgentId, Connection, StateBy};
use crate::session_keep::Kept;
use crate::terminal_gate::{self, TerminalGate};

/// The open project a terminal is for; `root` is canonical.
#[derive(Debug, Clone, Copy)]
pub struct Project<'a> {
    /// This opening of it.
    pub id: &'a str,
    pub root: &'a Path,
    pub uuid: &'a Uuid,
}

/// What the page asks for.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Ask {
    pub role: Role,
    /// For the upper terminal.
    #[serde(default)]
    pub agent: AgentId,
    pub cwd: Option<String>,
    pub size: (u16, u16),
    /// The user chose Claude Code in "Choose AI tool".
    pub install: bool,
    pub prompt: Option<String>,
    /// About a session that was killed.
    pub choice: Option<Choice>,
}

/// The worklog's line for the root, the project and the start folder, relative to the root.
pub type Worklog<'a> = &'a dyn Fn(&Path, &Uuid, &Path) -> Resume;

/// The variables a terminal starts with, when they are not this process's own.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Environment(Vec<(OsString, OsString)>);

impl Environment {
    /// What a terminal of this process's own would get before its additions.
    pub fn own() -> Self {
        let mut vars: Vec<(OsString, OsString)> = std::env::vars_os().collect();
        for (name, value) in crate::child_env::current() {
            vars.retain(|(k, _)| *k != name);
            vars.extend(value.map(|v| (name, v)));
        }
        Self::new(vars)
    }

    /// Without what must reach no terminal: the names of another one, and of a Claude Code session around Kodare.
    pub fn new(mut vars: Vec<(OsString, OsString)>) -> Self {
        let never = never_in_a_terminal(vars.clone());
        vars.retain(|(k, _)| !never.contains(k));
        Environment(vars)
    }

    pub fn vars(&self) -> &[(OsString, OsString)] {
        &self.0
    }

    fn var(&self, name: &str) -> Option<OsString> {
        let found = self.0.iter().find(|(k, _)| k == name);
        found.map(|(_, v)| v.clone())
    }

    /// `spec` with these in place of this process's; what it adds and removes itself stays.
    fn put(&self, spec: &mut SpawnSpec) {
        let mut env = self.0.clone();
        env.retain(|(k, _)| !spec.env_remove.contains(k));
        env.append(&mut spec.env);
        spec.env = env;
        spec.env_remove.extend(std::env::vars_os().map(|(k, _)| k));
    }
}

/// What only the app knows.
#[derive(Clone, Copy)]
pub struct App<'a> {
    pub worklog: Worklog<'a>,
    /// The window's, in the service. None: this process's own.
    pub environment: Option<&'a Environment>,
    /// The project is still open.
    pub open: &'a dyn Fn() -> bool,
}

/// The first prompt, or a notice when there is none although there would be one.
#[derive(Debug, Clone, PartialEq, Eq, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Resume {
    pub prompt: Option<String>,
    pub notice: Option<String>,
    /// Not sent because the user does not trust the project; "Read the worklog" types it.
    pub withheld: Option<String>,
}

/// What the Claude terminal starts with.
#[derive(Debug, Clone, Copy, PartialEq)]
enum First<'a> {
    /// Claude Code with the worklog resume line.
    Resume,
    /// Claude Code with the user's "Start Claude Code with this line".
    Line(&'a str),
    /// Claude Code in the session that Kodare closed, or that was killed.
    GoOn(&'a Kept),
    /// Only the shell, while the user is asked.
    Shell,
}

impl<'a> First<'a> {
    /// `line`: the user's own; `last`: the project's session to go on in, and `choice` what the user answered about a
    /// killed one. One that Kodare closed is gone on in without asking.
    fn of(
        line: Option<&'a str>,
        choice: Option<Choice>,
        last: Option<&'a Kept>,
    ) -> AppResult<Self> {
        Ok(match (line, choice, last) {
            (Some(line), ..) => First::Line(line),
            (None, Some(Choice::GoOn), Some(kept)) => First::GoOn(kept),
            (None, Some(Choice::GoOn), None) => {
                return Err(AppError::Unavailable(
                    "The interrupted session is no longer there".into(),
                ))
            }
            (None, None, Some(kept)) if kept.closed => First::GoOn(kept),
            (None, None, Some(_)) => First::Shell,
            (None, ..) => First::Resume,
        })
    }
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

/// What a new session runs: the login shell and, for the upper terminal only, the agent first, with a first prompt
/// and Kodare's hooks; `trusted`: the project; the flag says whether Claude Code starts with them.
pub fn spec_with_hooks(
    (role, agent, trusted): (Role, AgentId, bool),
    settings: &kodare_core::settings::EffectiveSettings,
    dir: PathBuf,
    cols: u16,
    rows: u16,
    prompt: Option<&str>,
    hooks: Option<agent::Hooks<'_>>,
) -> (SpawnSpec, Option<String>, bool) {
    let start = shell::Start {
        shell: passwd_shell(),
        dir,
        cols,
        rows,
    };
    let (mut spec, notice, hooked) = match role {
        Role::Claude => {
            agent::session_spec((agent, trusted), &settings.claude, start, prompt, hooks)
        }
        Role::Personal => (
            SpawnSpec::login_shell(start.shell, start.dir, cols, rows),
            None,
            false,
        ),
    };
    spec.env
        .push(("PS1".into(), kodare_core::settings::DEFAULT_PROMPT.into()));
    (spec, notice, hooked)
}

pub use kodare_core::cli::locate::{ENV_AIWS, ENV_PROJECT};

/// The path of the `kodare-decision` next to the running Kodare: a fallback for a login profile that assigns `PATH`
/// outright.
pub const ENV_DECISION: &str = "KODARE_DECISION";

pub const DECISION_BIN: &str = "kodare-decision";

/// As [`ENV_DECISION`], for `kodare-task`.
pub const ENV_TASK: &str = "KODARE_TASK";

pub const TASK_BIN: &str = "kodare-task";

/// What a terminal gets for `kodare-decision`, as (set, remove): the project's root, from which the CLI finds the AI
/// workspace; `aiws` when it is usable, else an inherited value is removed, so a Kodare started from another Kodare's
/// terminal never passes on the wrong folder; and the CLI's path. `bin`, a private folder with nothing but the link,
/// goes first on `PATH`: `/usr/bin` there would shadow the user's own `~/.local/bin`.
pub fn decision_env(
    project: Option<&Path>,
    aiws: Option<&Path>,
    decision: Option<(&Path, &Path)>,
    path: Option<OsString>,
) -> (Vec<(OsString, OsString)>, Vec<OsString>) {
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

/// The private folder put on terminals' `PATH` (`$XDG_RUNTIME_DIR/kodare/bin`, 0700), with a link to `program`. None
/// without a runtime folder or `program`: `PATH` then stays.
pub fn decision_bin_dir(runtime_dir: Option<&Path>, program: &Path) -> Option<PathBuf> {
    let runtime = runtime_dir.filter(|d| d.is_absolute())?;
    if !program.is_absolute() || !program.is_file() {
        return None;
    }
    let ours = runtime.join("kodare");
    let bin = ours.join("bin");
    crate::private_file::private_dir(&ours).ok()?;
    crate::private_file::private_dir(&bin).ok()?;
    link_into(&bin, DECISION_BIN, program).map(|_| bin)
}

/// A temporary-name suffix no other call in any process shares (two terminals start at once).
fn unique_suffix() -> String {
    static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let n = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    format!("{}.{n}", std::process::id())
}

/// Links `bin/name` to `program`, replaced atomically when it points elsewhere. The path a terminal runs it by.
fn link_into(bin: &Path, name: &str, program: &Path) -> Option<PathBuf> {
    #[cfg(unix)]
    {
        let link = bin.join(name);
        if std::fs::read_link(&link).ok().as_deref() == Some(program) {
            return Some(program.to_path_buf());
        }
        let temp = bin.join(format!(".{name}.{}", unique_suffix()));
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

/// A symbolic link needs a privilege most users lack: a hard link, or a copy across volumes. One in use by a running
/// CLI cannot be replaced: the old one stays until the next terminal.
#[cfg(windows)]
fn link_into_windows(bin: &Path, name: &str, program: &Path) -> Option<PathBuf> {
    use kodare_core::platform::os::identity;
    let file = format!("{name}{}", std::env::consts::EXE_SUFFIX);
    let link = bin.join(&file);
    let id = identity(program)?;
    if identity(&link) == Some(id) {
        return Some(program.to_path_buf());
    }
    let temp = bin.join(format!(".{file}.{}", unique_suffix()));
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

/// Adds `kodare-task` to `bin` ([`decision_bin_dir`]); its variables as (set, remove). An inherited value never names
/// another Kodare's CLI.
pub fn task_env(
    bin: Option<&Path>,
    program: Option<&Path>,
) -> (Vec<(OsString, OsString)>, Vec<OsString>) {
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

/// [`decision_env`] for the project at `root` (canonical), whose AI workspace is resolved anew.
fn decision_env_for(
    root: &Path,
    project_id: &Uuid,
    path: Option<OsString>,
) -> (Vec<(OsString, OsString)>, Vec<OsString>) {
    let ctx = kodare_core::aiws::context(root, project_id);
    let aiws = ctx
        .base
        .filter(|_| ctx.status.state == kodare_core::aiws::resolve::State::Ok)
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
    let (mut set, mut remove) = decision_env(
        Some(root),
        aiws.as_deref(),
        bin.as_deref().zip(program.as_deref()),
        path,
    );
    let task = exe_dir.as_ref().map(|d| d.join(exe(TASK_BIN)));
    let (task_set, task_remove) = task_env(bin.as_deref(), task.as_deref());
    set.extend(task_set);
    remove.extend(task_remove);
    (set, remove)
}

/// What a terminal starts with.
struct Prepared {
    spec: SpawnSpec,
    notice: Option<String>,
    hooks: Option<HookFiles>,
    /// The resume line of a project the user does not trust, and the Claude Code that is too old for the hooks: both only when
    /// it is started.
    withheld: Option<String>,
    outdated: Option<Outdated>,
    /// To the agent, and the first prompt to give over it.
    connection: Option<Connection>,
    prompt: Option<String>,
}

/// `install`: the user chose Claude Code in "Choose AI tool"; only then may the launcher install it, and only while
/// `claude.autoInstall` allows it. An earlier session is gone on in with the hooks only, else a new one starts. `place` is
/// told the process id of a server that the agent gets.
fn session_spec(
    project: Project<'_>,
    ask: &Ask,
    dir: PathBuf,
    session_id: &str,
    first: First<'_>,
    app: App<'_>,
    place: impl FnOnce(u32),
) -> Prepared {
    let Project {
        root,
        uuid: project_id,
        ..
    } = project;
    let (cols, rows) = ask.size;
    let config = kodare_core::paths::config_dir();
    let mut loaded = kodare_core::settings::load(config.as_deref(), None);
    loaded.settings.claude.auto_install &= ask.install && ask.role == Role::Claude;
    let role = match first {
        First::Shell => Role::Personal,
        _ => ask.role,
    };
    // A session that goes on is told what it needs by its hooks instead, and nothing in a project that is not
    // trusted.
    let trusted = kodare_core::project_trust::is_trusted(config.as_deref(), project_id, root);
    let line = |line: &str| Resume {
        prompt: Some(line.to_owned()),
        ..Resume::default()
    };
    let start = dir.strip_prefix(root).unwrap_or(Path::new(""));
    // The hooks, and with them a session to go on in.
    let takes_hooks = role == Role::Claude && agent::takes_hooks(ask.agent);
    let outdated = takes_hooks
        .then(|| agent::outdated(ask.agent, agent::cli::version(ask.agent)))
        .flatten();
    let mut hooks = (takes_hooks && outdated.is_none())
        .then(|| {
            let runtime = crate::platform::runtime_dir();
            let exe = std::env::current_exe().ok()?;
            let registered = agent::registered(ask.agent, &hook_command(&exe));
            HookFiles::prepare_with(runtime.as_deref(), session_id, &registered)
        })
        .flatten();
    let path = match app.environment {
        Some(environment) => environment.var("PATH"),
        // Without the AppImage's entries.
        None => crate::child_env::var_os("PATH"),
    };
    let (set, remove) = decision_env_for(root, project_id, path);
    let dress = |spec: &mut SpawnSpec| {
        spec.env.extend(set.iter().cloned());
        spec.env_remove.extend(remove.iter().cloned());
        if let Some(environment) = app.environment {
            environment.put(spec);
        }
    };
    let connects = role == Role::Claude && state_by(ask.agent) == Some(StateBy::Connection);
    let connected = connects.then(|| {
        let start = shell::Start {
            shell: passwd_shell(),
            dir: dir.clone(),
            cols,
            rows,
        };
        // The agent's commands run in its server's environment.
        let mut spec = agent::server_spec(trusted, start);
        dress(&mut spec);
        let last = match first {
            First::GoOn(kept) => Some(kept),
            _ => None,
        };
        Connection::start(spec, trusted, last, place)
    });
    let (mut connection, about) = match connected {
        Some(Ok((connection, notice))) => (Some(connection), notice),
        Some(Err(notice)) => (None, notice),
        None => (None, None),
    };
    let goes_on = connection.as_ref().is_some_and(Connection::goes_on);
    let first = match first {
        First::GoOn(_) if hooks.is_none() && !goes_on => First::Resume,
        first => first,
    };
    let last = match first {
        First::GoOn(kept) => Some(kept),
        _ => None,
    };
    let takes_prompt =
        connection.is_some() || agent::program(ask.agent).is_some_and(|p| p.prompt.is_some());
    let from_worklog = || (app.worklog)(root, project_id, start);
    let resume = match first {
        _ if role != Role::Claude => Resume::default(),
        First::Line(_) if !takes_prompt => Resume {
            notice: Some(format!(
                "The line is not given to {}: it could go to another model than the one you chose. Type it yourself.",
                ask.agent.name()
            )),
            ..Resume::default()
        },
        First::Line(text) => line(text),
        First::Resume if !takes_prompt => Resume::default(),
        First::Resume => from_worklog(),
        First::GoOn(kept) if trusted && kept.working && !kept.closed => line(interrupted::GO_ON),
        First::GoOn(_) | First::Shell => Resume::default(),
    };
    let otherwise = last.and_then(|_| from_worklog().prompt);
    if hooks.is_some() || connection.is_some() {
        if let Some(folder) = interrupted::folder(crate::xdg::state_dir().as_deref()) {
            let dir = relative_to(root, &dir).unwrap_or_else(|| ".".into());
            let kept = match last {
                Some(old) => old.go_on(&dir),
                None => Kept {
                    agent: ask.agent,
                    ..Kept::new(&project_id.to_string(), root, &dir)
                },
            };
            let path = folder.join(format!("{session_id}.json"));
            if let Some(hooks) = &mut hooks {
                hooks.keep(path, &kept);
            } else if let Some(connection) = &mut connection {
                connection.keep(path, &kept);
            }
        }
        if let Some(old) = last.filter(|old| trusted && interrupted::has_news(old)) {
            let aiws = kodare_core::aiws::context(root, project_id)
                .status
                .canonical;
            let task = kodare_core::tasks::task_in_progress(&aiws);
            let line = interrupted::state_line(old, task.as_ref());
            let told = match (&hooks, &connection) {
                (Some(hooks), _) => hooks.tell_at_start(line),
                (None, Some(connection)) => connection.tell_at_start(&line),
                (None, None) => Ok(()),
            };
            if let Err(e) = told {
                crate::diag_warn!("claude", "kodare: the resumed session is not told: {e}");
            }
        }
    }
    let (mut spec, notice, hooked) = spec_with_hooks(
        (role, ask.agent, trusted),
        &loaded.settings,
        dir,
        cols,
        rows,
        resume.prompt.as_deref(),
        hooks.as_ref().map(|h| agent::Hooks {
            settings: h.settings_path(),
            pty_id: session_id,
            resume: last
                .and_then(|k| k.session.as_deref())
                .map(|session| agent::GoOn {
                    session,
                    began: h.began(),
                    otherwise: otherwise.as_deref(),
                }),
        }),
    );
    if !hooked {
        if let Some(hooks) = &hooks {
            hooks.ended();
        }
    }
    // Also while there is only a shell, until the user has chosen.
    if ask.role == Role::Claude {
        spec.agent = ask.agent;
    }
    // Claude Code is started by a launch command, which comes without a notice.
    let starts_claude = role == Role::Claude && notice.is_none();
    if let Some(connection) = &connection {
        spec = connection.show_in(spec);
    }
    dress(&mut spec);
    let notices: Vec<String> = loaded
        .notices
        .into_iter()
        .chain(resume.notice)
        .chain(notice)
        .chain(about)
        .collect();
    Prepared {
        spec,
        notice: (!notices.is_empty()).then(|| notices.join(" ")),
        hooks: hooks.filter(|_| hooked),
        // One that Kodare never types to can be told nothing before its first prompt, but over a connection.
        withheld: resume
            .withheld
            .filter(|_| starts_claude && (connection.is_some() || prompt(ask.agent).is_some())),
        outdated: outdated.filter(|_| starts_claude),
        prompt: resume.prompt.filter(|_| connection.is_some()),
        connection,
    }
}

/// The folder the terminal will start in, as far as is known before it does: for the worklog's line, which another process
/// makes.
pub fn folder(project: Project<'_>, ask: &Ask) -> PathBuf {
    let kept = kept_session(project, ask)
        .map(|(_, kept)| kept)
        .filter(|kept| goes_on(ask.choice, kept));
    let cwd = kept.map(|k| k.dir).or_else(|| ask.cwd.clone());
    start_dir(project.root, cwd.as_deref()).0
}

/// The session the project's Claude terminal was in, unless a line of its own starts another.
fn kept_session(project: Project<'_>, ask: &Ask) -> Option<(PathBuf, Kept)> {
    if ask.role != Role::Claude || ask.prompt.is_some() {
        return None;
    }
    let folder = interrupted::folder(crate::xdg::state_dir().as_deref())?;
    interrupted::find(
        &folder,
        &project.uuid.to_string(),
        project.root,
        Some(ask.agent),
    )
}

/// The agent to start: `chosen`, but to go on in an interrupted session the one it belongs to, as the user may have chosen
/// another since. That is the agent of the terminal that offers it, `offered_in`; without one, that of the last session.
/// `sessions`: [`interrupted::folder`].
pub fn agent_for(
    chosen: AgentId,
    choice: Option<Choice>,
    offered_in: Option<AgentId>,
    sessions: Option<&Path>,
    project: Project<'_>,
) -> AgentId {
    if choice != Some(Choice::GoOn) {
        return chosen;
    }
    let last = || {
        let key = project.uuid.to_string();
        let (_, kept) = interrupted::find(sessions?, &key, project.root, None)?;
        Some(kept.agent)
    };
    offered_in.or_else(last).unwrap_or(chosen)
}

/// Whether the terminal goes on in the kept session, without a question.
fn goes_on(choice: Option<Choice>, kept: &Kept) -> bool {
    match choice {
        Some(choice) => choice == Choice::GoOn,
        None => kept.closed,
    }
}

/// The session was taken and could not be gone on in: it waits for the next start.
fn put_back(path: &Path, session: &Kept) {
    if let Err(e) = crate::session_keep::write(path, session) {
        crate::diag_warn!("claude", "kodare: the session to go on in is not kept: {e}");
    }
}

/// Refused in a folder Kodare does not know and the user does not trust. Claude Code goes on in the project's last
/// session when Kodare closed it (`resumed`). After a kill the Claude terminal starts with a shell and `interrupted`,
/// until [`Ask::choice`] says whether to go on in that session or to start as usual.
pub fn start(
    manager: &PtyManager,
    gate: &TerminalGate,
    project: Project<'_>,
    ask: Ask,
    app: App<'_>,
    on_event: impl Fn(SessionEvent) + Send + 'static,
) -> AppResult<SpawnResult> {
    if let Some(line) = &ask.prompt {
        if let Some(why) = first_prompt_problem(line) {
            return Err(AppError::Invalid(format!("the first prompt {why}")));
        }
    }
    if ask.agent == AgentId::Unknown {
        return Err(AppError::Invalid(format!(
            "{} cannot be started",
            ask.agent.name()
        )));
    }
    let Project { id, root, uuid } = project;
    terminal_gate::check(
        kodare_core::paths::config_dir().as_deref(),
        uuid,
        root,
        gate,
    )?;
    let sessions = interrupted::folder(crate::xdg::state_dir().as_deref())
        .filter(|_| ask.role == Role::Claude);
    let key = uuid.to_string();
    let last = kept_session(project, &ask)
        .filter(|(path, kept)| !goes_on(ask.choice, kept) || interrupted::take(path));
    let first = First::of(
        ask.prompt.as_deref(),
        ask.choice,
        last.as_ref().map(|(_, kept)| kept),
    )?;
    // Where it was started: Claude Code finds a session by its folder.
    let cwd = match first {
        First::GoOn(kept) => Some(kept.dir.clone()),
        _ => ask.cwd.clone(),
    };
    let (dir, dir_notice) = start_dir(root, cwd.as_deref());
    let session_id = uuid::Uuid::new_v4().to_string();
    let place = |pid| manager.place_beside(&session_id, id, ask.role, pid);
    let Prepared {
        spec,
        notice: claude_notice,
        hooks,
        withheld: resume_withheld,
        outdated,
        connection,
        prompt,
    } = session_spec(project, &ask, dir.clone(), &session_id, first, app, place);
    // The terminal's: a lower one has not the project's.
    let agent = spec.agent;
    let goes_on = connection.as_ref().map(Connection::goes_on);
    let kept = match &connection {
        Some(connection) => connection.kept(),
        None => hooks.as_ref().and_then(HookFiles::kept),
    };
    let kept = kept.map(Path::to_path_buf);
    let session_id = manager
        .spawn_connected(session_id, id, ask.role, spec, on_event, hooks, connection)
        .inspect_err(|_| {
            if let Some(path) = &kept {
                let _ = std::fs::remove_file(path);
            }
            if let (First::GoOn(old), Some((path, _))) = (first, &last) {
                put_back(path, old);
            }
        })?;
    if let (First::GoOn(old), Some((path, _)), None) = (first, &last, &kept) {
        put_back(path, old);
    }
    // Claude Code runs again: the earlier session is gone on with, or not wanted.
    if let Some(folder) = sessions.filter(|_| kept.is_some() || ask.choice == Some(Choice::Fresh)) {
        interrupted::forget(&folder, &key, root, ask.agent);
    }
    // The project may have been closed while the shell started.
    if !(app.open)() {
        let _ = manager.kill(&session_id);
        return Err(AppError::UnknownProject);
    }
    let not_given = prompt.and_then(|prompt| manager.first_prompt(&session_id, &prompt));
    let notices = [dir_notice, claude_notice, not_given];
    let notices: Vec<String> = notices.into_iter().flatten().collect();
    let start = SpawnResult {
        session_id,
        agent,
        cwd: relative_to(root, &dir).unwrap_or_else(|| ".".into()),
        notice: (!notices.is_empty()).then(|| notices.join(" ")),
        resume_withheld,
        interrupted: match first {
            First::Shell => last
                .as_ref()
                .map(|(_, k)| Interrupted { working: k.working }),
            _ => None,
        },
        resumed: matches!(first, First::GoOn(_)) && kept.is_some() && goes_on.unwrap_or(true),
        outdated,
    };
    manager.note_start(&start);
    Ok(start)
}

/// As the frontend's `promptable`.
pub const MAX_FIRST_PROMPT: usize = 4000;

/// Why `line` cannot be Claude Code's first prompt. A backslash is for the launcher's quoting.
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

/// From the shell's `dir` as the system names it: relative to the canonical `root` when it exists inside it, and
/// wherever it is. A deleted folder reads as "<path> (deleted)": the second is then `<path>`. On Windows any
/// program's output can name `dir`: one on a server the project is not on is not looked at.
pub fn status_dirs(root: Option<&Path>, dir: Option<PathBuf>) -> (Option<String>, Option<String>) {
    let Some(dir) = dir else {
        return (None, None);
    };
    let cwd = match root {
        Some(root) => relative_to(root, &dir).filter(|_| dir.is_dir()),
        None => None,
    };
    let known: Vec<&Path> = root.into_iter().collect();
    let text = dir.to_string_lossy();
    let shown = match text.strip_suffix(" (deleted)") {
        Some(gone) if !is_foreign(&dir, &known) && !dir.is_dir() => gone.to_owned(),
        _ => text.into_owned(),
    };
    (cwd, Some(shown))
}

#[cfg(all(test, unix))]
mod status_dir_tests {
    use super::*;

    /// `//tmp/x` names a share by its text, and on Unix it is also a real path: a look would find it gone.
    #[test]
    fn a_reported_folder_on_a_foreign_server_is_not_looked_at() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonical().unwrap();
        let share = |name: &str| format!("/{}", root.join(name).display());
        let of = |root: &Path, dir: &str| status_dirs(Some(root), Some(dir.into())).1;
        let gone = share("gone (deleted)");
        assert_eq!(of(Path::new("/p"), &gone).as_ref(), Some(&gone));
        // The project is on that server itself.
        let on_it = PathBuf::from(share("p"));
        assert_eq!(of(&on_it, &gone), Some(share("gone")));
    }
}

#[cfg(test)]
mod first_prompt_tests {
    use super::*;

    #[test]
    fn a_closed_session_goes_on_and_after_a_kill_the_user_chooses_first() {
        let kept = Kept::default();
        let of = |choice, killed| First::of(None, choice, killed);
        assert_eq!(of(None, None).unwrap(), First::Resume);
        assert_eq!(of(None, Some(&kept)).unwrap(), First::Shell);
        let closed = Kept {
            closed: true,
            ..Kept::default()
        };
        assert_eq!(of(None, Some(&closed)).unwrap(), First::GoOn(&closed));
        assert_eq!(
            of(Some(Choice::GoOn), Some(&kept)).unwrap(),
            First::GoOn(&kept)
        );
        assert_eq!(of(Some(Choice::Fresh), Some(&kept)).unwrap(), First::Resume);
        assert!(of(Some(Choice::GoOn), None).is_err());
        assert_eq!(
            First::of(Some("line"), None, Some(&kept)).unwrap(),
            First::Line("line")
        );
    }

    #[test]
    fn only_a_plain_line_is_a_first_prompt() {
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

#[cfg(test)]
mod refusal_tests {
    use super::*;

    #[test]
    fn nothing_starts_in_an_unknown_folder_or_with_a_command_as_the_first_line() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonical().unwrap();
        let manager = PtyManager::default();
        let gate = TerminalGate::default();
        let refused = |prompt: Option<&str>| {
            let ask = Ask {
                role: Role::Claude,
                agent: AgentId::Claude,
                cwd: None,
                size: (80, 24),
                install: false,
                prompt: prompt.map(str::to_owned),
                choice: None,
            };
            let project = Project {
                id: "p",
                root: &root,
                uuid: &Uuid::new_v4(),
            };
            let app = App {
                worklog: &|_, _, _| panic!("the worklog is read before the gate"),
                environment: None,
                open: &|| true,
            };
            start(&manager, &gate, project, ask, app, |_| {}).unwrap_err()
        };
        assert!(matches!(refused(None), AppError::Gated(_)));
        gate.start(&root);
        assert!(matches!(refused(Some("/clear")), AppError::Invalid(_)));
        assert!(manager.is_empty());
    }
}

#[cfg(all(test, unix))]
mod environment_tests {
    use super::*;

    fn pairs(vars: &[(&str, &str)]) -> Vec<(OsString, OsString)> {
        vars.iter().map(|(k, v)| (k.into(), v.into())).collect()
    }

    #[test]
    fn what_names_another_terminal_or_session_is_left_out() {
        let window = Environment::new(pairs(&[
            (crate::claude_hooks::PTY_ID_ENV, "1"),
            (kodare_core::child_env::JIRA_TOKEN, "secret"),
            ("CLAUDECODE", "1"),
            ("CLAUDE_CODE_SESSION_ID", "x"),
            ("LANG", "sv_SE.UTF-8"),
        ]));
        assert_eq!(window.vars(), pairs(&[("LANG", "sv_SE.UTF-8")]));
    }
}

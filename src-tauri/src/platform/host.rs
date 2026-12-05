//! Where the programs Kodare runs for the user run, and how they are started there (T-PUB-07a/b, TASK-000041/42).
//!
//! Every program Kodare starts on the user's behalf goes through [`launch`]: the terminals' shells (and Claude Code in
//! them, `pty::session`), every `proc::run` child (`git`, `gh`, `ssh`, `claude` queries, the login shell asked for its
//! `PATH`) and the statusline's chained command (`statusline::chain`). Kodare's own helpers stay where Kodare is
//! (WebKit's `bwrap` probe, `web_sandbox`; links opened with the desktop's handler, `desktop`).
//!
//! - **Natively** ([`Place::Here`]) the program runs here, as it always has.
//! - **In a Flatpak sandbox** ([`Place::Host`], `/.flatpak-info` exists) the sandbox has none of the user's programs
//!   and none of their files outside the home folder, so the program runs on the host:
//!   `flatpak-spawn --host --watch-bus --directory=<cwd> --env=K=V… --unset-env=K… <program> <args…>`
//!   (flatpak-session-helper's `HostCommand`; needs `--talk-name=org.freedesktop.Flatpak`). `flatpak-spawn` passes
//!   its stdin, stdout and stderr to the host process (a terminal's PTY slave: the session helper makes it a new
//!   session with that terminal as its controlling terminal, so job control, Ctrl+C and window size changes work),
//!   forwards SIGHUP/INT/QUIT/TERM/CONT/TSTP/USR1/USR2 to it (INT, STOP and CONT to its process group), exits with
//!   its exit code (128 + the signal when a signal ended it), and with `--watch-bus` the session helper sends SIGINT
//!   to the host process group when `flatpak-spawn` goes away (killed by Kodare's timeout, or Kodare ended).
//!
//! The environment on the host: the host process starts from the session helper's environment — the user's desktop
//! session (systemd / D-Bus activation environment), what a Kodare started from the desktop's menu inherits natively
//! — and gets the caller's changes on top (`--env` sets, `--unset-env` removes). The sandbox's own values (`PATH` =
//! `/app/bin:/usr/bin`, `XDG_*_HOME` under `~/.var/app`, `FLATPAK_*`) never reach it. [`env_vars`] is that host
//! environment, read once (`flatpak-spawn --host env -0`), for the callers that build values from it (the terminals'
//! `PATH`, `child_env::var_os`) or remove variables by pattern (`GIT_*`). The values passed with `--env` are visible in
//! `flatpak-spawn`'s command line to the user's own processes, as any environment is through `/proc`: Kodare never
//! passes a secret in a child's environment (F-M11-S-01).
//!
//! The host's processes are not in the sandbox's `/proc` (another PID namespace): [`query`] answers the questions
//! `platform::process` asks about them through one long-running POSIX `sh` on the host (T-PUB-07b).
//!
//! Only std and libc: the `kodare-statusline` binary includes this file (its chained command runs on the host too).

use std::ffi::{OsStr, OsString};
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

/// `flatpak-spawn` in every Flatpak runtime (flatpak-xdg-utils).
pub const FLATPAK_SPAWN: &str = "/usr/bin/flatpak-spawn";
/// The file Flatpak puts at the root of every sandbox; its presence is what "sandboxed" means here.
const FLATPAK_INFO: &str = "/.flatpak-info";
/// The application id when `FLATPAK_ID` is not set (it always is in the sandbox).
pub const APP_ID: &str = "app.kodare.Kodare";
/// How long a one-off question to the host may take.
const ONE_OFF_TIMEOUT: Duration = Duration::from_secs(5);

/// Where the user's programs run.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Place {
    /// Here, as a child of Kodare (a native package).
    Here,
    /// On the host, through `flatpak-spawn --host` (Kodare runs in a Flatpak sandbox).
    Host,
}

/// Where the user's programs run for this process (decided once).
pub fn place() -> Place {
    static PLACE: OnceLock<Place> = OnceLock::new();
    *PLACE.get_or_init(|| place_for(Path::new(FLATPAK_INFO).is_file()))
}

/// [`place`] for whether `/.flatpak-info` exists. `FLATPAK_ID` alone does not decide: a variable can be inherited, the
/// file cannot.
pub fn place_for(flatpak_info: bool) -> Place {
    if flatpak_info {
        Place::Host
    } else {
        Place::Here
    }
}

/// Kodare runs in a Flatpak sandbox: the user's programs run on the host.
pub fn sandboxed() -> bool {
    place() == Place::Host
}

/// The Flatpak application id Kodare runs as (`FLATPAK_ID`, else [`APP_ID`]).
pub fn app_id() -> String {
    std::env::var("FLATPAK_ID")
        .ok()
        .filter(|id| {
            !id.is_empty()
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        })
        .unwrap_or_else(|| APP_ID.to_owned())
}

/// How to start a program: what is executed here, with which arguments, environment changes and folder.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Launch {
    pub program: OsString,
    pub args: Vec<OsString>,
    /// Changes to the environment of the process started here (Some: set, None: remove), in order.
    pub env: Vec<(OsString, Option<OsString>)>,
    /// The folder the process here starts in; None: Kodare's own (the folder is passed to the host instead).
    pub cwd: Option<PathBuf>,
}

/// [`launch_at`] for this process's [`place`]. On the host, a removal of a variable the host's environment does not
/// have is left out (each `--unset-env` costs an `env -u` in front of the program).
pub fn launch(
    program: &OsStr,
    args: &[OsString],
    cwd: Option<&Path>,
    env: Vec<(OsString, Option<OsString>)>,
) -> Launch {
    let place = place();
    launch_at(place, program, args, cwd, host_changes(place, env))
}

/// `env` without the removals of variables the host's environment does not have (on the host; natively as it is).
fn host_changes(
    place: Place,
    env: Vec<(OsString, Option<OsString>)>,
) -> Vec<(OsString, Option<OsString>)> {
    if place == Place::Here {
        return env;
    }
    without_absent_removals(env, host_env())
}

/// `env` without the removals of names neither `inherited` has nor an earlier change of `env` sets.
pub fn without_absent_removals(
    env: Vec<(OsString, Option<OsString>)>,
    inherited: &[(OsString, OsString)],
) -> Vec<(OsString, Option<OsString>)> {
    let mut out: Vec<(OsString, Option<OsString>)> = Vec::with_capacity(env.len());
    for (key, value) in env {
        let known = inherited.iter().any(|(k, _)| *k == key) || out.iter().any(|(k, _)| *k == key);
        if value.is_some() || known {
            out.push((key, value));
        }
    }
    out
}

/// [`terminal_launch_at`] for this process's [`place`] (removals as in [`launch`]).
pub fn terminal_launch(
    program: &OsStr,
    args: &[OsString],
    cwd: Option<&Path>,
    env: Vec<(OsString, Option<OsString>)>,
    pid_file: Option<&Path>,
) -> Launch {
    let place = place();
    terminal_launch_at(
        place,
        program,
        args,
        cwd,
        host_changes(place, env),
        pid_file,
    )
}

/// How to start `program` with `args` in `cwd` (None: Kodare's own folder) with the environment changes `env` (Some:
/// set, None: remove; the caller's, on top of what a child inherits) at `place`.
pub fn launch_at(
    place: Place,
    program: &OsStr,
    args: &[OsString],
    cwd: Option<&Path>,
    env: Vec<(OsString, Option<OsString>)>,
) -> Launch {
    match place {
        Place::Here => Launch {
            program: program.to_owned(),
            args: args.to_vec(),
            env,
            cwd: cwd.map(Path::to_path_buf),
        },
        Place::Host => {
            let mut out: Vec<OsString> = vec!["--host".into(), "--watch-bus".into()];
            if let Some(dir) = cwd {
                out.push(prefixed("--directory=", dir.as_os_str()));
            }
            // The last change of a name wins, as with `Command::env`; `flatpak-spawn` keeps one value per name.
            let mut seen: Vec<&OsStr> = Vec::new();
            let mut changes: Vec<OsString> = Vec::new();
            for (key, value) in env.iter().rev() {
                // A name with '=' or an empty one cannot be passed (nor set in an environment).
                if key.is_empty()
                    || key.as_bytes().contains(&b'=')
                    || seen.contains(&key.as_os_str())
                {
                    continue;
                }
                seen.push(key);
                changes.push(match value {
                    Some(v) => {
                        let mut kv = prefixed("--env=", key);
                        kv.push("=");
                        kv.push(v);
                        kv
                    }
                    None => prefixed("--unset-env=", key),
                });
            }
            out.extend(changes.into_iter().rev());
            // `flatpak-spawn` takes every leading argument that starts with '-' as its own option (it has no `--`):
            // a program name starting with '-' is passed as `./-name`'s absolute form by the callers; never here.
            out.push(program.to_owned());
            out.extend(args.iter().cloned());
            Launch {
                program: FLATPAK_SPAWN.into(),
                args: out,
                env: Vec::new(),
                cwd: None,
            }
        }
    }
}

fn prefixed(prefix: &str, value: &OsStr) -> OsString {
    let mut s = OsString::from(prefix);
    s.push(value);
    s
}

/// The script a terminal's program runs through on the host: it writes its process id (the host's) to the file in `$0`,
/// then becomes the program (same process: the session helper made it the session leader of the terminal). Kodare
/// reads the file to find the terminal's processes on the host ([`query`]). The prompt travels as [`PROMPT_CARRIER`]
/// and is `PS1` again for the program: bash, the host's `/bin/sh` on Fedora, unsets `PS1` when it starts
/// non-interactively, so a `PS1` passed straight through never reached the shell (TASK-000123).
pub const PID_SCRIPT: &str = "printf '%s\\n' \"$$\" >\"$0\" 2>/dev/null; \
     if [ -n \"${KODARE_PS1+x}\" ]; then PS1=$KODARE_PS1; export PS1; unset KODARE_PS1; fi; exec \"$@\"";

/// The name `PS1` travels under through [`PID_SCRIPT`].
pub const PROMPT_CARRIER: &str = "KODARE_PS1";

/// [`launch_at`] for a terminal's program: on the host it is started through [`PID_SCRIPT`] writing `pid_file` (a `PS1`
/// in `env` travels as [`PROMPT_CARRIER`]).
pub fn terminal_launch_at(
    place: Place,
    program: &OsStr,
    args: &[OsString],
    cwd: Option<&Path>,
    env: Vec<(OsString, Option<OsString>)>,
    pid_file: Option<&Path>,
) -> Launch {
    match (place, pid_file) {
        (Place::Host, Some(file)) => {
            let mut wrapped: Vec<OsString> = vec![
                "-c".into(),
                PID_SCRIPT.into(),
                file.as_os_str().to_owned(),
                program.to_owned(),
            ];
            wrapped.extend(args.iter().cloned());
            let env = env
                .into_iter()
                .map(|(k, v)| match v {
                    Some(v) if k == "PS1" => (PROMPT_CARRIER.into(), Some(v)),
                    other => (k, other),
                })
                .collect();
            launch_at(place, OsStr::new("/bin/sh"), &wrapped, cwd, env)
        }
        _ => launch_at(place, program, args, cwd, env),
    }
}

/// A fresh file name for a terminal's host process id: `$XDG_RUNTIME_DIR/kodare/host/<n>.pid` (the folder 0700, made
/// when missing). The runtime folder is shared with the host at the same path (`--filesystem=xdg-run/kodare`). None
/// without a usable runtime folder.
pub fn pid_file(runtime_dir: Option<&Path>) -> Option<PathBuf> {
    use std::os::unix::fs::{DirBuilderExt, MetadataExt};
    let ours = runtime_dir.filter(|d| d.is_absolute())?.join("kodare");
    let dir = ours.join("host");
    let uid = unsafe { libc::getuid() };
    for d in [&ours, &dir] {
        match std::fs::symlink_metadata(d) {
            Ok(m) if m.is_dir() && m.uid() == uid && m.mode() & 0o077 == 0 => {}
            Ok(_) => return None,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                std::fs::DirBuilder::new().mode(0o700).create(d).ok()?;
            }
            Err(_) => return None,
        }
    }
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let file = dir.join(format!("{}-{n}.pid", std::process::id()));
    let _ = std::fs::remove_file(&file);
    Some(file)
}

/// The host process id a terminal's [`PID_SCRIPT`] wrote to `file`, waiting at most `wait` for it; the file is removed
/// once read.
pub fn read_pid_file(file: &Path, wait: Duration) -> Option<i32> {
    let deadline = std::time::Instant::now() + wait;
    loop {
        if let Some(pid) = std::fs::read_to_string(file)
            .ok()
            .filter(|t| t.ends_with('\n'))
            .and_then(|t| t.trim().parse::<i32>().ok())
            .filter(|p| *p > 0)
        {
            let _ = std::fs::remove_file(file);
            return Some(pid);
        }
        if std::time::Instant::now() >= deadline {
            let _ = std::fs::remove_file(file);
            return None;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}

/// The session helper's reason when `stderr` of a `flatpak-spawn --host` that exited with 1 says the program could not
/// be started on the host ("Portal call failed: Failed to start command: <GLib's reason, in the host's language>"):
/// missing, not executable, or its folder missing. None when the program ran.
pub fn host_start_failure(stderr: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(stderr);
    let line = text.lines().next()?;
    let reason = line
        .strip_prefix("Portal call failed: ")?
        .strip_prefix("Failed to start command: ")?;
    Some(reason.trim().to_owned())
}

/// Runs `program args` on the host to its end and returns its stdout (None: it could not run, failed, or took longer
/// than [`ONE_OFF_TIMEOUT`]). For the few one-off questions to the host (its environment, the login shell).
fn host_output(program: &str, args: &[&str]) -> Option<Vec<u8>> {
    use std::process::{Command, Stdio};
    let mut child = Command::new(FLATPAK_SPAWN)
        .arg("--host")
        .arg("--watch-bus")
        .arg(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = std::io::Read::read_to_end(&mut stdout, &mut buf);
        let _ = tx.send(buf);
    });
    let out = rx.recv_timeout(ONE_OFF_TIMEOUT).ok();
    if out.is_none() {
        let _ = child.kill();
    }
    let status = child.wait().ok()?;
    out.filter(|_| status.success())
}

/// `env -0` output → (name, value) pairs; entries without '=' are skipped.
pub fn parse_env0(bytes: &[u8]) -> Vec<(OsString, OsString)> {
    bytes
        .split(|b| *b == 0)
        .filter_map(|entry| {
            let eq = entry.iter().position(|b| *b == b'=').filter(|i| *i > 0)?;
            Some((
                OsString::from_vec(entry[..eq].to_vec()),
                OsString::from_vec(entry[eq + 1..].to_vec()),
            ))
        })
        .collect()
}

/// A `PATH` for the host when its environment cannot be read.
const FALLBACK_PATH: &str = "/usr/local/bin:/usr/bin:/bin";

/// The environment a child inherits before the caller's changes: natively this process's own; in the sandbox the
/// host's (the session helper's, read once; [`FALLBACK_PATH`] and `HOME` when it cannot be read).
pub fn env_vars() -> Vec<(OsString, OsString)> {
    match place() {
        Place::Here => std::env::vars_os().collect(),
        Place::Host => host_env().clone(),
    }
}

/// [`env_vars`]'s value of `name`.
pub fn env_var(name: &str) -> Option<OsString> {
    match place() {
        Place::Here => std::env::var_os(name),
        Place::Host => host_env()
            .iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.clone()),
    }
}

fn host_env() -> &'static Vec<(OsString, OsString)> {
    static ENV: OnceLock<Vec<(OsString, OsString)>> = OnceLock::new();
    ENV.get_or_init(|| {
        let vars = host_output("env", &["-0"])
            .map(|b| parse_env0(&b))
            .unwrap_or_default();
        if vars.iter().any(|(k, _)| k == "PATH") {
            return vars;
        }
        let mut vars = vars;
        vars.push(("PATH".into(), FALLBACK_PATH.into()));
        if let Some(home) =
            std::env::var_os("HOME").filter(|_| !vars.iter().any(|(k, _)| k == "HOME"))
        {
            vars.push(("HOME".into(), home));
        }
        vars
    })
}

/// The login shell field of a passwd line (`name:x:uid:gid:gecos:home:shell`).
pub fn passwd_line_shell(line: &str) -> Option<PathBuf> {
    let shell = line.trim_end_matches('\n').split(':').nth(6)?;
    Some(PathBuf::from(shell)).filter(|p| p.is_absolute())
}

/// The user's login shell in the host's passwd database (`getent passwd <uid>` on the host, asked once). The sandbox's
/// own passwd file names `/bin/sh` for everyone. None natively, or when the host does not answer.
pub fn host_passwd_shell() -> Option<PathBuf> {
    static SHELL: OnceLock<Option<PathBuf>> = OnceLock::new();
    if place() == Place::Here {
        return None;
    }
    SHELL
        .get_or_init(|| {
            let uid = unsafe { libc::getuid() }.to_string();
            let out = host_output("getent", &["passwd", &uid])?;
            passwd_line_shell(&String::from_utf8_lossy(&out))
        })
        .clone()
}

/// Whether `path` is an executable regular file where the user's programs run (natively: here; in the sandbox: on the
/// host, whose `/usr` the sandbox does not see).
pub fn is_executable(path: &Path) -> bool {
    match place() {
        Place::Here => {
            use std::os::unix::fs::PermissionsExt;
            std::fs::metadata(path)
                .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
        }
        Place::Host => path.is_absolute() && query::executable(path),
    }
}

/// Questions about the host's processes and files, answered by one long-running POSIX `sh` started on the host with
/// `flatpak-spawn --host --watch-bus` (T-PUB-07b). One request line in, the answer's lines and a line `.` out. The
/// script only reads `/proc` (and tests a file), sends a signal Kodare asks for, and never evaluates what it reads.
/// Answers that change quickly (a process's stat, command line, folder) are kept [`CACHE`] long, so a status poll that
/// asks the same twice asks the host once. When the shell is gone or stops answering ([`TIMEOUT`]) it is ended and the
/// next question starts a new one (after [`RETRY`] when it could not be started at all).
pub mod query {
    use std::collections::HashMap;
    use std::io::Write;
    use std::os::fd::AsRawFd;
    use std::path::{Path, PathBuf};
    use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
    use std::sync::Mutex;
    use std::time::{Duration, Instant};

    /// How long one answer may take.
    pub const TIMEOUT: Duration = Duration::from_secs(2);
    /// How long an answer about a process is reused.
    pub const CACHE: Duration = Duration::from_millis(150);
    /// How long after a failed start the shell is not tried again.
    pub const RETRY: Duration = Duration::from_secs(5);
    /// The end of every answer.
    const END: &str = ".";

    /// The host side. Requests: `stat PID` (the `/proc/PID/stat` line), `stats` (every process's), `cmdline PID` and
    /// `cwd PID` (hex of `/proc/PID/cmdline` / the target of `/proc/PID/cwd`), `btime` (the boot time), `kill SIG PID`
    /// (`1`: sent), `x PATH` (the path as octal escapes; `1`: an executable regular file).
    pub const SCRIPT: &str = r#"
digits() { case $1 in ''|*[!0-9]*) return 1;; esac; }
while IFS= read -r line; do
  op=${line%% *}
  arg=${line#"$op"}
  arg=${arg# }
  case $op in
  stat) if digits "$arg"; then l=; read -r l < "/proc/$arg/stat" 2>/dev/null && printf '%s\n' "$l"; fi;;
  stats) cat /proc/[0-9]*/stat 2>/dev/null;;
  cmdline) if digits "$arg"; then od -An -v -tx1 "/proc/$arg/cmdline" 2>/dev/null | tr -d ' \n'; printf '\n'; fi;;
  cwd) if digits "$arg"; then l=$(readlink "/proc/$arg/cwd" 2>/dev/null) && printf '%s' "$l" | od -An -v -tx1 | tr -d ' \n'; printf '\n'; fi;;
  btime) while read -r k v; do if [ "$k" = btime ]; then printf '%s\n' "$v"; break; fi; done < /proc/stat;;
  kill) s=${arg%% *}; p=${arg#* }; if digits "$s" && digits "$p" && kill -"$s" "$p" 2>/dev/null; then echo 1; else echo 0; fi;;
  x) p=$(printf '%b' "$arg"); if [ -f "$p" ] && [ -x "$p" ]; then echo 1; else echo 0; fi;;
  esac
  printf '.\n'
done
"#;

    struct Agent {
        child: Child,
        stdin: ChildStdin,
        stdout: ChildStdout,
        pending: Vec<u8>,
    }

    impl Drop for Agent {
        fn drop(&mut self) {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }

    #[derive(Default)]
    struct State {
        agent: Option<Agent>,
        failed_at: Option<Instant>,
        cache: HashMap<String, (Instant, Option<Vec<String>>)>,
    }

    static STATE: Mutex<Option<State>> = Mutex::new(None);

    fn start() -> Option<Agent> {
        let mut child = Command::new(super::FLATPAK_SPAWN)
            .args([
                "--host",
                "--watch-bus",
                "/bin/sh",
                "-c",
                SCRIPT,
                "kodare-host-query",
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .ok()?;
        let stdin = child.stdin.take()?;
        let stdout = child.stdout.take()?;
        Some(Agent {
            child,
            stdin,
            stdout,
            pending: Vec::new(),
        })
    }

    /// The answer's lines from `pending` when it holds a whole answer (the bytes are taken).
    pub fn take_answer(pending: &mut Vec<u8>) -> Option<Vec<String>> {
        let mut start = 0;
        while let Some(nl) = pending[start..].iter().position(|b| *b == b'\n') {
            let line = &pending[start..start + nl];
            if line == END.as_bytes() {
                let lines = String::from_utf8_lossy(&pending[..start])
                    .lines()
                    .map(str::to_owned)
                    .collect();
                pending.drain(..start + nl + 1);
                return Some(lines);
            }
            start += nl + 1;
        }
        None
    }

    fn exchange(agent: &mut Agent, request: &str) -> Option<Vec<String>> {
        agent
            .stdin
            .write_all(format!("{request}\n").as_bytes())
            .ok()?;
        agent.stdin.flush().ok()?;
        let deadline = Instant::now() + TIMEOUT;
        let fd = agent.stdout.as_raw_fd();
        loop {
            if let Some(lines) = take_answer(&mut agent.pending) {
                return Some(lines);
            }
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return None;
            }
            let mut pfd = libc::pollfd {
                fd,
                events: libc::POLLIN,
                revents: 0,
            };
            // SAFETY: poll on one valid descriptor.
            let n =
                unsafe { libc::poll(&mut pfd, 1, left.as_millis().min(i32::MAX as u128) as i32) };
            if n < 0 {
                if std::io::Error::last_os_error().kind() == std::io::ErrorKind::Interrupted {
                    continue;
                }
                return None;
            }
            if n == 0 {
                continue;
            }
            let mut buf = [0u8; 16 * 1024];
            // SAFETY: reads into a valid buffer of the given length; poll said it will not block.
            let got = unsafe { libc::read(fd, buf.as_mut_ptr().cast(), buf.len()) };
            if got <= 0 {
                return None;
            }
            agent.pending.extend_from_slice(&buf[..got as usize]);
        }
    }

    /// Asks the host `request`; None when it could not be asked. `cached`: an answer from the last [`CACHE`] is used.
    pub fn ask(request: &str, cached: bool) -> Option<Vec<String>> {
        let mut guard = STATE
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let state = guard.get_or_insert_with(State::default);
        if cached {
            if let Some((at, answer)) = state.cache.get(request) {
                if at.elapsed() < CACHE {
                    return answer.clone();
                }
            }
        }
        if state.agent.is_none() {
            if state.failed_at.is_some_and(|t| t.elapsed() < RETRY) {
                return None;
            }
            state.agent = start();
            if state.agent.is_none() {
                state.failed_at = Some(Instant::now());
                return None;
            }
        }
        let answer = state.agent.as_mut().and_then(|a| exchange(a, request));
        if answer.is_none() {
            // Gone or stuck: ended (Drop), and a new one next time.
            state.agent = None;
            state.failed_at = Some(Instant::now());
            return None;
        }
        if cached {
            if state.cache.len() > 256 {
                state.cache.retain(|_, (at, _)| at.elapsed() < CACHE);
            }
            state
                .cache
                .insert(request.to_owned(), (Instant::now(), answer.clone()));
        }
        answer
    }

    /// Hex text → bytes; None when it is not hex.
    pub fn unhex(text: &str) -> Option<Vec<u8>> {
        let text = text.trim();
        if text.len() % 2 != 0 {
            return None;
        }
        (0..text.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(text.get(i..i + 2)?, 16).ok())
            .collect()
    }

    /// `bytes` as `\0ooo` escapes, which the host's `printf '%b'` turns back into them.
    pub fn octal_escaped(bytes: &[u8]) -> String {
        bytes.iter().map(|b| format!("\\0{b:03o}")).collect()
    }

    fn one_line(request: &str, cached: bool) -> Option<String> {
        ask(request, cached)?
            .into_iter()
            .next()
            .filter(|l| !l.is_empty())
    }

    /// The `/proc/<pid>/stat` line of host process `pid`.
    pub fn stat(pid: i32) -> Option<String> {
        one_line(&format!("stat {pid}"), true)
    }

    /// Every host process's `/proc/<pid>/stat` line.
    pub fn stats() -> Vec<String> {
        ask("stats", false).unwrap_or_default()
    }

    /// Host process `pid`'s command line (`/proc/<pid>/cmdline`); None when it is gone or empty.
    pub fn cmdline(pid: i32) -> Option<Vec<u8>> {
        unhex(&one_line(&format!("cmdline {pid}"), true)?).filter(|c| !c.is_empty())
    }

    /// Host process `pid`'s working folder.
    pub fn cwd(pid: i32) -> Option<PathBuf> {
        use std::os::unix::ffi::OsStringExt;
        let bytes = unhex(&one_line(&format!("cwd {pid}"), true)?)?;
        Some(PathBuf::from(std::ffi::OsString::from_vec(bytes))).filter(|p| p.is_absolute())
    }

    /// The host's boot time in seconds since the epoch (asked once).
    pub fn boot_time_s() -> Option<i64> {
        static BOOT: std::sync::OnceLock<i64> = std::sync::OnceLock::new();
        if let Some(b) = BOOT.get() {
            return Some(*b);
        }
        let b = one_line("btime", false)?.trim().parse().ok()?;
        Some(*BOOT.get_or_init(|| b))
    }

    /// Sends signal `sig` to host process `pid`; whether it was sent.
    pub fn kill(pid: i32, sig: i32) -> bool {
        pid > 0 && sig >= 0 && one_line(&format!("kill {sig} {pid}"), false).as_deref() == Some("1")
    }

    /// Whether `path` is an executable regular file on the host.
    pub fn executable(path: &Path) -> bool {
        use std::os::unix::ffi::OsStrExt;
        let bytes = path.as_os_str().as_bytes();
        !bytes.is_empty()
            && !bytes.contains(&b'\n')
            && one_line(&format!("x {}", octal_escaped(bytes)), false).as_deref() == Some("1")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn os(v: &[&str]) -> Vec<OsString> {
        v.iter().map(OsString::from).collect()
    }

    #[test]
    fn the_place_is_the_host_only_with_flatpak_info() {
        assert_eq!(place_for(true), Place::Host);
        assert_eq!(place_for(false), Place::Here);
        // The tests run natively.
        assert_eq!(place(), Place::Here);
        assert!(!sandboxed());
    }

    #[test]
    fn natively_a_program_runs_as_given() {
        let l = launch_at(
            Place::Here,
            OsStr::new("/usr/bin/git"),
            &os(&["status", "-z"]),
            Some(Path::new("/p")),
            vec![("A".into(), Some("1".into())), ("B".into(), None)],
        );
        assert_eq!(l.program, OsString::from("/usr/bin/git"));
        assert_eq!(l.args, os(&["status", "-z"]));
        assert_eq!(
            l.env,
            vec![("A".into(), Some("1".into())), ("B".into(), None)]
        );
        assert_eq!(l.cwd, Some(PathBuf::from("/p")));
    }

    #[test]
    fn in_the_sandbox_a_program_runs_on_the_host_through_flatpak_spawn() {
        let l = launch_at(
            Place::Host,
            OsStr::new("/usr/bin/git"),
            &os(&["-C", "/p q", "status"]),
            Some(Path::new("/home/u/p q")),
            vec![
                ("TERM".into(), Some("xterm-256color".into())),
                ("GIT_DIR".into(), None),
                // The last change of a name wins.
                ("PATH".into(), Some("/old".into())),
                ("X=Y".into(), Some("bad".into())),
                ("".into(), Some("bad".into())),
                ("PATH".into(), Some("/a:/b".into())),
                ("V".into(), Some("with = and spaces".into())),
            ],
        );
        assert_eq!(l.program, OsString::from(FLATPAK_SPAWN));
        assert_eq!(
            l.args,
            os(&[
                "--host",
                "--watch-bus",
                "--directory=/home/u/p q",
                "--env=TERM=xterm-256color",
                "--unset-env=GIT_DIR",
                "--env=PATH=/a:/b",
                "--env=V=with = and spaces",
                "/usr/bin/git",
                "-C",
                "/p q",
                "status",
            ])
        );
        // Nothing of the sandbox's own environment is changed for flatpak-spawn itself, and it runs in Kodare's folder
        // (the project folder may not exist in the sandbox).
        assert!(l.env.is_empty());
        assert_eq!(l.cwd, None);
        // Without a folder: none is passed (flatpak-spawn then uses its own, the session helper checks it).
        let l = launch_at(Place::Host, OsStr::new("env"), &[], None, vec![]);
        assert_eq!(l.args, os(&["--host", "--watch-bus", "env"]));
    }

    #[test]
    fn removals_of_what_the_host_does_not_have_are_left_out() {
        let inherited = vec![("GIT_DIR".into(), "/x".into())];
        let env = vec![
            ("GIT_DIR".into(), None),
            ("KODARE_JIRA_TOKEN".into(), None),
            ("TERM".into(), Some("xterm".into())),
            ("NEW".into(), Some("1".into())),
            ("NEW".into(), None),
        ];
        assert_eq!(
            without_absent_removals(env, &inherited),
            vec![
                ("GIT_DIR".into(), None),
                ("TERM".into(), Some("xterm".into())),
                ("NEW".into(), Some("1".into())),
                ("NEW".into(), None),
            ]
        );
    }

    #[test]
    fn a_terminal_on_the_host_reports_its_pid_through_the_script() {
        let l = terminal_launch_at(
            Place::Host,
            OsStr::new("/bin/bash"),
            &os(&["-l"]),
            Some(Path::new("/home/u")),
            vec![
                ("TERM".into(), Some("xterm-256color".into())),
                ("PS1".into(), Some("> ".into())),
            ],
            Some(Path::new("/run/user/1000/kodare/host/1-0.pid")),
        );
        assert_eq!(
            l.args,
            os(&[
                "--host",
                "--watch-bus",
                "--directory=/home/u",
                "--env=TERM=xterm-256color",
                // The prompt travels under another name (TASK-000123).
                "--env=KODARE_PS1=> ",
                "/bin/sh",
                "-c",
                PID_SCRIPT,
                "/run/user/1000/kodare/host/1-0.pid",
                "/bin/bash",
                "-l",
            ])
        );
        // Natively, or without a file: as any program.
        let here = terminal_launch_at(
            Place::Here,
            OsStr::new("/bin/bash"),
            &os(&["-l"]),
            None,
            vec![],
            Some(Path::new("/x.pid")),
        );
        assert_eq!(here.program, OsString::from("/bin/bash"));
        let no_file = terminal_launch_at(
            Place::Host,
            OsStr::new("/bin/bash"),
            &os(&["-l"]),
            None,
            vec![],
            None,
        );
        assert_eq!(
            no_file.args,
            os(&["--host", "--watch-bus", "/bin/bash", "-l"])
        );
    }

    #[test]
    fn the_pid_script_writes_the_pid_and_becomes_the_program() {
        let tmp = std::env::temp_dir().join(format!("kodare-host-pid-{}", std::process::id()));
        let out = std::process::Command::new("/bin/sh")
            .args(["-c", PID_SCRIPT])
            .arg(&tmp)
            .args(["/bin/sh", "-c", "echo $$"])
            .output()
            .unwrap();
        let printed: i32 = String::from_utf8_lossy(&out.stdout).trim().parse().unwrap();
        assert_eq!(
            read_pid_file(&tmp, Duration::from_millis(100)),
            Some(printed)
        );
        assert!(!tmp.exists());
        assert_eq!(read_pid_file(&tmp, Duration::from_millis(20)), None);
    }

    #[test]
    fn the_pid_script_hands_the_prompt_to_the_program_as_ps1() {
        // `/bin/sh` may be bash, which drops an inherited PS1 when it runs a script (TASK-000123).
        let env_of = |carrier: Option<&str>| {
            let mut cmd = std::process::Command::new("/bin/sh");
            cmd.args(["-c", PID_SCRIPT, "/dev/null", "/usr/bin/env"])
                .env_remove("PS1")
                .env_remove(PROMPT_CARRIER);
            if let Some(p) = carrier {
                cmd.env(PROMPT_CARRIER, p);
            }
            String::from_utf8(cmd.output().unwrap().stdout).unwrap()
        };
        let with = env_of(Some("> $ "));
        assert!(with.lines().any(|l| l == "PS1=> $ "), "{with}");
        assert!(!with.contains("KODARE_PS1="), "{with}");
        let without = env_of(None);
        assert!(!without.lines().any(|l| l.starts_with("PS1=")), "{without}");
    }

    #[test]
    fn a_pid_file_is_in_a_private_folder_of_the_runtime_folder() {
        let base = std::env::temp_dir().join(format!("kodare-host-rt-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir(&base).unwrap();
        let a = pid_file(Some(&base)).unwrap();
        let b = pid_file(Some(&base)).unwrap();
        assert_ne!(a, b);
        assert_eq!(a.parent(), Some(base.join("kodare").join("host").as_path()));
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(a.parent().unwrap())
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o700);
        assert_eq!(pid_file(None), None);
        assert_eq!(pid_file(Some(Path::new("relative"))), None);
        // A folder others can enter is refused.
        std::fs::set_permissions(
            base.join("kodare").join("host"),
            std::fs::Permissions::from_mode(0o755),
        )
        .unwrap();
        assert_eq!(pid_file(Some(&base)), None);
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn host_output_helpers_parse_what_the_host_says() {
        assert_eq!(
            parse_env0(b"PATH=/usr/bin:/bin\0HOME=/home/u\0EMPTY=\0broken\0=x\0A=b=c\0"),
            vec![
                ("PATH".into(), "/usr/bin:/bin".into()),
                ("HOME".into(), "/home/u".into()),
                ("EMPTY".into(), "".into()),
                ("A".into(), "b=c".into()),
            ]
        );
        assert_eq!(
            passwd_line_shell("u:x:1000:1000:U U:/home/u:/usr/bin/zsh\n"),
            Some(PathBuf::from("/usr/bin/zsh"))
        );
        assert_eq!(passwd_line_shell("u:x:1000:1000::/home/u:\n"), None);
        assert_eq!(passwd_line_shell("garbage"), None);
        // GLib's part is in the host's language (seen: Swedish); the session helper's prefix is not translated.
        assert_eq!(
            host_start_failure(
                "Portal call failed: Failed to start command: Misslyckades med att köra barnprocessen \
                 ”/x” (Filen eller katalogen finns inte)\n"
                    .as_bytes()
            )
            .as_deref(),
            Some("Misslyckades med att köra barnprocessen ”/x” (Filen eller katalogen finns inte)")
        );
        assert_eq!(host_start_failure(b"fatal: not a git repository\n"), None);
        assert_eq!(host_start_failure(b""), None);
        // Natively nothing is asked of a host.
        assert_eq!(host_passwd_shell(), None);
        assert_eq!(env_var("PATH"), std::env::var_os("PATH"));
        assert!(is_executable(Path::new("/bin/sh")));
        assert!(!is_executable(Path::new("/nonexistent/kodare")));
    }

    #[test]
    fn query_answers_are_framed_and_encoded() {
        let mut pending = b"4242 (x) S 1\n.\nnext".to_vec();
        assert_eq!(
            query::take_answer(&mut pending),
            Some(vec!["4242 (x) S 1".to_owned()])
        );
        assert_eq!(pending, b"next");
        assert_eq!(query::take_answer(&mut pending), None);
        pending.extend_from_slice(b"\n.\n");
        assert_eq!(
            query::take_answer(&mut pending),
            Some(vec!["next".to_owned()])
        );
        let mut empty = b".\n".to_vec();
        assert_eq!(query::take_answer(&mut empty), Some(vec![]));
        assert_eq!(
            query::unhex("2f62696e2f736800"),
            Some(b"/bin/sh\0".to_vec())
        );
        assert_eq!(query::unhex("2f6"), None);
        assert_eq!(query::unhex("zz"), None);
        assert_eq!(query::octal_escaped(b"/a b"), "\\0057\\0141\\0040\\0142");
    }

    /// The host script, run here by `/bin/sh` (the same script runs on the host): every request against this process.
    #[cfg(target_os = "linux")] // the script reads Linux's /proc (only a Linux Flatpak runs it)
    #[test]
    fn the_query_script_answers_about_processes_and_files() {
        use std::io::Write;
        let me = std::process::id();
        let exe = std::env::current_exe().unwrap();
        let requests = format!(
            "stat {me}\ncmdline {me}\ncwd {me}\nbtime\nx {}\nx {}\nstat 1x\nkill 0 {me}\nkill 0 abc\nbogus\nstats\n",
            query::octal_escaped(exe.as_os_str().as_bytes()),
            query::octal_escaped(b"/nonexistent/x"),
        );
        let mut child = std::process::Command::new("/bin/sh")
            .args(["-c", query::SCRIPT, "kodare-host-query"])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(requests.as_bytes())
            .unwrap();
        let out = child.wait_with_output().unwrap();
        let mut pending = out.stdout;
        let mut next = || query::take_answer(&mut pending).expect("an answer");
        let stat = next();
        assert_eq!(stat.len(), 1);
        assert!(stat[0].starts_with(&format!("{me} (")), "{stat:?}");
        let cmdline = query::unhex(&next()[0]).unwrap();
        assert_eq!(Some(cmdline), crate::platform::process::cmdline(me as i32));
        let cwd = query::unhex(&next()[0]).unwrap();
        assert_eq!(
            PathBuf::from(OsString::from_vec(cwd)),
            std::env::current_dir().unwrap()
        );
        let btime: i64 = next()[0].parse().unwrap();
        assert_eq!(
            Some(btime),
            crate::platform::process::boot_time_s(&std::fs::read_to_string("/proc/stat").unwrap())
        );
        assert_eq!(next(), vec!["1"]);
        assert_eq!(next(), vec!["0"]);
        assert_eq!(next(), Vec::<String>::new());
        assert_eq!(next(), vec!["1"]);
        assert_eq!(next(), vec!["0"]);
        assert_eq!(next(), Vec::<String>::new());
        let stats = next();
        assert!(stats.iter().any(|l| l.starts_with(&format!("{me} ("))));
    }
}

//! A systemd scope for each terminal, so that a program killed for lack of memory ends alone: with `OOMPolicy=stop`,
//! the default, systemd ends the whole unit of a killed program, which without a scope is Kodare's own.
//!
//! All scopes are in one slice ([`SLICE`]), which carries the limits for the terminals together ([`Limits`]). A scope
//! is bound to Kodare's own unit (`BindsTo=`): it ends when that unit does, also after a crash, and never the other way
//! round. What the user detached from a terminal (`setsid`, `nohup`) and still runs when Kodare is closed is moved to a
//! scope without that bond ([`Group::let_go`]).
//!
//! Without a systemd user manager on the session bus (another init, a container, E2E's private bus) nothing here does
//! anything: the terminals' programs stay in Kodare's unit.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use kodare_core::sync::lock;
use zbus::{Connection, OwnedObjectPath, Variant};

/// The slice of all terminals, below the desktop's `app.slice`.
pub const SLICE: &str = "app-kodare.slice";
/// The longest a terminal's start waits for its scope. One takes about 20 ms, twenty at once up to a second.
pub const MAX_WAIT: Duration = Duration::from_secs(3);
/// How long what is left of a scope gets between SIGTERM and SIGKILL when Kodare's unit has ended.
const STOP_TIMEOUT: Duration = Duration::from_secs(20);

/// How the terminals together stand against the rest of the desktop. No memory limit: at one (`MemoryHigh`) with the
/// swap full, every terminal nearly stands still while the computer has memory left, and systemd-oomd may then end one
/// that did nothing. Without one the kernel swaps out what is least used, and kills one program when nothing is left.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    /// `CPUWeight` of all terminals together; each other program of the desktop, Kodare too, has 100.
    pub cpu_weight: u64,
    /// Added to `oom_score_adj`, in thousandths of memory and swap: the kernel chooses among the terminals' programs
    /// before a Kodare that uses that much more.
    pub oom_score_raise: i32,
}

impl Limits {
    pub const DEFAULT: Limits = Limits {
        cpu_weight: 50,
        oom_score_raise: 200,
    };
}

/// Whether the user manager can be asked.
enum Bus {
    Untried,
    /// Not there, or it refused: not asked again.
    Off,
    On(Connection),
}

/// The scopes of one Kodare's terminals.
pub struct Group {
    slice: String,
    /// What this process's units begin with.
    prefix: String,
    /// The unit the scopes end with.
    bound: Option<String>,
    limits: Limits,
    /// More properties for each scope (tests: a small `MemoryMax`).
    extra: Vec<(&'static str, u64)>,
    bus: Mutex<Bus>,
}

impl Group {
    /// The running Kodare's.
    pub fn kodare() -> Group {
        let bound = own_unit();
        Group::new(SLICE, "kodare-terminal", bound, Limits::DEFAULT, Vec::new())
    }

    pub fn new(
        slice: &str,
        prefix: &str,
        bound: Option<String>,
        limits: Limits,
        extra: Vec<(&'static str, u64)>,
    ) -> Group {
        Group {
            slice: slice.into(),
            prefix: format!("{prefix}-{}-", std::process::id()),
            bound,
            limits,
            extra,
            bus: Mutex::new(Bus::Untried),
        }
    }

    /// Whether the process runs in one of the terminals, also when it has left the terminal's session.
    pub fn holds(&self, pid: u32) -> bool {
        i32::try_from(pid)
            .ok()
            .and_then(cgroup_of)
            .is_some_and(|path| is_below(&path, &self.prefix))
    }

    /// Whether a terminal can have a scope: asks the user manager the first time, and sets the slice's limits.
    pub fn is_available(&self) -> bool {
        self.connection().is_some()
    }

    fn connection(&self) -> Option<Connection> {
        let mut bus = lock(&self.bus);
        if let Bus::Untried = *bus {
            *bus = match self.connect() {
                Ok(connection) => Bus::On(connection),
                Err(e) => {
                    log(&format!("terminals run in Kodare's own unit: {e}"));
                    Bus::Off
                }
            };
        }
        drop(bus);
        self.connected()
    }

    /// The connection, when one was made.
    fn connected(&self) -> Option<Connection> {
        match &*lock(&self.bus) {
            Bus::On(bus) => Some(bus.clone()),
            _ => None,
        }
    }

    fn connect(&self) -> zbus::Result<Connection> {
        let bus = zbus::block_on(super::session_bus::within(MAX_WAIT).build())?;
        let weight = vec![("CPUWeight", Variant::from(self.limits.cpu_weight))];
        call::<_, ()>(
            &bus,
            "SetUnitProperties",
            &(self.slice.as_str(), true, weight),
        )?;
        Ok(bus)
    }

    /// Puts process `pid` in a new scope for the terminal `id` and waits until it is there, at most [`MAX_WAIT`]. None:
    /// it stays where it is.
    pub fn enclose(&self, id: &str, pid: i32) -> Option<Scope> {
        let bus = self.connection()?;
        let unit = format!("{}{id}.scope", self.prefix);
        let started = Instant::now();
        let pids = [u32::try_from(pid).ok()?];
        if let Err(e) = self.start(
            &bus,
            &unit,
            "Terminal in Kodare",
            &pids,
            self.bound.as_deref(),
        ) {
            log(&format!("a terminal runs in Kodare's own unit: {e}"));
            return None;
        }
        while started.elapsed() < MAX_WAIT {
            if let Some(path) = cgroup_of(pid).filter(|p| p.ends_with(&unit)) {
                return Some(Scope { path });
            }
            std::thread::sleep(Duration::from_millis(4));
        }
        log("a terminal is not watched for programs ended for want of memory: systemd did not answer in time");
        None
    }

    /// Asks for the scope `unit` with `pids` in it, bound to the unit `bound`.
    fn start(
        &self,
        bus: &Connection,
        unit: &str,
        description: &str,
        pids: &[u32],
        bound: Option<&str>,
    ) -> zbus::Result<()> {
        let ask = |oom_policy: bool| {
            let mut properties: Vec<(&str, Variant<'_>)> = vec![
                ("Description", description.into()),
                ("Slice", self.slice.as_str().into()),
                ("PIDs", pids.to_vec().into()),
                ("CollectMode", "inactive-or-failed".into()),
                // An interactive shell ignores SIGTERM.
                ("SendSIGHUP", true.into()),
                ("TimeoutStopUSec", (STOP_TIMEOUT.as_micros() as u64).into()),
            ];
            if oom_policy {
                properties.push(("OOMPolicy", "continue".into()));
            }
            if let Some(own) = bound {
                properties.push(("BindsTo", vec![own].into()));
                // Units stop in the reverse order: Kodare closes its terminals itself first.
                properties.push(("Before", vec![own].into()));
            }
            for (name, value) in &self.extra {
                properties.push((name, (*value).into()));
            }
            let auxiliary: Vec<(&str, Vec<(&str, Variant<'_>)>)> = Vec::new();
            call::<_, OwnedObjectPath>(
                bus,
                "StartTransientUnit",
                &(unit, "fail", properties, auxiliary),
            )
        };
        match ask(true) {
            // systemd before 253 has no OOMPolicy for scopes.
            Err(zbus::Error::MethodError(..) | zbus::Error::FDO(_)) => ask(false).map(|_| ()),
            answer => answer.map(|_| ()),
        }
    }

    /// Kodare closes and its terminals have ended: what the user detached from them goes on in a scope that is not
    /// bound to Kodare's unit.
    pub fn let_go(&self) {
        let Some(bus) = self.connected() else {
            return;
        };
        // A process may end between the look and the call, which then fails as a whole.
        for attempt in 0..3 {
            let left = self.left_over();
            if left.is_empty() {
                return;
            }
            let unit = format!("{}detached-{attempt}.scope", self.prefix);
            let description = "Programs detached from Kodare's terminals";
            if self.start(&bus, &unit, description, &left, None).is_ok() {
                let deadline = Instant::now() + MAX_WAIT;
                while !self.left_over().is_empty() && Instant::now() < deadline {
                    std::thread::sleep(Duration::from_millis(1));
                }
                return;
            }
        }
    }

    /// The processes still in this Kodare's terminal scopes.
    fn left_over(&self) -> Vec<u32> {
        let Some(slice) = self.slice_dir() else {
            return Vec::new();
        };
        let detached = format!("{}detached-", self.prefix);
        std::fs::read_dir(slice)
            .into_iter()
            .flatten()
            .flatten()
            .filter(|e| {
                let name = e.file_name();
                let name = name.to_string_lossy();
                name.starts_with(&self.prefix) && !name.starts_with(&detached)
            })
            .filter_map(|e| std::fs::read_to_string(e.path().join("cgroup.procs")).ok())
            .flat_map(|pids| {
                pids.lines()
                    .filter_map(|p| p.parse().ok())
                    .collect::<Vec<u32>>()
            })
            .collect()
    }

    /// The slice's folder in the cgroup file system.
    fn slice_dir(&self) -> Option<PathBuf> {
        let bus = self.connected()?;
        let path: String = call(&bus, "GetUnit", &(self.slice.as_str(),))
            .and_then(|unit: OwnedObjectPath| {
                let interface = "org.freedesktop.systemd1.Slice";
                zbus::block_on(async {
                    let slice = zbus::Proxy::new(&bus, MANAGER, unit, interface).await?;
                    slice.get_property("ControlGroup").await
                })
            })
            .ok()?;
        dir_of(&path)
    }

    /// What is added to a terminal's `oom_score_adj`: the value to write.
    pub fn oom_score_adj(&self) -> Option<i32> {
        let own: i32 = std::fs::read_to_string("/proc/self/oom_score_adj")
            .ok()?
            .trim()
            .parse()
            .ok()?;
        Some((own + self.limits.oom_score_raise).min(1000))
    }
}

const MANAGER: &str = "org.freedesktop.systemd1";

/// Calls the user manager; never starts one.
fn call<B, R>(bus: &Connection, method: &str, body: &B) -> zbus::Result<R>
where
    B: serde::Serialize + zbus::DynamicType,
    R: for<'d> zbus::wire::DynamicDeserialize<'d>,
{
    let answer = zbus::block_on(async {
        let proxy = zbus::proxy::Builder::<zbus::Proxy<'_>>::new(bus)
            .destination(MANAGER)
            .path("/org/freedesktop/systemd1")
            .interface("org.freedesktop.systemd1.Manager")
            .cache_properties(zbus::proxy::CacheProperties::No)
            .build()
            .await?;
        let flags = zbus::proxy::MethodFlags::NO_AUTO_START;
        proxy.call_with_flags(method, flags, body).await
    });
    answer?.ok_or_else(|| zbus::Error::Failure(format!("{method}: no answer")))
}

fn log(why: &str) {
    crate::diag_warn!("terminals", "kodare: {why}");
}

/// One terminal's scope.
#[derive(Debug, Clone)]
pub struct Scope {
    /// Its path in the cgroup tree (`/user.slice/…/kodare-terminal-….scope`).
    path: String,
}

impl Scope {
    /// Calls `told` with the programs' names (empty: not known) each time the kernel has killed some of this terminal's
    /// for lack of memory. Returns when the last program has ended. Waits without cost: the kernel wakes it.
    pub fn watch_kills(&self, mut told: impl FnMut(Vec<String>)) {
        let Some(dir) = dir_of(&self.path) else {
            return;
        };
        let open = |name: &str| std::fs::File::open(dir.join(name)).ok();
        let (Some(memory), Some(state)) = (open("memory.events"), open("cgroup.events")) else {
            return;
        };
        let mut seen = 0;
        let mut reported = Vec::new();
        loop {
            let kills = field_of(&memory, "oom_kill");
            if kills.is_some_and(|n| n > seen) {
                seen = kills.unwrap_or(seen);
                told(self.killed(&mut reported));
            }
            if kills.is_none() || field_of(&state, "populated") != Some(1) {
                return;
            }
            wait_for_change(&[&memory, &state]);
        }
    }

    /// The names of the killed programs not in `reported` (their pids) yet, from the kernel's log in the journal, which
    /// members of `wheel` or `adm` may read. The log can be seconds behind on a busy computer.
    fn killed(&self, reported: &mut Vec<String>) -> Vec<String> {
        for wait in [50, 200, 500, 1000, 3000] {
            std::thread::sleep(Duration::from_millis(wait));
            let mut names = Vec::new();
            for (name, pid) in kills_in(&kernel_log().unwrap_or_default(), &self.path) {
                if !reported.contains(&pid) {
                    reported.push(pid);
                    if !names.contains(&name) {
                        names.push(name);
                    }
                }
            }
            if !names.is_empty() {
                return names;
            }
        }
        Vec::new()
    }
}

/// The end of the kernel's log.
fn kernel_log() -> Option<String> {
    use kodare_core::process::{args, find_on_path, run, Spec};
    let journalctl = find_on_path("journalctl")?;
    let options = args(
        &[
            "--dmesg",
            "--no-pager",
            "--quiet",
            "--output=cat",
            "--since=-1min",
            "--grep=oom-kill:",
        ],
        &[],
    );
    let spec = Spec::new(
        &journalctl,
        options,
        Path::new("/"),
        Duration::from_secs(3),
        1024 * 1024,
    );
    let out = run(&spec).ok()?;
    Some(String::from_utf8_lossy(&out.stdout).into_owned())
}

/// Name and pid of the programs of the cgroup `path` in the kernel's `oom-kill:` lines
/// (`oom-kill:constraint=…,task_memcg=<path>,task=<name>,pid=<pid>,uid=<uid>`). The name is the program's own choice.
fn kills_in(log: &str, path: &str) -> Vec<(String, String)> {
    let one = |line: &str| {
        let (cgroup, rest) = line
            .strip_prefix("oom-kill:")?
            .split_once(",task_memcg=")?
            .1
            .split_once(",task=")?;
        let below = cgroup.strip_prefix(path)?;
        if !below.is_empty() && !below.starts_with('/') {
            return None;
        }
        let (name, ids) = rest.rsplit_once(",pid=")?;
        let name: String = name.chars().filter(|c| !c.is_control()).collect();
        Some((name, ids.split(',').next()?.to_owned()))
    };
    log.lines().filter_map(one).collect()
}

/// Waits until the kernel reports a change of one of these cgroup files.
fn wait_for_change(files: &[&std::fs::File]) {
    use std::os::fd::AsRawFd;
    let mut fds: Vec<libc::pollfd> = files
        .iter()
        .map(|f| libc::pollfd {
            fd: f.as_raw_fd(),
            events: libc::POLLPRI,
            revents: 0,
        })
        .collect();
    // SAFETY: poll on open descriptors with a correctly sized array.
    unsafe { libc::poll(fds.as_mut_ptr(), fds.len() as libc::nfds_t, -1) };
}

/// The number after `key` in an open flat-keyed cgroup file, read from its start.
fn field_of(file: &std::fs::File, key: &str) -> Option<u64> {
    use std::os::unix::fs::FileExt;
    let mut buf = [0u8; 1024];
    let n = file.read_at(&mut buf, 0).ok()?;
    number(std::str::from_utf8(&buf[..n]).ok()?, key)
}

/// The number after `key` in the lines of `text` (`key 12`).
fn number(text: &str, key: &str) -> Option<u64> {
    text.lines()
        .find_map(|l| l.strip_prefix(key)?.strip_prefix(' '))?
        .trim()
        .parse()
        .ok()
}

/// The cgroup path in a `/proc/<pid>/cgroup` text (its version 2 line, `0::<path>`).
fn cgroup_path(text: &str) -> Option<&str> {
    text.lines().find_map(|l| l.strip_prefix("0::"))
}

fn cgroup_of(pid: i32) -> Option<String> {
    let text = std::fs::read_to_string(format!("/proc/{pid}/cgroup")).ok()?;
    cgroup_path(&text).map(str::to_owned)
}

fn is_below(path: &str, prefix: &str) -> bool {
    path.split('/').any(|unit| unit.starts_with(prefix))
}

/// Whether the process is in the same unit as this one, and so may end with it. Not known: it may.
pub fn shares_our_unit(pid: u32) -> bool {
    match (
        i32::try_from(pid).ok().and_then(cgroup_of),
        cgroup_of(std::process::id() as i32),
    ) {
        (Some(its), Some(ours)) => its == ours,
        _ => true,
    }
}

/// The folder of the cgroup `path`.
fn dir_of(path: &str) -> Option<PathBuf> {
    let dir = Path::new("/sys/fs/cgroup").join(path.strip_prefix('/')?);
    dir.is_dir().then_some(dir)
}

/// The user manager's unit this process runs in; None outside it (a system unit, a login session's scope), which its
/// units cannot be bound to.
pub fn own_unit() -> Option<String> {
    unit_in(&std::fs::read_to_string("/proc/self/cgroup").ok()?)
}

/// [`own_unit`] of a `/proc/<pid>/cgroup` text.
fn unit_in(text: &str) -> Option<String> {
    cgroup_path(text)?
        .split('/')
        .skip_while(|part| !(part.starts_with("user@") && part.ends_with(".service")))
        .skip(1)
        .find(|part| part.ends_with(".service") || part.ends_with(".scope"))
        // systemd puts `_` before a name that the kernel could take for its own.
        .map(|unit| unit.strip_prefix('_').unwrap_or(unit).to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    const APP: &str = "/user.slice/user-1000.slice/user@1000.service/app.slice";

    #[test]
    fn killed_programs_are_read_from_the_kernels_lines_for_this_terminal_only() {
        let line = |cgroup: &str, task: &str, pid: u32| {
            format!(
                "oom-kill:constraint=CONSTRAINT_NONE,nodemask=(null),cpuset=/,mems_allowed=0,global_oom,\
                 task_memcg={cgroup},task={task},pid={pid},uid=1000\n"
            )
        };
        let log = [
            line(&format!("{APP}/a.scope"), "mongod", 7),
            line(&format!("{APP}/a.scope/inner"), "a,pid=1\u{1b}", 8),
            line(&format!("{APP}/a.scope2"), "other", 9),
            "Out of memory: Killed process 7 (mongod)\n".into(),
        ]
        .concat();
        assert_eq!(
            kills_in(&log, &format!("{APP}/a.scope")),
            [
                ("mongod".into(), "7".into()),
                ("a,pid=1".into(), "8".into())
            ]
        );
    }
}

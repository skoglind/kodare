//! The single-instance hand-over on macOS (TASK-000023, TASK-000122, PLAT-13). `tauri-plugin-single-instance` listens
//! on one Unix socket per bundle identifier there (`/tmp/<identifier>_si.sock`), so a development build, an E2E-style
//! second instance (`KODARE_DBUS_ID`) and the installed Kodare would share it, and it answers before the running
//! Kodare has done anything — a hung Kodare could not be told apart. So on macOS Kodare does not use the plugin; this
//! module holds both ends, keyed like Linux's D-Bus name by the build's identity (`cli::dbus_id`):
//!
//! - [`listen`] (the running Kodare, from `setup`): a socket in Kodare's private config folder,
//!   `instance.<id>.sock` beside the instance lock (`handover::hold_instance_lock`, which this process holds, so a
//!   socket left by a crash is removed first). Only the same user may hand over (`getpeereid`). The message is the
//!   plugin's (the folder, two NULs, the arguments joined by NULs); it goes to the same callback
//!   ([`crate::cli::on_second_instance`], which returns once the main thread has run it), and only then is one byte
//!   written back.
//! - [`hand_over`] (a second start, before Tauri): writes the message and waits for that byte with the hand-over's
//!   time limit ([`crate::handover`]); unanswered, the dialog offers to wait or end the running Kodare — its pid is
//!   the socket's peer (`LOCAL_PEERPID`): SIGTERM, then SIGKILL after [`END_GRACE`].
//!
//! Nobody listening (no socket, or a stale one: the connection is refused) means this start is the first.

use std::io::{Read, Write};
use std::os::fd::AsRawFd;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use sha2::Digest;
use tauri::{AppHandle, Runtime};

use crate::handover::{hand_over_with, Choice, Outcome, ANSWER_WITHIN, END_GRACE};

/// The byte the running Kodare writes back once it has taken the command line.
const TAKEN: u8 = b'k';
/// The longest message read (a command line is far shorter).
const MAX_MESSAGE: u64 = 1 << 20;
/// How long the running Kodare waits for a message to arrive in full.
const READ_WITHIN: Duration = Duration::from_secs(5);
/// The most bytes a Unix socket's path may have on macOS (`sun_path` is 104 bytes, NUL included).
const MAX_SOCKET_PATH: usize = 103;

/// The socket of the build `dbus_id`: in the config folder, else in the per-user runtime folder (see the module).
pub fn socket_path(dbus_id: &str) -> Option<PathBuf> {
    let dir = crate::paths::config_dir().or_else(crate::platform::runtime_dir)?;
    Some(socket_in(&dir, dbus_id))
}

/// `<dir>/instance.<id>.sock` (characters other than letters, digits, `.`, `_` and `-` as `_`, as the instance lock
/// names them), or `<dir>/instance.<hash>.sock` when that path is too long for a socket.
pub fn socket_in(dir: &Path, dbus_id: &str) -> PathBuf {
    let safe: String = dbus_id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let plain = dir.join(format!("instance.{safe}.sock"));
    if plain.as_os_str().len() <= MAX_SOCKET_PATH {
        return plain;
    }
    let digest = sha2::Sha256::digest(dbus_id.as_bytes());
    let short: String = digest[..8].iter().map(|b| format!("{b:02x}")).collect();
    dir.join(format!("instance.{short}.sock"))
}

/// The plugin's message: the folder, two NULs, the arguments joined by NULs.
pub fn message(cwd: &str, args: &[String]) -> Vec<u8> {
    let mut out = cwd.as_bytes().to_vec();
    out.extend_from_slice(b"\0\0");
    out.extend_from_slice(args.join("\0").as_bytes());
    out
}

/// A message's folder and arguments ([`message`] read back).
pub fn parse(bytes: &[u8]) -> (String, Vec<String>) {
    let text = String::from_utf8_lossy(bytes);
    let (cwd, args) = text.split_once("\0\0").unwrap_or((&text, ""));
    let args = if args.is_empty() {
        Vec::new()
    } else {
        args.split('\0').map(String::from).collect()
    };
    (cwd.to_owned(), args)
}

/// Hands this start's command line to the running Kodare of `dbus_id` (see the module); [`Outcome::Start`] when
/// nobody listens.
pub fn hand_over(dbus_id: &str, ask: impl FnMut() -> Choice) -> Outcome {
    let Some(socket) = socket_path(dbus_id) else {
        return Outcome::Start;
    };
    let Ok(stream) = UnixStream::connect(&socket) else {
        return Outcome::Start;
    };
    let pid = peer_pid(&stream);
    let args: Vec<String> = std::env::args_os()
        .map(|a| a.to_string_lossy().into_owned())
        .collect();
    let cwd = std::env::current_dir()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    let body = message(&cwd, &args);
    let call = move || {
        let mut stream = stream;
        stream.write_all(&body).map_err(|e| e.to_string())?;
        stream
            .shutdown(std::net::Shutdown::Write)
            .map_err(|e| e.to_string())?;
        let mut answer = [0u8; 1];
        match stream.read(&mut answer) {
            Ok(1) if answer[0] == TAKEN => Ok(()),
            Ok(_) => Err("the running Kodare closed the connection".into()),
            Err(e) => Err(e.to_string()),
        }
    };
    hand_over_with(call, ANSWER_WITHIN, ask, || match pid {
        Some(pid) => end_process(pid),
        None => false,
    })
}

/// Whether a Kodare of an older identity runs (TASK-000043): never on macOS, whose first build already has the
/// current identity.
pub fn running(_dbus_id: &str) -> bool {
    false
}

/// Listens for later starts of this build (see the module). The error says why a second start will not reach this
/// Kodare (it then refuses to start beside it: the instance lock).
pub fn listen<R: Runtime>(app: &AppHandle<R>, dbus_id: &str) -> Result<(), String> {
    let path = socket_path(dbus_id).ok_or("no folder for the hand-over socket")?;
    // This process holds the instance lock: a socket here is one a crash left.
    let _ = std::fs::remove_file(&path);
    let listener = UnixListener::bind(&path).map_err(|e| format!("{}: {e}", path.display()))?;
    let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    let app = app.clone();
    std::thread::Builder::new()
        .name("kodare-handover".into())
        .spawn(move || {
            for stream in listener.incoming() {
                let Ok(stream) = stream else { continue };
                if !same_user(&stream) {
                    continue;
                }
                let app = app.clone();
                let _ = std::thread::Builder::new()
                    .name("kodare-handover-1".into())
                    .spawn(move || serve(&app, stream));
            }
        })
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// One hand-over: the message, the callback (which returns once the main thread has run it), then the answer.
fn serve<R: Runtime>(app: &AppHandle<R>, mut stream: UnixStream) {
    let _ = stream.set_read_timeout(Some(READ_WITHIN));
    let mut bytes = Vec::new();
    if (&mut stream)
        .take(MAX_MESSAGE)
        .read_to_end(&mut bytes)
        .is_err()
    {
        return;
    }
    let (cwd, args) = parse(&bytes);
    crate::cli::on_second_instance(app, args, cwd);
    let _ = stream.write_all(&[TAKEN]);
}

/// Whether the peer runs as this user.
fn same_user(stream: &UnixStream) -> bool {
    let (mut uid, mut gid) = (0, 0);
    // SAFETY: a connected socket we own and two valid out pointers.
    let rc = unsafe { libc::getpeereid(stream.as_raw_fd(), &mut uid, &mut gid) };
    // SAFETY: getuid has no preconditions.
    rc == 0 && uid == unsafe { libc::getuid() }
}

/// The peer's process id (`LOCAL_PEERPID`).
fn peer_pid(stream: &UnixStream) -> Option<libc::pid_t> {
    let mut pid: libc::pid_t = 0;
    let mut len = std::mem::size_of::<libc::pid_t>() as libc::socklen_t;
    // SAFETY: a connected socket we own; `pid` is writable for `len` bytes.
    let rc = unsafe {
        libc::getsockopt(
            stream.as_raw_fd(),
            libc::SOL_LOCAL,
            libc::LOCAL_PEERPID,
            std::ptr::addr_of_mut!(pid).cast(),
            &mut len,
        )
    };
    (rc == 0 && pid > 1).then_some(pid)
}

/// SIGTERM to `pid` (the socket's peer; the kernel refuses another user's process), then SIGKILL after
/// [`END_GRACE`]; true once it is gone, so this start can take over.
fn end_process(pid: libc::pid_t) -> bool {
    // SAFETY: getpid has no preconditions; never end ourselves.
    if pid <= 1 || pid == unsafe { libc::getpid() } {
        return false;
    }
    crate::diag_warn!(
        "handover",
        "kodare: ending the unresponsive Kodare (pid {pid}) at the user's request"
    );
    // SAFETY: kill with a valid signal.
    if unsafe { libc::kill(pid, libc::SIGTERM) } != 0 {
        return false;
    }
    // SAFETY: signal 0 only asks whether the process exists.
    let gone = || unsafe { libc::kill(pid, 0) } != 0;
    for signal in [None, Some(libc::SIGKILL)] {
        if let Some(signal) = signal {
            // SAFETY: as above.
            unsafe { libc::kill(pid, signal) };
        }
        let start = Instant::now();
        while start.elapsed() < END_GRACE {
            if gone() {
                // Its instance lock goes with it; a short moment for the kernel to release it.
                std::thread::sleep(Duration::from_millis(100));
                return true;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_socket_per_build_beside_the_instance_lock() {
        let dir = Path::new("/Users/a/Library/Application Support/kodare");
        assert_eq!(
            socket_in(dir, "app.kodare.Kodare"),
            dir.join("instance.app.kodare.Kodare.sock")
        );
        assert_ne!(
            socket_in(dir, "app.kodare.Kodare"),
            socket_in(dir, "app.kodare.Kodare.dev")
        );
        let long = socket_in(dir, &"x.".repeat(60));
        assert!(
            long.as_os_str().len() <= MAX_SOCKET_PATH,
            "{}",
            long.display()
        );
    }

    #[test]
    fn the_message_reads_back() {
        let bytes = message("/Users/a", &["kodare".into(), "/p".into()]);
        assert_eq!(bytes, b"/Users/a\0\0kodare\0/p".to_vec());
        assert_eq!(
            parse(&bytes),
            ("/Users/a".into(), vec!["kodare".into(), "/p".into()])
        );
        assert_eq!(parse(b"/x"), ("/x".into(), vec![]));
    }
}

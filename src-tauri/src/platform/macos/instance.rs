//! The hand-over over a Unix socket of Kodare's own, in its private config folder and keyed by the
//! build. `tauri-plugin-single-instance` has one socket per bundle identifier, which a development
//! build would share, and answers before the running Kodare has done anything, so one that hangs
//! could not be told apart.
//! - Only the same user may hand over (`getpeereid`).
//! - One byte is written back only once the main thread has run it.
//! - Nobody listening means this start is the first.

use std::io::{Read, Write};
use std::os::fd::AsRawFd;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use tauri::AppHandle;

use super::handover::{hand_over_with, message, parse, Choice, Outcome, ANSWER_WITHIN, END_GRACE};
use super::SecondInstance;

/// Between two looks at whether the ended Kodare is gone, and for the kernel to release its lock.
const END_POLL: Duration = Duration::from_millis(100);

/// Written back once the running Kodare has taken the command line.
const TAKEN: u8 = b'k';
/// A command line is far shorter.
const MAX_MESSAGE: u64 = 1 << 20;
/// For a message to arrive in full.
const READ_WITHIN: Duration = Duration::from_secs(5);
/// `sun_path` is 104 bytes on macOS, NUL included.
const MAX_SOCKET_PATH: usize = 103;

/// In the config folder, else in the per-user runtime folder.
pub fn socket_path(dbus_id: &str) -> Option<PathBuf> {
    let dir = crate::paths::config_dir().or_else(crate::platform::runtime_dir)?;
    Some(socket_in(&dir, dbus_id))
}

/// `<dir>/instance.<id>.sock`, or `<dir>/instance.<hash>.sock` when that path is too long for a
/// socket.
pub fn socket_in(dir: &Path, dbus_id: &str) -> PathBuf {
    let safe = super::handover::safe_name(dbus_id);
    let plain = dir.join(format!("instance.{safe}.sock"));
    if plain.as_os_str().len() <= MAX_SOCKET_PATH {
        return plain;
    }
    let hash = kodare_core::hex::sha256_hex(dbus_id.as_bytes());
    dir.join(format!("instance.{}.sock", &hash[..16]))
}

/// [`Outcome::Start`] when nobody listens.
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

/// The error says why a second start will not reach this Kodare; it then refuses to start beside
/// it, by the instance lock.
pub fn listen(
    app: &AppHandle,
    dbus_id: &str,
    second_instance: SecondInstance,
) -> Result<(), String> {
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
                    .spawn(move || serve(&app, second_instance, stream));
            }
        })
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// The callback returns once the main thread has run the message; only then the answer.
fn serve(app: &AppHandle, second_instance: SecondInstance, mut stream: UnixStream) {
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
    second_instance(app, args, cwd);
    let _ = stream.write_all(&[TAKEN]);
}

fn same_user(stream: &UnixStream) -> bool {
    let (mut uid, mut gid) = (0, 0);
    // SAFETY: a connected socket we own and two valid out pointers.
    let rc = unsafe { libc::getpeereid(stream.as_raw_fd(), &mut uid, &mut gid) };
    // SAFETY: getuid has no preconditions.
    rc == 0 && uid == unsafe { libc::getuid() }
}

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

/// `pid`: the socket's peer; the kernel refuses another user's process. True once it is gone.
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
                std::thread::sleep(END_POLL);
                return true;
            }
            std::thread::sleep(END_POLL);
        }
    }
    false
}

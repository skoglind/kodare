//! Where a window finds the terminals' service, and whom each side talks to. The socket is in a folder of this user's only;
//! both sides ask the kernel who the other one is. That keeps other users out, and accidents and simple scripts of this
//! one: a program of the user's that is set on it can always be Kodare, or be its debugger.

use std::fs::File;
use std::io;
use std::os::fd::AsRawFd;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};

use kodare_core::platform::os::{self, OpenOptionsExt};
use kodare_core::platform::sys;

use crate::platform::process;
use crate::private_file::private_dir;

/// A process as `process::table` gives it: pid, parent pid, name.
type Row = (u32, u32, String);

/// Of one user and one build of Kodare: a development build and the installed one each have their own.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Place {
    socket: PathBuf,
    lock: PathBuf,
}

impl Place {
    /// `runtime`: the user's runtime folder; `name`: the build's, as on D-Bus.
    pub fn new(runtime: &Path, name: &str) -> io::Result<Self> {
        let safe = |c: char| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-');
        if name.is_empty() || name.starts_with('.') || !name.chars().all(safe) {
            return Err(io::Error::other("not a name for a service"));
        }
        let kodare = runtime.join("kodare");
        private_dir(&kodare)?;
        let folder = kodare.join("service");
        private_dir(&folder)?;
        Ok(Place {
            socket: folder.join(format!("{name}.sock")),
            lock: folder.join(format!("{name}.lock")),
        })
    }

    pub fn socket(&self) -> &Path {
        &self.socket
    }

    /// Err when no service answers there.
    pub fn connect(&self) -> io::Result<UnixStream> {
        UnixStream::connect(&self.socket)
    }
}

/// The service's side of the socket, one at a time for a [`Place`].
pub struct Door {
    listener: UnixListener,
    place: Place,
    /// Held as long as it is open.
    lock: File,
}

impl Door {
    /// None: another service has it.
    pub fn open(place: Place) -> io::Result<Option<Door>> {
        let lock = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .mode(0o600)
            .custom_flags(sys::O_NOFOLLOW | sys::O_CLOEXEC)
            .open(&place.lock)?;
        if !os::try_lock(&lock, true)? {
            return Ok(None);
        }
        // Only one that was killed leaves its socket behind: the lock is ours.
        match std::fs::remove_file(&place.socket) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
            _ => {}
        }
        let listener = UnixListener::bind(&place.socket)?;
        os::set_mode(&place.socket, 0o600)?;
        Ok(Some(Door {
            listener,
            place,
            lock,
        }))
    }

    pub fn accept(&self) -> io::Result<UnixStream> {
        self.listener.accept().map(|(stream, _)| stream)
    }

    /// Nobody comes in any more, and [`Door::accept`] returns.
    pub fn close(&self) {
        let _ = std::fs::remove_file(&self.place.socket);
        // SAFETY: a listening socket we own.
        unsafe { libc::shutdown(self.listener.as_raw_fd(), libc::SHUT_RDWR) };
    }
}

impl Drop for Door {
    fn drop(&mut self) {
        self.close();
        // A program being started right now has a copy of the file until it runs.
        os::unlock(&self.lock);
    }
}

/// The process at the other end when it connected, or began to listen.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Peer {
    pub pid: u32,
    uid: u32,
}

impl Peer {
    pub fn of(stream: &UnixStream) -> io::Result<Self> {
        let mut found = libc::ucred {
            pid: 0,
            uid: 0,
            gid: 0,
        };
        let mut len = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
        // SAFETY: a connected socket we own; `found` is writable for `len` bytes.
        let rc = unsafe {
            libc::getsockopt(
                stream.as_raw_fd(),
                libc::SOL_SOCKET,
                libc::SO_PEERCRED,
                std::ptr::addr_of_mut!(found).cast(),
                &mut len,
            )
        };
        if rc != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(Peer {
            // 0 for a process outside this one's namespace: no program is found for it.
            pid: found.pid.unsigned_abs(),
            uid: found.uid,
        })
    }

    #[cfg(test)]
    pub(super) fn of_own(pid: u32) -> Self {
        // SAFETY: getuid has no preconditions.
        let uid = unsafe { libc::getuid() };
        Peer { pid, uid }
    }

    /// Err says why it is not `program` of this user's.
    pub fn check(&self, program: &Path) -> Result<(), String> {
        // SAFETY: getuid has no preconditions.
        let own = unsafe { libc::getuid() };
        if self.uid != own {
            return Err(format!("it belongs to the user {}", self.uid));
        }
        if !runs(self.pid, program) {
            return Err(format!("process {} is not Kodare", self.pid));
        }
        Ok(())
    }
}

/// Whether the process runs the program at that path. One that was replaced by an update still counts.
fn runs(pid: u32, program: &Path) -> bool {
    let Some(exe) = process::exe(pid) else {
        return false;
    };
    if exe == program {
        // The same file too: another mount namespace has other files at the same paths.
        let file = |path: &Path| os::identity(&path.canonicalize().ok()?);
        return std::fs::metadata(format!("/proc/{pid}/exe"))
            .ok()
            .map(|m| {
                use std::os::unix::fs::MetadataExt;
                (m.dev(), m.ino())
            })
            .is_some_and(|running| file(program) == Some(running));
    }
    let mut replaced = program.as_os_str().to_owned();
    replaced.push(" (deleted)");
    // Its file cannot be compared any more, so it must see the files that this process sees.
    exe.as_os_str() == replaced
        && files_seen_by(pid).is_some_and(|f| files_seen_by(std::process::id()) == Some(f))
}

/// The mount namespace.
fn files_seen_by(pid: u32) -> Option<PathBuf> {
    std::fs::read_link(format!("/proc/{pid}/ns/mnt")).ok()
}

/// Whether `pid` was started from one of `shells`: what runs in a terminal is not the window that shows it.
pub fn below(table: &[Row], pid: u32, shells: &[u32]) -> bool {
    let mut at = pid;
    // A table that was read while processes ended may name a parent twice.
    for _ in 0..table.len() {
        if shells.contains(&at) {
            return true;
        }
        match table.iter().find(|(pid, ..)| *pid == at) {
            Some((_, parent, _)) if *parent > 1 => at = *parent,
            _ => return false,
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn mode(path: &Path) -> u32 {
        std::fs::symlink_metadata(path)
            .unwrap()
            .permissions()
            .mode()
            & 0o777
    }

    fn private() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        os::set_mode(dir.path(), 0o700).unwrap();
        dir
    }

    fn own_program() -> PathBuf {
        process::exe(std::process::id()).unwrap()
    }

    #[test]
    fn the_socket_and_its_folder_are_closed_to_others() {
        let runtime = private();
        let place = Place::new(runtime.path(), "app.kodare.Test").unwrap();
        let door = Door::open(place.clone()).unwrap().unwrap();
        assert_eq!(mode(place.socket()), 0o600);
        assert_eq!(mode(place.socket().parent().unwrap()), 0o700);
        drop(door);
        assert!(!place.socket().exists());
    }

    #[test]
    fn a_runtime_folder_open_to_others_is_refused() {
        let runtime = private();
        os::set_mode(runtime.path(), 0o755).unwrap();
        assert!(Place::new(runtime.path(), "app.kodare.Test").is_err());
    }

    #[test]
    fn a_folder_that_is_a_link_is_refused() {
        let (runtime, other) = (private(), private());
        std::os::unix::fs::symlink(other.path(), runtime.path().join("kodare")).unwrap();
        assert!(Place::new(runtime.path(), "app.kodare.Test").is_err());
    }

    #[test]
    fn there_is_one_service_and_a_killed_ones_socket_is_taken_over() {
        let runtime = private();
        let place = Place::new(runtime.path(), "app.kodare.Test").unwrap();
        // What a killed one leaves.
        drop(UnixListener::bind(place.socket()).unwrap());
        // A child of another test, before its exec, still has the socket.
        for _ in 0..200 {
            if place.connect().is_err() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        assert!(place.connect().is_err());
        let first = Door::open(place.clone()).unwrap().unwrap();
        assert!(Door::open(place.clone()).unwrap().is_none());
        assert!(
            place.connect().is_ok(),
            "the first one's socket is left alone"
        );
        drop(first);
        assert!(Door::open(place).unwrap().is_some());
    }

    #[test]
    fn the_peer_is_known_by_its_user_and_its_program() {
        let runtime = private();
        let place = Place::new(runtime.path(), "app.kodare.Test").unwrap();
        let door = Door::open(place.clone()).unwrap().unwrap();
        let window = place.connect().unwrap();
        let seen = Peer::of(&door.accept().unwrap()).unwrap();
        assert_eq!(seen.pid, std::process::id());
        assert_eq!(seen.check(&own_program()), Ok(()));
        // The window asks the same of the service.
        assert_eq!(Peer::of(&window).unwrap(), seen);
        assert!(seen.check(Path::new("/bin/sh")).is_err());
        let another = Peer {
            uid: seen.uid + 1,
            ..seen
        };
        assert!(another.check(&own_program()).unwrap_err().contains("user"));
    }
}

//! A terminal whose PTY is the host's, for a Kodare in a Flatpak sandbox (TASK-000124).
//!
//! A PTY opened in the sandbox belongs to the sandbox's devpts instance: on the host its `/dev/pts/N` is another
//! terminal or none, so the host shell's `tty` fails ("ttyname error: No such device"), `GPG_TTY` is empty and `ps`
//! shows `?`. Here the PTY is opened **on the host** instead, by a small helper run with the host's Python
//! (`/usr/bin/python3 -I -S -c` [`HELPER`]) through `flatpak-spawn --host --forward-fd=3`:
//!
//! 1. Kodare makes a socket pair and passes one end to the helper as its fd 3;
//! 2. the helper opens a PTY (the host's devpts), sets its size, forks the terminal's program as a new session with the
//!    PTY as its controlling terminal (the signal dispositions Python changes put back), sends Kodare the program's
//!    pid (the host's) and the master descriptor (`SCM_RIGHTS`), closes its own copy, and waits for the program,
//!    exiting with its status (128 + the signal);
//! 3. Kodare reads and writes the master as its own (a descriptor works across the namespaces), resizes it with
//!    `TIOCSWINSZ`, and asks the host about the processes as before (`platform::process`).
//!
//! Closing the master (the session dropped, or Kodare gone) hangs the host session up, as with a local PTY. Without
//! the host's Python, or when the helper does not hand the terminal over within [`HANDOVER_WAIT`], the session falls
//! back to a sandbox PTY (`platform::host::terminal_launch`), whose limits the README's Flatpak section names.
//!
//! Linux only (Flatpak).

use std::ffi::{OsStr, OsString};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use crate::platform::host;

/// The host's Python 3 (Fedora, Ubuntu, Debian, openSUSE desktops have it); an absolute path, never a `python3` found
/// on the user's `PATH`.
pub const PYTHON: &str = "/usr/bin/python3";

/// How long the helper may take to hand the terminal over (a cold Python start is ~100 ms).
pub const HANDOVER_WAIT: Duration = Duration::from_secs(5);

/// The descriptor the helper gets its end of the socket pair as.
pub const SOCKET_FD: RawFd = 3;

/// The helper (Python 3.3 or newer; standard library only). Arguments: rows, columns, the program and its arguments.
/// Python ignores SIGPIPE and SIGXFSZ, which an `exec` keeps: they are put back for the program.
pub const HELPER: &str = r#"import array, fcntl, os, signal, socket, struct, sys, termios
rows, cols, argv = int(sys.argv[1]), int(sys.argv[2]), sys.argv[3:]
sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM, 0, 3)
master, slave = os.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
pid = os.fork()
if pid == 0:
    try:
        os.close(master)
        sock.close()
        os.setsid()
        fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
        for fd in (0, 1, 2):
            os.dup2(slave, fd)
        if slave > 2:
            os.close(slave)
        for s in (signal.SIGPIPE, signal.SIGXFSZ, signal.SIGINT):
            signal.signal(s, signal.SIG_DFL)
        os.execvp(argv[0], argv)
    except BaseException as e:
        os.write(2, ("kodare: could not start %s: %s\r\n" % (argv[0], e)).encode("utf-8", "replace"))
    os._exit(127)
os.close(slave)
signal.signal(signal.SIGINT, signal.SIG_DFL)
sock.sendmsg([("%d\n" % pid).encode()], [(socket.SOL_SOCKET, socket.SCM_RIGHTS, array.array("i", [master]))])
sock.close()
os.close(master)
status = os.waitpid(pid, 0)[1]
os._exit(128 + os.WTERMSIG(status) if os.WIFSIGNALED(status) else os.WEXITSTATUS(status))
"#;

/// A terminal on the host's PTY.
pub struct Hosted {
    /// The PTY's master (the host's devpts).
    pub master: OwnedFd,
    /// The program's process id on the host (its session and process group).
    pub pid: i32,
    /// `flatpak-spawn` here (natively in tests: the helper); exits with the program.
    pub child: Child,
}

/// The helper's command line: `-I -S -c HELPER <rows> <cols> <program> <args…>`.
pub fn helper_args(program: &OsStr, args: &[OsString], rows: u16, cols: u16) -> Vec<OsString> {
    let mut out: Vec<OsString> = vec![
        "-I".into(),
        "-S".into(),
        "-c".into(),
        HELPER.into(),
        rows.max(1).to_string().into(),
        cols.max(1).to_string().into(),
        program.to_owned(),
    ];
    out.extend(args.iter().cloned());
    out
}

/// `launch` with `flatpak-spawn`'s option that passes [`SOCKET_FD`] on to the host process, among its options (before
/// the program); a launch here is left as it is (the descriptor is inherited).
pub fn with_forwarded_socket(mut launch: host::Launch) -> host::Launch {
    if launch.program == OsStr::new(host::FLATPAK_SPAWN) {
        let at = launch
            .args
            .iter()
            .position(|a| !a.as_encoded_bytes().starts_with(b"--"))
            .unwrap_or(launch.args.len());
        launch
            .args
            .insert(at, format!("--forward-fd={SOCKET_FD}").into());
    }
    launch
}

/// Starts `program` with `args` in `cwd` with the environment changes `env` on the host's PTY, sized `rows` × `cols`.
/// None: no Python on the host, or the helper did not hand the terminal over (the caller uses a sandbox PTY then).
pub fn spawn(
    program: &OsStr,
    args: &[OsString],
    cwd: &Path,
    env: Vec<(OsString, Option<OsString>)>,
    rows: u16,
    cols: u16,
) -> Option<Hosted> {
    if !host::is_executable(Path::new(PYTHON)) {
        return None;
    }
    let launch = host::launch(
        OsStr::new(PYTHON),
        &helper_args(program, args, rows, cols),
        Some(cwd),
        env,
    );
    let hosted = start(&with_forwarded_socket(launch));
    if hosted.is_none() {
        crate::diag_warn!(
            "pty",
            "kodare: the host's {PYTHON} did not open a terminal on the host; this terminal uses the sandbox's"
        );
    }
    hosted
}

/// Runs `launch` (the helper, directly or through `flatpak-spawn`) with one end of a socket pair as fd [`SOCKET_FD`]
/// and waits up to [`HANDOVER_WAIT`] for the pid and the master. On failure the process is killed and reaped.
pub fn start(launch: &host::Launch) -> Option<Hosted> {
    let (ours, theirs) = socket_pair()?;
    let mut cmd = Command::new(&launch.program);
    cmd.args(&launch.args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if let Some(dir) = &launch.cwd {
        cmd.current_dir(dir);
    }
    for (k, v) in &launch.env {
        match v {
            Some(v) => cmd.env(k, v),
            None => cmd.env_remove(k),
        };
    }
    let raw = theirs.as_raw_fd();
    // SAFETY: only dup2/fcntl (async-signal-safe) between fork and exec.
    unsafe {
        cmd.pre_exec(move || {
            let ok = if raw == SOCKET_FD {
                libc::fcntl(raw, libc::F_SETFD, 0) == 0
            } else {
                libc::dup2(raw, SOCKET_FD) == SOCKET_FD
            };
            if ok {
                Ok(())
            } else {
                Err(std::io::Error::last_os_error())
            }
        });
    }
    let mut child = cmd.spawn().ok()?;
    drop(theirs);
    match receive(&ours, Instant::now() + HANDOVER_WAIT) {
        Some((pid, master)) => Some(Hosted { master, pid, child }),
        None => {
            let _ = child.kill();
            let _ = child.wait();
            None
        }
    }
}

/// A connected pair of Unix stream sockets, both close-on-exec.
fn socket_pair() -> Option<(OwnedFd, OwnedFd)> {
    let mut fds = [-1 as RawFd; 2];
    // SAFETY: socketpair writes two descriptors into the array on success.
    let r = unsafe {
        libc::socketpair(
            libc::AF_UNIX,
            libc::SOCK_STREAM | libc::SOCK_CLOEXEC,
            0,
            fds.as_mut_ptr(),
        )
    };
    if r != 0 {
        return None;
    }
    // SAFETY: both descriptors are new and owned here.
    Some(unsafe { (OwnedFd::from_raw_fd(fds[0]), OwnedFd::from_raw_fd(fds[1])) })
}

/// Reads "<pid>\n" and one descriptor from `sock` until `deadline`. None on EOF, a timeout, a malformed message or a
/// descriptor that is not a character device.
fn receive(sock: &OwnedFd, deadline: Instant) -> Option<(i32, OwnedFd)> {
    let fd = sock.as_raw_fd();
    let mut text: Vec<u8> = Vec::new();
    let mut master: Option<OwnedFd> = None;
    loop {
        if let (Some(_), Some(line)) = (&master, text.strip_suffix(b"\n")) {
            let pid = std::str::from_utf8(line)
                .ok()?
                .parse::<i32>()
                .ok()
                .filter(|p| *p > 0)?;
            let m = master?;
            return is_char_device(&m).then_some((pid, m));
        }
        if text.len() > 32 {
            return None;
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
        let ms = i32::try_from(left.as_millis().max(1)).unwrap_or(i32::MAX);
        // SAFETY: poll on one valid pollfd.
        let r = unsafe { libc::poll(&mut pfd, 1, ms) };
        if r < 0 {
            if std::io::Error::last_os_error().kind() == std::io::ErrorKind::Interrupted {
                continue;
            }
            return None;
        }
        if r == 0 {
            return None;
        }
        let (bytes, fds) = recv_with_fds(fd)?;
        if bytes.is_empty() {
            return None;
        }
        text.extend_from_slice(&bytes);
        for f in fds {
            // The first descriptor; any further one is closed.
            master.get_or_insert(f);
        }
    }
}

/// One `recvmsg`: the bytes read (none at EOF) and the descriptors received (close-on-exec). None on an error.
fn recv_with_fds(fd: RawFd) -> Option<(Vec<u8>, Vec<OwnedFd>)> {
    let mut buf = [0u8; 64];
    let mut iov = libc::iovec {
        iov_base: buf.as_mut_ptr().cast(),
        iov_len: buf.len(),
    };
    // Room for a few descriptors, aligned for cmsghdr.
    let mut control = [0u64; 8];
    // SAFETY: a zeroed msghdr is valid; the pointers set below outlive the call.
    let mut msg: libc::msghdr = unsafe { std::mem::zeroed() };
    msg.msg_iov = &mut iov;
    msg.msg_iovlen = 1;
    msg.msg_control = control.as_mut_ptr().cast();
    msg.msg_controllen = std::mem::size_of_val(&control) as _;
    let n = loop {
        // SAFETY: recvmsg into the buffers described by msg.
        let n = unsafe { libc::recvmsg(fd, &mut msg, libc::MSG_CMSG_CLOEXEC) };
        if n >= 0 {
            break n as usize;
        }
        if std::io::Error::last_os_error().kind() != std::io::ErrorKind::Interrupted {
            return None;
        }
    };
    let mut fds = Vec::new();
    // SAFETY: walks the control messages recvmsg wrote, within msg_controllen.
    unsafe {
        let mut c = libc::CMSG_FIRSTHDR(&msg);
        while !c.is_null() {
            if (*c).cmsg_level == libc::SOL_SOCKET && (*c).cmsg_type == libc::SCM_RIGHTS {
                let data = libc::CMSG_DATA(c).cast::<libc::c_int>();
                let len = (*c).cmsg_len as usize - libc::CMSG_LEN(0) as usize;
                for i in 0..len / std::mem::size_of::<libc::c_int>() {
                    let raw = std::ptr::read_unaligned(data.add(i));
                    if raw >= 0 {
                        fds.push(OwnedFd::from_raw_fd(raw));
                    }
                }
            }
            c = libc::CMSG_NXTHDR(&msg, c);
        }
    }
    if msg.msg_flags & libc::MSG_CTRUNC != 0 {
        return None;
    }
    Some((buf[..n.min(buf.len())].to_vec(), fds))
}

fn is_char_device(fd: &OwnedFd) -> bool {
    // SAFETY: fstat into a zeroed stat on a valid descriptor.
    let mut st: libc::stat = unsafe { std::mem::zeroed() };
    unsafe {
        libc::fstat(fd.as_raw_fd(), &mut st) == 0 && st.st_mode & libc::S_IFMT == libc::S_IFCHR
    }
}

/// Sets the size of the PTY whose master is `fd` (the kernel sends SIGWINCH to its foreground process group).
pub fn resize(fd: &OwnedFd, rows: u16, cols: u16) -> std::io::Result<()> {
    let ws = libc::winsize {
        ws_row: rows.max(1),
        ws_col: cols.max(1),
        ws_xpixel: 0,
        ws_ypixel: 0,
    };
    // SAFETY: TIOCSWINSZ with a valid winsize on a valid descriptor.
    if unsafe { libc::ioctl(fd.as_raw_fd(), libc::TIOCSWINSZ, &ws) } == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn os(v: &[&str]) -> Vec<OsString> {
        v.iter().map(OsString::from).collect()
    }

    #[test]
    fn the_socket_is_forwarded_among_flatpak_spawns_options() {
        let launch = host::launch_at(
            host::Place::Host,
            OsStr::new(PYTHON),
            &os(&["-I", "-c", "x"]),
            Some(Path::new("/home/u")),
            vec![("PS1".into(), Some("> ".into()))],
        );
        let l = with_forwarded_socket(launch);
        assert_eq!(
            l.args,
            os(&[
                "--host",
                "--watch-bus",
                "--directory=/home/u",
                "--env=PS1=> ",
                "--forward-fd=3",
                PYTHON,
                "-I",
                "-c",
                "x",
            ])
        );
        let here = with_forwarded_socket(host::launch_at(
            host::Place::Here,
            OsStr::new(PYTHON),
            &os(&["-c", "x"]),
            None,
            vec![],
        ));
        assert_eq!(here.args, os(&["-c", "x"]));
    }

    #[test]
    fn the_helper_arguments_carry_the_size_and_the_program() {
        assert_eq!(
            helper_args(OsStr::new("/bin/bash"), &os(&["-l"]), 0, 120),
            os(&["-I", "-S", "-c", HELPER, "1", "120", "/bin/bash", "-l"])
        );
    }

    /// Reads from the master until `want` is seen or 5 s pass.
    fn read_until(master: &OwnedFd, want: &str) -> String {
        let mut out = Vec::new();
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline && !String::from_utf8_lossy(&out).contains(want) {
            let mut pfd = libc::pollfd {
                fd: master.as_raw_fd(),
                events: libc::POLLIN,
                revents: 0,
            };
            // SAFETY: poll and read on a valid descriptor into a valid buffer.
            unsafe {
                if libc::poll(&mut pfd, 1, 100) > 0 {
                    let mut buf = [0u8; 4096];
                    let n = libc::read(master.as_raw_fd(), buf.as_mut_ptr().cast(), buf.len());
                    if n <= 0 {
                        break;
                    }
                    out.extend_from_slice(&buf[..n as usize]);
                }
            }
        }
        String::from_utf8_lossy(&out).into_owned()
    }

    #[test]
    fn the_helper_hands_over_a_named_terminal_with_the_program_as_its_session_leader() {
        if !Path::new(PYTHON).exists() {
            eprintln!("skipped: no {PYTHON}");
            return;
        }
        // Natively: the helper is the child; the same exchange as through flatpak-spawn.
        // Field 6 of /proc/<pid>/stat is the session id (the comm, "sh", has no spaces). PS1 is read from the
        // environment the program was started with: a non-interactive bash (`/bin/sh` on Fedora) unsets its own.
        let script = "printf 'tty=%s pid=%s sid=%s size=%s %s\\n' \"$(tty)\" $$ \
                      \"$(cut -d' ' -f6 /proc/$$/stat)\" \"$(stty size)\" \
                      \"$(tr '\\0' '\\n' </proc/$$/environ | grep '^PS1=')\"; \
                      read -r line; exit 7";
        let launch = host::launch_at(
            host::Place::Here,
            OsStr::new(PYTHON),
            &helper_args(OsStr::new("/bin/sh"), &os(&["-c", script]), 33, 101),
            Some(Path::new("/")),
            vec![("PS1".into(), Some("> ".into()))],
        );
        let mut h = start(&with_forwarded_socket(launch)).expect("handed over");
        let out = read_until(&h.master, "PS1=");
        assert!(out.contains("tty=/dev/pts/"), "{out}");
        assert!(
            out.contains(&format!("pid={} sid={}", h.pid, h.pid)),
            "{out}"
        );
        assert!(out.contains("size=33 101"), "{out}");
        assert!(out.contains("PS1=> "), "{out}");
        resize(&h.master, 40, 90).unwrap();
        // SAFETY: write to a valid descriptor.
        unsafe { libc::write(h.master.as_raw_fd(), b"x\n".as_ptr().cast(), 2) };
        let status = h.child.wait().unwrap();
        assert_eq!(status.code(), Some(7));
    }

    #[test]
    fn a_program_that_cannot_start_is_reported_in_the_terminal() {
        if !Path::new(PYTHON).exists() {
            return;
        }
        let launch = host::launch_at(
            host::Place::Here,
            OsStr::new(PYTHON),
            &helper_args(OsStr::new("/nonexistent/kodare-shell"), &[], 24, 80),
            None,
            vec![],
        );
        let mut h = start(&launch).expect("handed over");
        let out = read_until(&h.master, "could not start");
        assert!(
            out.contains("could not start /nonexistent/kodare-shell"),
            "{out}"
        );
        assert_eq!(h.child.wait().unwrap().code(), Some(127));
    }

    #[test]
    fn a_helper_that_hands_nothing_over_is_reaped() {
        let launch = host::launch_at(
            host::Place::Here,
            OsStr::new("/bin/sh"),
            &os(&["-c", "exit 0"]),
            None,
            vec![],
        );
        assert!(start(&launch).is_none());
    }

    #[test]
    fn the_master_must_be_a_terminal_and_the_pid_a_number() {
        // Text but no descriptor, then EOF.
        let (a, b) = socket_pair().unwrap();
        // SAFETY: write to a valid descriptor.
        unsafe { libc::write(b.as_raw_fd(), b"12\n".as_ptr().cast(), 3) };
        drop(b);
        assert!(receive(&a, Instant::now() + Duration::from_secs(1)).is_none());
        // A descriptor that is not a terminal (the socket itself).
        let (a, b) = socket_pair().unwrap();
        let (x, _y) = socket_pair().unwrap();
        let mut ids = [x.as_raw_fd()];
        send_fd(&b, b"12\n", &mut ids);
        assert!(receive(&a, Instant::now() + Duration::from_secs(1)).is_none());
        // A terminal but no number.
        let (a, b) = socket_pair().unwrap();
        // SAFETY: opening a PTY master by path; closed by OwnedFd.
        let raw = unsafe {
            libc::open(
                c"/dev/ptmx".as_ptr(),
                libc::O_RDWR | libc::O_NOCTTY | libc::O_CLOEXEC,
            )
        };
        assert!(raw >= 0, "{}", std::io::Error::last_os_error());
        // SAFETY: a new descriptor owned here.
        let ptmx = unsafe { OwnedFd::from_raw_fd(raw) };
        let mut ids = [ptmx.as_raw_fd()];
        send_fd(&b, b"x\n", &mut ids);
        assert!(receive(&a, Instant::now() + Duration::from_secs(1)).is_none());
        // Both: received.
        let (a, b) = socket_pair().unwrap();
        send_fd(&b, b"42\n", &mut ids);
        let (pid, m) = receive(&a, Instant::now() + Duration::from_secs(1)).unwrap();
        assert_eq!(pid, 42);
        assert!(is_char_device(&m));
        // A timeout when nothing comes.
        let (a, _b) = socket_pair().unwrap();
        assert!(receive(&a, Instant::now() + Duration::from_millis(50)).is_none());
    }

    /// Sends `text` with the descriptors `fds` over `sock` (SCM_RIGHTS), as the helper does.
    fn send_fd(sock: &OwnedFd, text: &[u8], fds: &mut [RawFd; 1]) {
        let mut iov = libc::iovec {
            iov_base: text.as_ptr() as *mut libc::c_void,
            iov_len: text.len(),
        };
        let mut control = [0u64; 8];
        // SAFETY: builds one SCM_RIGHTS control message inside `control` and sends it.
        unsafe {
            let mut msg: libc::msghdr = std::mem::zeroed();
            msg.msg_iov = &mut iov;
            msg.msg_iovlen = 1;
            msg.msg_control = control.as_mut_ptr().cast();
            msg.msg_controllen = libc::CMSG_SPACE(std::mem::size_of::<libc::c_int>() as u32) as _;
            let c = libc::CMSG_FIRSTHDR(&msg);
            (*c).cmsg_level = libc::SOL_SOCKET;
            (*c).cmsg_type = libc::SCM_RIGHTS;
            (*c).cmsg_len = libc::CMSG_LEN(std::mem::size_of::<libc::c_int>() as u32) as _;
            std::ptr::write_unaligned(libc::CMSG_DATA(c).cast::<libc::c_int>(), fds[0]);
            assert!(libc::sendmsg(sock.as_raw_fd(), &msg, 0) > 0);
        }
    }
}

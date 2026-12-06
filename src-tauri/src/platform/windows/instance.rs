//! The single-instance hand-over on Windows (TASK-000132). As on macOS (`platform/macos/instance.rs`), Kodare holds
//! both ends itself rather than using `tauri-plugin-single-instance`: the plugin answers before the running Kodare has
//! done anything, so a hung Kodare could not be told apart, and the hand-over's time limit and "end it" need the
//! running Kodare's pid. The channel is a named pipe, keyed like Linux's D-Bus name by the build's identity
//! (`cli::dbus_id`) and by the user (the pipe namespace is the whole machine's):
//! `\\.\pipe\kodare.<id>.<the user's SID>`.
//!
//! - [`listen`] (the running Kodare, from `setup`): creates the pipe's first instance with
//!   `FILE_FLAG_FIRST_PIPE_INSTANCE` (it fails when another process holds the name) and `PIPE_REJECT_REMOTE_CLIENTS`;
//!   the pipe's default access list lets only this user (and the system and administrators) open it for writing.
//!   A connection whose client is not this user (`GetNamedPipeClientProcessId`, its token) is dropped. The message is
//!   the plugin's (the folder, two NULs, the arguments joined by NULs) after its length (4 bytes, little-endian; a pipe
//!   has no half-close to end it); it goes to the same callback ([`crate::cli::on_second_instance`], which returns once
//!   the main thread has run it), and only then is one byte written back.
//! - [`hand_over`] (a second start, before Tauri): opens the pipe, checks that its server is this user's
//!   (`GetNamedPipeServerProcessId`, its token), lets it take the foreground (`AllowSetForegroundWindow`:
//!   `platform::activation`), writes the message and waits for that byte with the hand-over's time limit
//!   ([`crate::handover`]); unanswered, the dialog offers to wait or end the running Kodare — Windows has no SIGTERM, so
//!   it is ended at once (`TerminateProcess`; the dialog says unsaved work is lost).
//!
//! Nobody listening (no pipe) means this start is the first.

use std::fs::File;
use std::io::{Read, Write};
use std::os::windows::io::AsRawHandle;
use std::time::Duration;

use tauri::{AppHandle, Runtime};
use windows_sys::Win32::Foundation::{
    ERROR_PIPE_BUSY, ERROR_PIPE_CONNECTED, HANDLE, WAIT_OBJECT_0,
};
use windows_sys::Win32::Storage::FileSystem::{FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_ACCESS_DUPLEX};
use windows_sys::Win32::System::Pipes::{
    ConnectNamedPipe, CreateNamedPipeW, GetNamedPipeClientProcessId, GetNamedPipeServerProcessId,
    WaitNamedPipeW, PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE,
    PIPE_UNLIMITED_INSTANCES, PIPE_WAIT,
};
use windows_sys::Win32::System::Threading::{
    OpenProcess, TerminateProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE,
};

use super::win::{own_user, owned, raw, same_user, sid_string, wide};
use crate::handover::{hand_over_with, Choice, Outcome, ANSWER_WITHIN, END_GRACE};

/// The byte the running Kodare writes back once it has taken the command line.
const TAKEN: u8 = b'k';
/// The longest message read (a command line is far shorter).
const MAX_MESSAGE: u32 = 1 << 20;
/// How long a second start waits for a free instance of a busy pipe, and how often it tries.
const BUSY_WAIT_MS: u32 = 2000;
const BUSY_TRIES: u32 = 3;

/// The pipe of the build `dbus_id` for the user `sid` (characters other than letters, digits, `.`, `_` and `-` as
/// `_`, as the instance lock names them).
pub fn pipe_name(dbus_id: &str, sid: &str) -> String {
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
    format!(r"\\.\pipe\kodare.{safe}.{sid}")
}

/// [`pipe_name`] for this process's user.
fn this_pipe(dbus_id: &str) -> Option<String> {
    Some(pipe_name(dbus_id, &sid_string(&own_user()?)?))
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

/// [`message`] after its length (4 bytes, little-endian).
pub fn frame(body: &[u8]) -> Vec<u8> {
    let mut out = (body.len() as u32).to_le_bytes().to_vec();
    out.extend_from_slice(body);
    out
}

/// Opens the pipe `name` for a hand-over; None when nobody listens (or it stays busy).
fn connect(name: &str) -> Option<File> {
    for _ in 0..BUSY_TRIES {
        match std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(name)
        {
            Ok(file) => return Some(file),
            Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY as i32) => {
                let wide_name = wide(name);
                // SAFETY: a NUL-terminated pipe name; waits at most BUSY_WAIT_MS for a free instance.
                if unsafe { WaitNamedPipeW(wide_name.as_ptr(), BUSY_WAIT_MS) } == 0 {
                    return None;
                }
            }
            Err(_) => return None,
        }
    }
    None
}

/// Hands this start's command line to the running Kodare of `dbus_id` (see the module); [`Outcome::Start`] when
/// nobody listens, or when the pipe's server is not this user's.
pub fn hand_over(dbus_id: &str, ask: impl FnMut() -> Choice) -> Outcome {
    let Some(name) = this_pipe(dbus_id) else {
        return Outcome::Start;
    };
    let Some(mut pipe) = connect(&name) else {
        return Outcome::Start;
    };
    let mut pid: u32 = 0;
    // SAFETY: a connected pipe handle we own and a writable pid.
    let known = unsafe { GetNamedPipeServerProcessId(pipe.as_raw_handle(), &mut pid) } != 0;
    if !known || !same_user(pid) {
        return Outcome::Start;
    }
    // The running Kodare may take the foreground when it raises its window (`platform::activation`).
    // SAFETY: a plain call with a pid.
    unsafe { windows_sys::Win32::UI::WindowsAndMessaging::AllowSetForegroundWindow(pid) };
    let args: Vec<String> = std::env::args_os()
        .map(|a| a.to_string_lossy().into_owned())
        .collect();
    let cwd = std::env::current_dir()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    let body = frame(&message(&cwd, &args));
    let call = move || {
        pipe.write_all(&body).map_err(|e| e.to_string())?;
        let mut answer = [0u8; 1];
        match pipe.read(&mut answer) {
            Ok(1) if answer[0] == TAKEN => Ok(()),
            Ok(_) => Err("the running Kodare closed the connection".into()),
            Err(e) => Err(e.to_string()),
        }
    };
    hand_over_with(call, ANSWER_WITHIN, ask, || end_process(pid))
}

/// Whether a Kodare of an older identity runs (TASK-000043): never on Windows, whose first build already has the
/// current identity.
pub fn running(_dbus_id: &str) -> bool {
    false
}

/// A new instance of the pipe `name` (the first one with `FILE_FLAG_FIRST_PIPE_INSTANCE`).
fn create_instance(name: &[u16], first: bool) -> std::io::Result<File> {
    let open_mode = PIPE_ACCESS_DUPLEX
        | if first {
            FILE_FLAG_FIRST_PIPE_INSTANCE
        } else {
            0
        };
    // SAFETY: a NUL-terminated name; default security (this user, the system and administrators may write).
    let h: HANDLE = unsafe {
        CreateNamedPipeW(
            name.as_ptr(),
            open_mode,
            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
            PIPE_UNLIMITED_INSTANCES,
            4096,
            4096,
            0,
            std::ptr::null(),
        )
    };
    // SAFETY: a fresh pipe handle that nothing else owns.
    unsafe { owned(h) }
        .map(File::from)
        .ok_or_else(std::io::Error::last_os_error)
}

/// Waits for a client on `instance`.
fn accept(instance: &File) -> bool {
    // SAFETY: a pipe instance we own; synchronous (no OVERLAPPED).
    let ok = unsafe { ConnectNamedPipe(instance.as_raw_handle(), std::ptr::null_mut()) } != 0;
    ok || std::io::Error::last_os_error().raw_os_error() == Some(ERROR_PIPE_CONNECTED as i32)
}

/// Listens for later starts of this build (see the module). The error says why a second start will not reach this
/// Kodare (it then refuses to start beside it: the instance lock).
pub fn listen<R: Runtime>(app: &AppHandle<R>, dbus_id: &str) -> Result<(), String> {
    let name =
        this_pipe(dbus_id).ok_or("cannot read this user's identity for the hand-over pipe")?;
    let wide_name = wide(&name);
    let first = create_instance(&wide_name, true).map_err(|e| format!("{name}: {e}"))?;
    let app = app.clone();
    std::thread::Builder::new()
        .name("kodare-handover".into())
        .spawn(move || {
            let mut instance = Some(first);
            loop {
                let current = match instance.take() {
                    Some(i) => i,
                    None => match create_instance(&wide_name, false) {
                        Ok(i) => i,
                        Err(e) => {
                            crate::diag_warn!(
                                "handover",
                                "kodare: the hand-over pipe stopped: {e}"
                            );
                            return;
                        }
                    },
                };
                if !accept(&current) {
                    continue;
                }
                let app = app.clone();
                let _ = std::thread::Builder::new()
                    .name("kodare-handover-1".into())
                    .spawn(move || serve(&app, current));
            }
        })
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// One hand-over: the client's user, the message, the callback (which returns once the main thread has run it), then
/// the answer. A client that stalls holds only this thread.
fn serve<R: Runtime>(app: &AppHandle<R>, mut pipe: File) {
    let mut pid: u32 = 0;
    // SAFETY: a connected pipe instance we own and a writable pid.
    let known = unsafe { GetNamedPipeClientProcessId(pipe.as_raw_handle(), &mut pid) } != 0;
    if !known || !same_user(pid) {
        return;
    }
    let mut len = [0u8; 4];
    if pipe.read_exact(&mut len).is_err() {
        return;
    }
    let len = u32::from_le_bytes(len);
    if len > MAX_MESSAGE {
        return;
    }
    let mut bytes = vec![0u8; len as usize];
    if pipe.read_exact(&mut bytes).is_err() {
        return;
    }
    let (cwd, args) = parse(&bytes);
    crate::cli::on_second_instance(app, args, cwd);
    let _ = pipe.write_all(&[TAKEN]);
    // The byte is read before the pipe closes.
    let _ = pipe.flush();
    let _ = pipe.sync_all();
}

/// Ends `pid` (the pipe's server, this user's; never this process) at once — Windows has no SIGTERM — and waits up to
/// [`END_GRACE`] for it to be gone; true then, so this start can take over.
fn end_process(pid: u32) -> bool {
    if pid == 0 || pid == std::process::id() {
        return false;
    }
    crate::diag_warn!(
        "handover",
        "kodare: ending the unresponsive Kodare (pid {pid}) at the user's request"
    );
    // SAFETY: OpenProcess has no memory preconditions; its handle is fresh and ours.
    let Some(h) = (unsafe { owned(OpenProcess(PROCESS_TERMINATE | PROCESS_SYNCHRONIZE, 0, pid)) })
    else {
        return false;
    };
    // SAFETY: a process handle opened with PROCESS_TERMINATE.
    if unsafe { TerminateProcess(raw(&h), 1) } == 0 {
        return false;
    }
    let wait = u32::try_from(END_GRACE.as_millis()).unwrap_or(u32::MAX);
    // SAFETY: a process handle opened with SYNCHRONIZE.
    let gone = unsafe { WaitForSingleObject(raw(&h), wait) } == WAIT_OBJECT_0;
    if gone {
        // Its pipe and instance lock go with it; a short moment for the system to release them.
        std::thread::sleep(Duration::from_millis(100));
    }
    gone
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_pipe_per_build_and_user() {
        assert_eq!(
            pipe_name("app.kodare.Kodare", "S-1-5-21-1-2-3-1001"),
            r"\\.\pipe\kodare.app.kodare.Kodare.S-1-5-21-1-2-3-1001"
        );
        assert_ne!(
            pipe_name("app.kodare.Kodare", "S-1"),
            pipe_name("app.kodare.Kodare.dev", "S-1")
        );
        assert_eq!(pipe_name("a/b c", "S-1"), r"\\.\pipe\kodare.a_b_c.S-1");
        assert!(this_pipe("app.kodare.Kodare").is_some_and(|n| n.contains(".S-1-")));
    }

    #[test]
    fn the_message_reads_back() {
        let bytes = message(r"C:\Users\a", &["kodare".into(), r"C:\p".into()]);
        assert_eq!(bytes, b"C:\\Users\\a\0\0kodare\0C:\\p".to_vec());
        assert_eq!(
            parse(&bytes),
            (r"C:\Users\a".into(), vec!["kodare".into(), r"C:\p".into()])
        );
        assert_eq!(parse(b"C:\\x"), (r"C:\x".into(), vec![]));
        assert_eq!(frame(b"abc"), b"\x03\0\0\0abc".to_vec());
    }
}

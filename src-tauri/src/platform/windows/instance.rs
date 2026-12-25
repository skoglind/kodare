//! The hand-over over a named pipe of Kodare's own: `tauri-plugin-single-instance` answers before
//! the running Kodare has done anything, so one that hangs could not be told apart.
//! - The pipe namespace is the whole machine's: the name carries the user's SID, the first instance
//!   fails when another process holds the name, remote clients are rejected, and each end checks
//!   that the other runs as this user.
//! - The message comes after its length (4 bytes, little-endian), as a pipe has no
//!   half-close; one byte is written back only once the main thread has run it.
//! - No pipe means this start is the first.

use std::fs::File;
use std::io::{Read, Write};
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::AsRawHandle;
use std::time::Duration;

use tauri::AppHandle;
use windows_sys::Win32::Foundation::{
    ERROR_PIPE_BUSY, ERROR_PIPE_CONNECTED, HANDLE, WAIT_OBJECT_0,
};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_ACCESS_DUPLEX, SECURITY_IDENTIFICATION,
};
use windows_sys::Win32::System::Pipes::{
    ConnectNamedPipe, CreateNamedPipeW, GetNamedPipeClientProcessId, GetNamedPipeServerProcessId,
    WaitNamedPipeW, PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE,
    PIPE_UNLIMITED_INSTANCES, PIPE_WAIT,
};
use windows_sys::Win32::System::Threading::{
    OpenProcess, TerminateProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE,
};

use super::handover::{hand_over_with, message, parse, Choice, Outcome, ANSWER_WITHIN, END_GRACE};
use super::win::{own_user, owned, raw, same_user, sid_string, wide};
use super::SecondInstance;

/// For the system to release an ended process's pipe and lock.
const RELEASE_WAIT: Duration = Duration::from_millis(100);

/// Written back once the running Kodare has taken the command line.
const TAKEN: u8 = b'k';
/// A command line is far shorter.
const MAX_MESSAGE: u32 = 1 << 20;
/// For a free instance of a busy pipe.
const BUSY_WAIT_MS: u32 = 2000;
const BUSY_TRIES: u32 = 3;

/// Of the build `dbus_id` for the user `sid`.
pub fn pipe_name(dbus_id: &str, sid: &str) -> String {
    let safe = super::handover::safe_name(dbus_id);
    format!(r"\\.\pipe\kodare.{safe}.{sid}")
}

fn this_pipe(dbus_id: &str) -> Option<String> {
    Some(pipe_name(dbus_id, &sid_string(&own_user()?)?))
}

/// [`message`] after its length (4 bytes, little-endian).
pub fn frame(body: &[u8]) -> Vec<u8> {
    let mut out = (body.len() as u32).to_le_bytes().to_vec();
    out.extend_from_slice(body);
    out
}

/// None when nobody listens, or the pipe stays busy.
fn connect(name: &str) -> Option<File> {
    for _ in 0..BUSY_TRIES {
        match std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            // Whoever holds the name may only see who asks, not act as this user.
            .security_qos_flags(SECURITY_IDENTIFICATION)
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

/// [`Outcome::Start`] when nobody listens, or when the pipe's server is not this user's.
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

/// `first`: fails when another process holds the name.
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

fn accept(instance: &File) -> bool {
    // SAFETY: a pipe instance we own; synchronous (no OVERLAPPED).
    let ok = unsafe { ConnectNamedPipe(instance.as_raw_handle(), std::ptr::null_mut()) } != 0;
    ok || std::io::Error::last_os_error().raw_os_error() == Some(ERROR_PIPE_CONNECTED as i32)
}

/// The error says why a second start will not reach this Kodare; it then refuses to start beside
/// it, by the instance lock.
pub fn listen(
    app: &AppHandle,
    dbus_id: &str,
    second_instance: SecondInstance,
) -> Result<(), String> {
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
                    .spawn(move || serve(&app, second_instance, current));
            }
        })
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// The callback returns once the main thread has run the message; only then the answer. A client
/// that stalls holds only this thread.
fn serve(app: &AppHandle, second_instance: SecondInstance, mut pipe: File) {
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
    second_instance(app, args, cwd);
    let _ = pipe.write_all(&[TAKEN]);
    // The byte is read before the pipe closes.
    let _ = pipe.flush();
    let _ = pipe.sync_all();
}

/// `pid`: the pipe's server, this user's. At once, as Windows has no SIGTERM; true when it is gone
/// within [`END_GRACE`].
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
        std::thread::sleep(RELEASE_WAIT);
    }
    gone
}

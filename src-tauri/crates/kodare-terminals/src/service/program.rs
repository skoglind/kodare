//! `kodare-service`: the service as a program. Kodare starts it; it ends by itself.

use std::io::Read;
use std::sync::Arc;

use super::door::{Door, Place};
use super::known::Kodare;
use super::server::{keep_warning, Service, IDLE};
use super::{rules, watch};
use crate::platform::pipe::cloexec_pipe;
use crate::platform::terminal_scope::Group;

/// `name`: the build's, as on D-Bus. The exit code.
pub fn main(name: &str, build: &str) -> i32 {
    match run(name, build) {
        Ok(()) => 0,
        Err(e) => {
            eprintln!("kodare-service: {e}");
            1
        }
    }
}

fn run(name: &str, build: &str) -> std::io::Result<()> {
    let runtime = crate::platform::runtime_dir()
        .ok_or_else(|| std::io::Error::other("there is no runtime folder"))?;
    let kodare = Arc::new(Kodare::of(&std::env::current_exe()?));
    let Some(door) = Door::open(Place::new(&runtime, name)?)? else {
        // Two windows' starts at once: the first one serves both.
        return Ok(());
    };
    kodare_core::warn::log_to(keep_warning);
    let service = Service::new(build, kodare.clone(), Some(Group::kodare()));
    end_on_signals(&service)?;
    let (shown, id) = (service.clone(), name.to_owned());
    std::thread::Builder::new()
        .name("kodare-watch".into())
        .spawn(move || watch::follow(&shown, &id, &kodare))?;
    let ruled = service.clone();
    std::thread::Builder::new()
        .name("kodare-rules".into())
        .spawn(move || rules::follow(&ruled))?;
    service.run(door, IDLE);
    Ok(())
}

/// The end of the desktop session, or `kill`: the user did not close Kodare.
fn end_on_signals(service: &Arc<Service>) -> std::io::Result<()> {
    let (read_end, write_end) = cloexec_pipe(false)?;
    // As long as the process: a handler may run at any time.
    let to = std::os::fd::IntoRawFd::into_raw_fd(write_end);
    for signal in [libc::SIGTERM, libc::SIGHUP, libc::SIGINT] {
        // SAFETY: the action only calls write(2) on a descriptor that is never closed: async-signal-safe.
        unsafe {
            signal_hook_registry::register(signal, move || {
                let _ = libc::write(to, [1u8].as_ptr().cast(), 1);
            })
        }?;
    }
    let service = service.clone();
    let mut signals = std::fs::File::from(read_end);
    std::thread::Builder::new()
        .name("kodare-signals".into())
        .spawn(move || {
            if signals.read(&mut [0; 1]).is_ok() {
                service.end(false);
            }
        })?;
    Ok(())
}

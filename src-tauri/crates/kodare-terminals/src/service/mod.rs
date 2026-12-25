//! The terminals in a process of their own, which outlives the window: what the two say to each other (`frame`,
//! `messages`), who may connect (`door`, `known`), how a side sends (`link`), the service itself (`server`) and the window's
//! side of it (`client`), how it is started (`launch`, `program`), in an AppImage from copies (`copies`), how Claude Code saves
//! before its end (`saving`), the usage rules with no window (`rules`), and what is said of it with no window (`doing`, `tray`,
//! `notices`, `open`, all driven by `watch`). On Linux only so far.

#[cfg(target_os = "linux")]
pub mod client;
#[cfg(target_os = "linux")]
pub mod copies;
pub mod doing;
#[cfg(target_os = "linux")]
pub mod door;
pub mod frame;
#[cfg(target_os = "linux")]
pub mod known;
#[cfg(target_os = "linux")]
pub mod launch;
#[cfg(target_os = "linux")]
pub mod link;
pub mod messages;
#[cfg(target_os = "linux")]
pub mod notices;
#[cfg(target_os = "linux")]
pub mod open;
#[cfg(target_os = "linux")]
pub mod program;
#[cfg(target_os = "linux")]
pub mod rules;
#[cfg(target_os = "linux")]
mod saving;
#[cfg(target_os = "linux")]
pub mod server;
#[cfg(target_os = "linux")]
pub mod tray;
#[cfg(target_os = "linux")]
pub mod watch;

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use std::process::{Child, Command};

    /// "Text file busy" while a child of another test, before its exec, has the copy open as it was written.
    pub(super) fn started(cmd: &mut Command) -> Child {
        loop {
            match cmd.spawn() {
                Err(e) if e.kind() == std::io::ErrorKind::ExecutableFileBusy => {
                    std::thread::sleep(std::time::Duration::from_millis(5));
                }
                child => return child.unwrap(),
            }
        }
    }
}

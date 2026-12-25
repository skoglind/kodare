//! A session bus of a test's own.

use std::io::BufRead;
use std::process::{Child, Command, Stdio};
use std::sync::{Mutex, MutexGuard, PoisonError};

/// Without the system's services: the real desktop's would be started on it, and could take a picture of the
/// developer's screen.
const CONFIG: &str = r#"<busconfig>
  <type>session</type>
  <listen>unix:tmpdir=/tmp</listen>
  <policy context="default">
    <allow send_destination="*"/>
    <allow receive_sender="*"/>
    <allow own="*"/>
  </policy>
</busconfig>"#;

/// One at a time: its address is the whole process's. Ends when dropped.
pub struct Bus(Child, #[allow(dead_code)] MutexGuard<'static, ()>);

static TURN: Mutex<()> = Mutex::new(());

impl Drop for Bus {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// `DBUS_SESSION_BUS_ADDRESS` names it from now on. None: this machine has no `dbus-daemon`.
pub fn session_bus() -> Option<Bus> {
    let turn = TURN.lock().unwrap_or_else(PoisonError::into_inner);
    let config = std::env::temp_dir().join(format!("kodare-test-bus-{}.conf", std::process::id()));
    std::fs::write(&config, CONFIG).unwrap();
    let started = Command::new("dbus-daemon")
        .arg("--config-file")
        .arg(&config)
        .args(["--nofork", "--print-address"])
        .stdout(Stdio::piped())
        .spawn();
    let Ok(mut child) = started else {
        let _ = std::fs::remove_file(&config);
        crate::need_that(false, "dbus-daemon");
        return None;
    };
    let mut address = String::new();
    let out = child.stdout.take().unwrap();
    let bus = Bus(child, turn);
    std::io::BufReader::new(out)
        .read_line(&mut address)
        .unwrap();
    let _ = std::fs::remove_file(&config);
    std::env::set_var("DBUS_SESSION_BUS_ADDRESS", address.trim());
    Some(bus)
}

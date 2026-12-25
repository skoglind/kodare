//! A desktop notification when the computer is almost out of memory and no Kodare window has the focus: the system
//! may end programs before the user is back. Looked for here, as the page stops asking while its window is hidden.

use std::time::Duration;

use kodare_core::computer::Level;
use kodare_core::every::every;
use tauri::{AppHandle, Manager};

use crate::computer::Computer;
use crate::decisions::notify;
use crate::terminals::Terminals;

const TICK: Duration = Duration::from_secs(5);

/// Told once per shortage, by the page's own notice where a window has the focus.
#[derive(Debug, Default)]
struct Told(bool);

impl Told {
    /// Whether to send one now.
    fn step(&mut self, level: Level, focused: bool) -> bool {
        let critical = level == Level::Critical;
        let send = critical && !self.0 && !focused;
        self.0 = critical;
        send
    }
}

fn body(left: u64) -> String {
    let tenths = left * 10 / (1 << 30);
    format!(
        "{}.{} GB left. The system may end your agents or Kodare at any moment.",
        tenths / 10,
        tenths % 10
    )
}

pub fn start(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let mut told = Told::default();
        std::thread::sleep(TICK);
        every(
            "the watch on the memory",
            TICK,
            || true,
            || {
                let terminals = app.state::<Terminals>();
                let Some((level, left)) = app.state::<Computer>().rough_level(&terminals) else {
                    return;
                };
                if told.step(level, notify::kodare_focused(&app)) {
                    if let Err(e) = notify::memory_notify(&app, &body(left)) {
                        crate::diag_warn!("notify", "kodare: {e}");
                    }
                }
            },
        );
    });
}

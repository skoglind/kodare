//! What the user sees of the service without a window: the icon beside the clock as long as it runs, and a notice when Claude
//! Code asks or waits and no window is there to tell it.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use kodare_core::every::every;
use kodare_core::sync::lock;

use super::doing::{count, name};
use super::known::Kodare;
use super::messages::Listed;
use super::notices::Notices;
use super::open;
use super::server::Service;
use super::tray::bus::Icon;
use super::tray::decisions::Decisions;
use super::tray::face::{face, Action, Now, Window};
use crate::platform::notify::Notifier;
use crate::pty::followers::waits::{is_wanted, notice, plain, Waiting};

const LOOK: Duration = Duration::from_secs(1);

/// The project of each notice, for its click.
type Sent = Arc<Mutex<HashMap<u32, Option<PathBuf>>>>;

/// Why the last click opened nothing, for a notice: the click itself gets no answer.
type Failed = Arc<Mutex<Option<String>>>;

/// Until the service ends. `name`: the build's.
pub fn follow(service: &Arc<Service>, name: &str, kodare: &Arc<Kodare>) {
    let failed = Failed::default();
    let act: Arc<dyn Fn(Action, Option<String>) + Send + Sync> = {
        let (service, name) = (service.clone(), name.to_owned());
        let (kodare, failed) = (kodare.clone(), failed.clone());
        Arc::new(move |action, token| {
            let (service, name) = (service.clone(), name.clone());
            let (kodare, failed) = (kodare.clone(), failed.clone());
            // The desktop waits for the answer to its click.
            let ask = move |option, project| {
                let opened = kodare.to_open().and_then(|program| {
                    open::open(&program, &name, option, project, token).map_err(|e| e.to_string())
                });
                if let Err(why) = opened {
                    crate::diag_warn!("service", "kodare: Kodare could not be opened: {why}");
                    *lock(&failed) = Some(why);
                }
            };
            std::thread::spawn(move || match action {
                Action::Stop => service.end(true),
                Action::Open(which, project) => ask(which.option(), project),
                Action::Screenshot => ask(Some("--screenshot"), None),
            });
        })
    };
    let mut decisions = Decisions::default();
    let first = face(&[], |_| 0, Now::Alone);
    let mut icon = Icon::new(name, first, act.clone())
        .inspect_err(|e| {
            crate::diag_warn!("service", "kodare: no icon beside the clock: {e}");
        })
        .ok();
    let (mut notices, notifier, sent) = (Notices::default(), Notifier::default(), Sent::default());
    // `opens`: the project, by a click.
    let tell = |summary: &str, body: &str, opens: Option<Option<PathBuf>>| {
        let (act, of) = (act.clone(), sent.clone());
        let click = move |id| {
            if let Some(project) = lock(&of).remove(&id) {
                act(Action::Open(Window::Main, project), None);
            }
        };
        // The packages' entry: a service has none of its own.
        match notifier.send("app.kodare.Kodare", summary, body, click) {
            Ok(id) => {
                if let Some(project) = opens {
                    lock(&sent).insert(id, project);
                }
            }
            Err(e) => crate::diag_warn!("service", "kodare: no notice was sent: {e}"),
        }
    };
    let runs = || !service.is_stopped();
    every("the icon beside the clock", LOOK, runs, || {
        if let Some(why) = lock(&failed).take() {
            let (summary, body) = not_opened(&why);
            tell(summary, &body, None);
        }
        let all = service.list();
        if let Some(icon) = icon.as_mut() {
            icon.show(face(&all, |t| decisions.waiting(t), service.now()));
            icon.is_shown();
        }
        let left = service.left(&all);
        if !left.is_empty() {
            // Also when the notices of what waits are off: the user has just closed Kodare.
            let (summary, body) = goes_on(&left);
            tell(summary, &body, None);
        }
        for (t, waiting) in notices.due(&all, !service.has_windows(), wanted, Instant::now()) {
            let (summary, body) = notice(waiting, t.agent, &name_of(t));
            tell(&summary, &body, Some(t.project.root()));
        }
    });
}

/// The notice's summary and body.
fn not_opened(why: &str) -> (&'static str, String) {
    let what = "Your terminals go on. Start Kodare yourself to see them.";
    (
        "Kodare could not be opened",
        format!("{}. {what}", plain(why, 300)),
    )
}

fn goes_on(left: &[&Listed]) -> (&'static str, String) {
    let mut names: Vec<String> = left.iter().map(|t| name_of(t)).collect();
    names.sort();
    names.dedup();
    let body = format!(
        "{} in {}. Use the icon beside the clock to see or end them.",
        count(left.len()),
        names.join(", ")
    );
    ("Kodare is still running", body)
}

fn name_of(t: &Listed) -> String {
    name(&t.project.root().unwrap_or_default().to_string_lossy()).to_owned()
}

/// By the user's choice.
fn wanted(waiting: Waiting) -> bool {
    let config = kodare_core::xdg::config_dir();
    let loaded = kodare_core::settings::load(config.as_deref(), None);
    is_wanted(loaded.settings.claude.notify_waiting, waiting)
}

//! Before the user ends the service with no window open: each Claude Code brings its worklog up to date, as when a window
//! closes.

use std::path::PathBuf;
use std::sync::atomic::AtomicBool;

use super::messages::ProjectRef;
use crate::pty::claude_input::saving::{
    before_close, fingerprint, worklog_of, Saved, Worklog, WorklogAt,
};
use crate::terminals::Terminals;

struct Of {
    /// The manager's name for the project.
    key: String,
    root: PathBuf,
    at: WorklogAt,
}

fn of(key: &str, project: &ProjectRef) -> Option<Of> {
    let root = project.root()?;
    Some(Of {
        key: key.to_owned(),
        at: worklog_of(&root, &project.uuid)?,
        root,
    })
}

/// Of those in which Claude Code runs. Returns when each has saved or could not be asked, after two minutes, or once `stop`
/// is set.
pub fn save(terminals: &Terminals, projects: &[(String, ProjectRef)], stop: &AtomicBool) {
    let all: Vec<Of> = projects
        .iter()
        .filter_map(|(key, project)| of(key, project))
        .collect();
    let read: Vec<_> = all.iter().map(|o| || fingerprint(&o.at.file)).collect();
    let worklogs: Vec<Worklog> = all
        .iter()
        .zip(&read)
        .map(|(o, fingerprint)| Worklog {
            project: &o.key,
            root: &o.root,
            folder: &o.at.folder,
            fingerprint,
        })
        .collect();
    for (key, saved) in before_close(terminals, &worklogs, stop, &|_| ()) {
        let why = match saved {
            Saved::Saved => continue,
            Saved::NotWritten => "the worklog was not written".to_owned(),
            Saved::NotAsked(why) => why,
        };
        let root = all.iter().find(|o| o.key == key).map(|o| o.root.display());
        let root = root.map(|r| r.to_string()).unwrap_or_default();
        crate::diag_warn!(
            "service",
            "kodare: the agent in {root} ended without saving its status: {why}"
        );
    }
}

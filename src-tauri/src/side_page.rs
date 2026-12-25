//! What the pages of the Decision Inbox and the Tasks window are both sent, and how they are asked before they close.
//! Without a lock: each hub keeps it under the same lock as its own lists, which must agree with the projects here.

use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;

use crate::agent::AgentId;
use crate::inbox::OpenNow;
use crate::window_forms::KeepAsk;

/// Its session id, tab label, canonical root and the agent of its upper terminal.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SideProject {
    pub id: String,
    pub name: String,
    pub root: String,
    pub agent: AgentId,
    /// That one can be told nothing now, although Kodare could.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub deaf: bool,
}

/// Everything both pages need, whole, on every change. `Q`: what the window may be asked to show.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SideSnapshot<Q> {
    /// In tab order.
    pub projects: Vec<SideProject>,
    /// The main window's.
    pub active: Option<String>,
    /// The latest one.
    pub request: Option<Q>,
    pub always_on_top: bool,
    /// Grows each time a close waits for the user: the page asks once per value.
    pub close_asked: u64,
    /// Half-written text is kept as drafts.
    pub keep_drafts: bool,
    /// The latest.
    pub keep_asked: Option<KeepAsk>,
}

#[derive(Default)]
pub(crate) struct Side<Q> {
    page: SideSnapshot<Q>,
    seq: u64,
    listener: Option<Channel<SideSnapshot<Q>>>,
    started: bool,
    open_at_start: bool,
}

impl<Q: Clone + Serialize> Side<Q> {
    pub(crate) fn snapshot(&self) -> SideSnapshot<Q> {
        self.page.clone()
    }

    fn send(&mut self) {
        let snapshot = self.snapshot();
        let sent = self
            .listener
            .as_ref()
            .is_some_and(|channel| channel.send(snapshot).is_ok());
        if !sent {
            self.listener = None;
        }
    }

    pub(crate) fn has_project(&self, id: &str) -> bool {
        self.page.projects.iter().any(|p| p.id == id)
    }

    /// An active id that is not among `projects` counts as none.
    pub(crate) fn sync(&mut self, projects: Vec<SideProject>, active: Option<String>) {
        self.page.projects = projects;
        self.page.active = active.filter(|a| self.has_project(a));
        self.send();
    }

    pub(crate) fn set_always_on_top(&mut self, on: bool) {
        self.page.always_on_top = on;
        self.send();
    }

    pub(crate) fn set_keep_drafts(&mut self, on: bool) {
        self.page.keep_drafts = on;
        self.send();
    }

    /// False when no page listens.
    pub(crate) fn ask_keep(&mut self, ask: KeepAsk) -> bool {
        self.page.keep_asked = Some(ask);
        self.send();
        self.listener.is_some()
    }

    /// `request` gets its number, which grows. Says whether to open the window now or once Kodare has started.
    pub(crate) fn request(&mut self, request: impl FnOnce(u64) -> Q) -> OpenNow {
        self.seq += 1;
        self.page.request = Some(request(self.seq));
        self.send();
        if self.started {
            OpenNow::Now
        } else {
            self.open_at_start = true;
            OpenNow::AtStart
        }
    }

    /// From `setup`; true when a request arrived before: the window is to open now.
    pub(crate) fn start(&mut self) -> bool {
        self.started = true;
        std::mem::take(&mut self.open_at_start)
    }

    /// Gets the snapshot at once; replaces an earlier channel.
    pub(crate) fn listen(&mut self, channel: Channel<SideSnapshot<Q>>) {
        self.listener = Some(channel);
        self.send();
    }

    /// The page is reloading or the window closed. Each page counts the close questions from 0.
    pub(crate) fn page_loading(&mut self) {
        self.listener = None;
        self.page.close_asked = 0;
        self.page.keep_asked = None;
    }

    /// True when the window may close now. False: it holds text not known to be kept (`unsettled`) and its page was
    /// asked; it closes once that is kept, saved or discarded. A page that does not listen cannot ask: the window closes.
    pub(crate) fn close_requested(&mut self, unsettled: bool) -> bool {
        if !unsettled || self.listener.is_none() {
            return true;
        }
        self.page.close_asked += 1;
        self.send();
        // The page was gone after all: close.
        self.listener.is_none()
    }
}

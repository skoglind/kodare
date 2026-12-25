//! The main session's model and effort by the usage rules: what is typed next, and what the user had before. Pure:
//! the control reads the files, `pty::followers` types.
//!
//! `/model` and `/effort` also save the choice for new sessions, so what the user had is remembered until it is typed
//! back, in another project when this one was closed. The model goes before the effort on the way in, after it on the
//! way back, so an effort is saved for the level's model and not for the user's. What runs but was not typed is the
//! user's own choice: it stands until another row decides.

use kodare_core::usage_rules::{Choice, Choices, Quota};
use serde::{Deserialize, Serialize};

/// How long a typed command may take until the statusline tells what runs.
const SETTLES_MS: i64 = 3_000;
/// What `/model` and `/effort` take for "none of my own".
const DEFAULT_MODEL: &str = "default";
const DEFAULT_EFFORT: &str = "auto";
/// The one setting that runs two kinds of model in turn.
const PLANS_WITH_OPUS: &str = "opusplan";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Model,
    Effort,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Changed {
    pub value: String,
    /// Equal to `value` when nothing had to be typed.
    pub before: String,
    pub quota: Quota,
    pub from: u32,
    pub at: i64,
    /// The model that ran: an effort is saved for it.
    pub on: Option<String>,
}

impl Changed {
    fn by(&self, c: &Choice) -> bool {
        self.quota == c.quota && self.from == c.from && self.value == c.value
    }
}

/// For the page to type: `/model <to>` or `/effort <to>`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Switch {
    pub kind: Kind,
    pub to: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Offer {
    switch: Switch,
    /// What is remembered once it is typed; None: the user's own is back.
    then: Option<Changed>,
    typed: Option<i64>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MainRuns {
    #[serde(skip_serializing_if = "Option::is_none")]
    model: Option<Changed>,
    #[serde(skip_serializing_if = "Option::is_none")]
    effort: Option<Changed>,
    #[serde(skip)]
    offer: Option<Offer>,
}

/// As its statusline last said.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Running {
    /// The display name.
    pub model: Option<String>,
    pub effort: Option<String>,
    pub at: i64,
}

impl Running {
    fn of(&self, kind: Kind) -> Option<&str> {
        match kind {
            Kind::Model => self.model.as_deref(),
            Kind::Effort => self.effort.as_deref(),
        }
    }

    /// A model by its display name's first word ("Opus 5.5" is `opus`) or by its id (`claude-opus-5-5`).
    fn is(&self, kind: Kind, value: &str) -> bool {
        let Some(runs) = self.of(kind) else {
            return false;
        };
        let (runs, value) = (runs.trim().to_lowercase(), value.to_lowercase());
        let value = value.split('[').next().unwrap_or_default();
        runs == value
            || kind == Kind::Model
                && (runs.split_whitespace().next() == Some(value)
                    || value.strip_prefix("claude-") == Some(&runs.replace([' ', '.'], "-")))
    }
}

/// What Kodare changed in another project's session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Other {
    pub runs: MainRuns,
    /// The project is open: its own session goes back by itself.
    pub open: bool,
}

pub struct Look<'a> {
    pub chosen: &'a Choices,
    pub running: Option<&'a Running>,
    /// Claude Code's own setting for new sessions (`model`), read when needed.
    pub saved: &'a dyn Fn() -> Option<String>,
    pub others: &'a [Other],
    pub now: i64,
}

impl Look<'_> {
    fn choice(&self, kind: Kind) -> Option<&Choice> {
        match kind {
            Kind::Model => self.chosen.model.as_ref(),
            Kind::Effort => self.chosen.effort.as_ref(),
        }
    }
}

impl MainRuns {
    fn slot(&self, kind: Kind) -> Option<&Changed> {
        match kind {
            Kind::Model => self.model.as_ref(),
            Kind::Effort => self.effort.as_ref(),
        }
    }

    fn put(&mut self, kind: Kind, changed: Option<Changed>) {
        match kind {
            Kind::Model => self.model = changed,
            Kind::Effort => self.effort = changed,
        }
    }

    /// What the closed session changed is still to be put back.
    pub fn closed(self) -> Self {
        Self {
            offer: None,
            ..self
        }
    }

    /// For the hook.
    pub fn switch_to(&self) -> Option<String> {
        self.offer
            .as_ref()
            .filter(|o| o.switch.kind == Kind::Model)
            .map(|o| o.switch.to.clone())
    }

    /// Whether the user chose something else since the row did.
    fn by_hand(&self, kind: Kind, running: &Running) -> bool {
        self.slot(kind).is_some_and(|c| {
            running.at > c.at + SETTLES_MS
                && running.of(kind).is_some()
                && !running.is(kind, &c.value)
        })
    }

    /// Which of the two the user changed by hand while a row chooses it.
    pub fn kept(&self, look: &Look) -> Vec<Kind> {
        let Some(running) = look.running else {
            return Vec::new();
        };
        [Kind::Model, Kind::Effort]
            .into_iter()
            .filter(|k| look.choice(*k).is_some() && self.by_hand(*k, running))
            .collect()
    }

    /// What is to be typed now, if anything.
    pub fn step(&mut self, look: &Look) -> Option<Switch> {
        let running = look.running?;
        if let Some(offer) = &self.offer {
            let Switch { kind, to } = offer.switch.clone();
            match offer.typed {
                // The hook may still ask for it, and the statusline has not told yet.
                Some(at) if look.now - at < SETTLES_MS => return None,
                Some(_) => self.offer = None,
                // Typed, and seen before the page said so.
                None if offer.then.is_some() && running.is(kind, &to) => {
                    self.typed(kind, &to, look.now);
                    return None;
                }
                None => {}
            }
        }
        let order = if look.chosen.effort.is_some() {
            [Kind::Model, Kind::Effort]
        } else {
            [Kind::Effort, Kind::Model]
        };
        self.offer = order
            .into_iter()
            .find_map(|kind| self.next(kind, look, running));
        self.offer.as_ref().map(|o| o.switch.clone())
    }

    fn next(&mut self, kind: Kind, look: &Look, running: &Running) -> Option<Offer> {
        let by_hand = self.by_hand(kind, running);
        let slot = self.slot(kind).cloned();
        let offer = |to: String, then| {
            Some(Offer {
                switch: Switch { kind, to },
                then,
                typed: None,
            })
        };
        let Some(choice) = look.choice(kind) else {
            let Some(changed) = slot else {
                return offer(left_behind(kind, look, running)?, None);
            };
            if by_hand || changed.before == changed.value {
                self.put(kind, None);
                return None;
            }
            return offer(changed.before, None);
        };
        if slot.as_ref().is_some_and(|c| c.by(choice)) {
            return None;
        }
        running.of(kind)?;
        let before = match slot {
            Some(c) if !by_hand => c.before,
            _ => self.had(kind, look, running),
        };
        let changed = Changed {
            value: choice.value.clone(),
            before,
            quota: choice.quota,
            from: choice.from,
            at: look.now,
            on: running.model.clone(),
        };
        if running.is(kind, &choice.value) {
            self.put(kind, Some(changed));
            return None;
        }
        offer(choice.value.clone(), Some(changed))
    }

    /// As the command that brings it back takes it. Not the running model's id: that would pin new sessions to this
    /// version of it. A saved value that a row put there, here or in another project, is not the user's.
    fn had(&self, kind: Kind, look: &Look, running: &Running) -> String {
        let of_rows = |found: &dyn Fn(&Changed) -> bool| {
            look.others
                .iter()
                .filter_map(|o| o.runs.slot(kind))
                .chain(self.slot(kind))
                .find(|c| c.before != c.value && found(c))
                .map(|c| c.before.clone())
        };
        if kind == Kind::Effort {
            return of_rows(&|c| running.is(kind, &c.value) && c.on == running.model)
                .or_else(|| running.effort.clone())
                .unwrap_or_else(|| DEFAULT_EFFORT.into());
        }
        let Some(saved) = (look.saved)() else {
            return DEFAULT_MODEL.into();
        };
        if let Some(before) = of_rows(&|c| c.value == saved) {
            return before;
        }
        let name = running.model.as_deref().unwrap_or_default();
        let name = name
            .split_whitespace()
            .next()
            .unwrap_or_default()
            .to_lowercase();
        // Another kind than is saved: the session was started with it, or switched for itself only.
        let another = !saved.contains(&name) && saved != PLANS_WITH_OPUS;
        if another && name.bytes().all(|b| b.is_ascii_lowercase()) {
            name
        } else {
            saved
        }
    }

    /// True when that put back what the user had.
    pub fn typed(&mut self, kind: Kind, to: &str, now: i64) -> bool {
        let Some(offer) = self.offer.as_mut() else {
            return false;
        };
        if offer.typed.is_some() || offer.switch.kind != kind || offer.switch.to != to {
            return false;
        }
        offer.typed = Some(now);
        let then = offer.then.take().map(|c| Changed { at: now, ..c });
        let back = then.is_none();
        self.put(kind, then);
        back
    }

    /// It has been put back to `to` in another project.
    pub fn put_back(&mut self, kind: Kind, to: &str) {
        if self.slot(kind).is_some_and(|c| c.before == to) {
            self.put(kind, None);
        }
    }
}

/// What the user had before a row changed it in a project closed since: the new session here started with the row's.
fn left_behind(kind: Kind, look: &Look, running: &Running) -> Option<String> {
    let changed = look
        .others
        .iter()
        .filter(|o| !o.open)
        .filter_map(|o| o.runs.slot(kind))
        .find(|c| c.before != c.value && running.is(kind, &c.value))?;
    let still = match kind {
        Kind::Model => (look.saved)().as_ref() == Some(&changed.value),
        Kind::Effort => changed.on.is_none() || changed.on == running.model,
    };
    still.then(|| changed.before.clone())
}

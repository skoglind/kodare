use std::collections::BTreeSet;

use kodare_core::usage_rules::{Choice, Choices, Quota};
use kodare_lib::usage_control::UsageControl;
use kodare_lib::usage_model::{Kind, Look, MainRuns, Other, Running};

const T0: i64 = 1_800_000_000_000;
const MIN: i64 = 60_000;

fn choices(from: u32, model: &str, effort: &str) -> Choices {
    let choice = |v: &str| {
        (!v.is_empty()).then(|| Choice {
            value: v.into(),
            quota: Quota::FiveHour,
            from,
        })
    };
    Choices {
        model: choice(model),
        effort: choice(effort),
    }
}

/// Claude Code's side of it, played.
struct Session {
    main: MainRuns,
    model: &'static str,
    effort: &'static str,
    saved: Option<String>,
    others: Vec<Other>,
    now: i64,
}

impl Session {
    fn new(model: &'static str, effort: &'static str, saved: Option<&str>) -> Self {
        Self {
            main: MainRuns::default(),
            model,
            effort,
            saved: saved.map(str::to_owned),
            others: Vec::new(),
            now: T0,
        }
    }

    fn look<T>(&mut self, chosen: &Choices, f: impl FnOnce(&mut MainRuns, &Look) -> T) -> T {
        let running = Running {
            model: Some(self.model.into()),
            effort: (!self.effort.is_empty()).then(|| self.effort.into()),
            at: self.now,
        };
        let saved = self.saved.clone();
        f(
            &mut self.main,
            &Look {
                chosen,
                running: Some(&running),
                saved: &|| saved.clone(),
                others: &self.others,
                now: self.now,
            },
        )
    }

    /// One look, a minute after the last.
    fn asks(&mut self, chosen: &Choices) -> Option<(Kind, String)> {
        self.now += MIN;
        self.look(chosen, |main, look| main.step(look))
            .map(|s| (s.kind, s.to))
    }

    /// Types what is asked for until nothing is, as Claude Code takes it.
    fn settle(&mut self, chosen: &Choices) -> Vec<String> {
        let mut all = Vec::new();
        while let Some((kind, to)) = self.asks(chosen) {
            self.take(kind, &to);
            self.main.typed(kind, &to, self.now);
            all.push(to);
            assert!(all.len() < 5, "{all:?}");
        }
        all
    }

    fn take(&mut self, kind: Kind, to: &str) {
        match kind {
            Kind::Model => {
                self.saved = (to != "default").then(|| to.to_owned());
                self.model = match to {
                    "sonnet" => "Sonnet 5.6",
                    "haiku" => "Haiku 5.5",
                    _ => "Opus 5.6",
                };
            }
            Kind::Effort => {
                self.effort = ["low", "medium", "high"]
                    .into_iter()
                    .find(|e| *e == to)
                    .unwrap_or("medium");
            }
        }
    }

    fn kept(&mut self, chosen: &Choices) -> Vec<Kind> {
        self.look(chosen, |main, look| main.kept(look))
    }
}

#[test]
fn a_level_changes_the_session_once_and_the_reset_brings_back_what_the_user_had() {
    let mut s = Session::new("Opus 5.6", "high", None);
    let level = choices(70, "sonnet", "low");
    assert_eq!(s.settle(&level), ["sonnet", "low"]);
    assert_eq!(s.asks(&level), None);
    // The effort first, while the level's model still runs.
    assert_eq!(s.settle(&Choices::default()), ["high", "default"]);
    assert_eq!(s.main, MainRuns::default());
    assert_eq!(
        (s.model, s.effort, s.saved.clone()),
        ("Opus 5.6", "high", None)
    );
}

#[test]
fn a_choice_by_hand_stands_until_another_row_decides() {
    let mut s = Session::new("Opus 5.6", "medium", None);
    let first = choices(70, "sonnet", "");
    s.settle(&first);
    s.now += MIN;
    s.take(Kind::Model, "opus");
    assert_eq!(s.asks(&first), None);
    assert_eq!(s.kept(&first), [Kind::Model]);
    assert_eq!(s.asks(&first), None);
    // The next level applies again, and what comes back then is the user's last choice.
    let next = choices(85, "sonnet", "");
    assert_eq!(s.settle(&next), ["sonnet"]);
    assert_eq!(s.kept(&next), []);
    assert_eq!(s.settle(&Choices::default()), ["opus"]);
    // After the reset a choice by hand is simply theirs.
    s.settle(&first);
    s.now += MIN;
    s.take(Kind::Model, "haiku");
    assert_eq!(s.settle(&Choices::default()), Vec::<String>::new());
    assert_eq!(s.model, "Haiku 5.5");
}

/// `open`, or closed since.
fn other(open: bool) -> Vec<Other> {
    let mut s = Session::new("Opus 5.6", "high", None);
    s.settle(&choices(70, "sonnet", "low"));
    vec![Other {
        runs: s.main.closed(),
        open,
    }]
}

#[test]
fn a_closed_projects_change_survives_a_restart_until_it_is_put_back() {
    let dir = tempfile::tempdir().unwrap();
    let (a, b) = (uuid::Uuid::from_u128(1), uuid::Uuid::from_u128(2));
    let first = UsageControl::new(Some(dir.path().into()), None);
    first.with(&a, |e| e.main = other(false).remove(0).runs);
    first.forget(&a);
    let control = UsageControl::new(Some(dir.path().into()), None);
    let open = BTreeSet::from([b.to_string()]);
    let mut s = Session::new("Sonnet 5.6", "medium", Some("sonnet"));
    s.others = control.others(&b, &open);
    assert_eq!(
        s.asks(&Choices::default()),
        Some((Kind::Model, "default".into()))
    );
    control.with(&b, |e| e.main = s.main.clone());
    control.switched(&b, Kind::Model, "default", &open, s.now);
    let mut s = Session::new("Sonnet 5.6", "medium", Some("sonnet"));
    s.others = control.others(&b, &open);
    // The user's own Sonnet from now on.
    assert_eq!(s.asks(&Choices::default()), None);
}

//! Usage control's rules with made-up figures and times.

use kodare_core::computer::{Level, Resource};
use kodare_core::usage_rules::*;

const NOW: i64 = 1_800_000_000_000;
const HOUR: i64 = 3_600_000;

fn figures(five: f64, seven: f64) -> Figures {
    let figure = |percent, hours| {
        Some(Figure {
            percent,
            resets_at: Some(NOW + hours * HOUR),
        })
    };
    Figures {
        captured_at: NOW,
        five_hour: figure(five, 2),
        seven_day: figure(seven, 50),
    }
}

fn at(five: f64, seven: f64) -> InForce {
    in_force(&UsageRules::default(), Some(&figures(five, seven)), NOW)
}

fn enforced(five: f64) -> Limits {
    Limits::of(Mode::Enforce, &at(five, 10.0))
}

/// Fewer agents and more actions are stricter.
fn strictness(f: &InForce) -> [i64; 5] {
    let b = i64::from;
    [
        -f.max_agents.map_or(i64::MAX, i64::from),
        b(f.no_new_agents),
        b(f.agents_finish),
        b(f.no_new_task),
        b(f.main_stops),
    ]
}

/// The settings are read by later versions, and one that cannot be read sets the rules back.
#[test]
fn rules_saved_by_an_earlier_version_are_read() {
    let mut rules = UsageRules::default();
    rules.five_hour.rows[2].agents = runs("", "low");
    let mut saved = serde_json::to_value(&rules).unwrap();
    let row = &saved["fiveHour"]["rows"][2];
    assert_eq!(row["agents"], serde_json::json!({ "effort": "low" }));
    assert!(row.get("main").is_none(), "an empty cell is not written");
    // Before there was a switch for the computer it was on.
    saved.as_object_mut().unwrap().remove("computer");
    assert_eq!(serde_json::from_value::<UsageRules>(saved).unwrap(), rules);
}

#[test]
fn the_stricter_quota_wins_and_only_one_that_stops_keeps_the_session_waiting() {
    let f = at(72.0, 91.0);
    assert_eq!(f.max_agents, Some(2));
    assert!(f.no_new_agents && !f.agents_finish && !f.main_stops);
    assert_eq!(f.because, [Quota::FiveHour, Quota::SevenDay]);
    let rules = UsageRules::default();
    let (five, seven) = (Quota::FiveHour, Quota::SevenDay);
    for ((a, b), stopping, hours) in [
        ((98.0, 76.0), vec![five], Some(2)),
        ((98.0, 99.0), vec![five, seven], Some(50)),
        ((90.0, 91.0), vec![], None),
    ] {
        let until = hours.map(|h| NOW + h * HOUR);
        assert_eq!(at(a, b).stopping(&rules), (stopping, until), "{a} {b}");
    }
}

#[test]
fn a_higher_percent_is_never_milder() {
    for fixed in [0.0, 80.0, 96.0] {
        let of = |p: f64| [strictness(&at(p, fixed)), strictness(&at(fixed, p))];
        for p in 0..110 {
            let (before, after) = (of(p.into()), of((p + 1).into()));
            for (b, a) in before.iter().flatten().zip(after.iter().flatten()) {
                assert!(a >= b, "{p} %: {before:?} -> {after:?}");
            }
        }
    }
    assert!(at(97.0, 0.0).main_stops && at(130.0, 0.0).main_stops);
}

/// Or the session would wait for ever.
#[test]
fn old_and_worthless_figures_limit_nothing() {
    let rules = UsageRules::default();
    let both = figures(99.0, 99.0);
    let f = in_force(&rules, Some(&both), NOW + 2 * HOUR);
    assert_eq!(f.because, [Quota::SevenDay], "the other one was reset");
    assert_eq!(f.five_hour.unwrap().percent, 0.0);
    assert_eq!(in_force(&rules, None, NOW), InForce::none());
    // Without a reset time a figure is good for 15 minutes only.
    let alone = |percent| Figures {
        five_hour: Some(Figure {
            percent,
            resets_at: None,
        }),
        seven_day: None,
        ..both
    };
    assert!(in_force(&rules, Some(&alone(99.0)), NOW + OLD_MS).main_stops);
    for (figures, now) in [(alone(99.0), NOW + OLD_MS + 1), (alone(f64::NAN), NOW)] {
        assert_eq!(in_force(&rules, Some(&figures), now), InForce::none());
    }
    let off = UsageRules {
        mode: Mode::Off,
        ..rules
    };
    let off = in_force(&off, Some(&both), NOW);
    assert_eq!(strictness(&off), strictness(&InForce::none()));
}

#[test]
fn rules_that_make_no_sense_are_refused() {
    let problem = |change: &dyn Fn(&mut QuotaRules)| {
        let mut r = UsageRules::default();
        change(&mut r.five_hour);
        r.problem()
    };
    let wrong: [&dyn Fn(&mut QuotaRules); 5] = [
        &|q| q.rows.clear(),
        &|q| q.rows[0].from = 5,
        &|q| q.rows[2].from = 70,
        &|q| q.rows[2].max_agents = 3,
        &|q| q.main_stops = 70,
    ];
    for (n, change) in wrong.into_iter().enumerate() {
        assert!(problem(change).is_some(), "{n}");
    }
    // It is typed in a terminal.
    for (model, ok) in [
        ("sonnet; rm", false),
        ("a b", false),
        ("", false),
        ("claude-opus-5-5[1m]", true),
    ] {
        let set = |q: &mut QuotaRules| q.rows[1].main.model = Some(model.into());
        assert_eq!(problem(&set).is_none(), ok, "{model}");
    }
}

fn runs(model: &str, effort: &str) -> Runs {
    let some = |v: &str| (!v.is_empty()).then(|| v.to_owned());
    Runs {
        model: some(model),
        effort: some(effort),
    }
}

/// The user's own maximum holds whatever the usage and the rules' mode.
#[test]
fn an_agent_more_than_the_lowest_maximum_is_refused() {
    let refused = |l: &Limits, running| l.agent_refusal(running, false, NOW).is_some();
    let off = Limits::of(Mode::Off, &InForce::none());
    let advise = Limits::of(Mode::Advise, &at(86.0, 10.0));
    for (limits, most) in [
        (off.clone().own(Some(2)), 2),
        (off.clone().own(Some(0)), 0),
        (enforced(5.0), 10),
        (enforced(72.0), 2),
        (enforced(72.0).own(Some(5)), 2),
        (enforced(72.0).own(Some(1)), 1),
        (enforced(86.0).own(Some(5)), 0),
        // Rules that only tell refuse nothing.
        (advise.own(Some(5)), 5),
    ] {
        assert!(refused(&limits, most), "{limits:?}");
        assert!(most == 0 || !refused(&limits, most - 1), "{limits:?}");
    }
    assert!(!refused(&off, 99));
    // A workflow starts as many as it likes.
    let two = off.own(Some(2));
    assert!(two.agent_refusal(0, true, NOW).is_some());
}

fn short(level: Level, left: u32, stops: bool) -> Option<Shortage> {
    Some(Shortage {
        level,
        resource: Resource::Memory,
        left,
        agents: 6,
        projects: 3,
        stops,
    })
}

#[test]
fn a_short_computer_refuses_agents_whatever_the_quotas_rules_say() {
    for mode in [Mode::Off, Mode::Advise] {
        let l = Limits::of(mode, &InForce::none()).short(short(Level::Short, 21, false));
        assert!(l.agent_refusal(0, false, NOW).is_some());
        assert!(!waits_for_computer(&l.revision()));
        // Agents that run go on, and so does the task list.
        assert_eq!((l.agent_text(NOW), l.task_refusal(NOW)), (None, None));
    }
    let l = Limits::of(Mode::Off, &InForce::none()).short(short(Level::Critical, 7, true));
    assert!(waits_for_computer(&l.revision()));
    assert!(l.agent_text(NOW).is_some() && l.task_refusal(NOW).is_some());
    // With a quota that stops too, both reasons are told.
    let both = enforced(98.0).short(short(Level::Short, 21, false));
    let text = both.main_text(NOW);
    assert!(text.contains("98 %") && text.contains("2.1 GB"), "{text}");
}

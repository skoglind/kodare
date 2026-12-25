use std::collections::BTreeSet;

use kodare_core::usage_rules::{AfterReset, Figure, Figures, Mode, UsageRules};
use kodare_lib::usage_control::{step, Entry, HeldView, Session, UsageControl, STATE_FILE};

const T0: i64 = 1_800_000_000_000;
const HOUR: i64 = 3_600_000;

fn figures(five: f64, seven: f64) -> Figures {
    Figures {
        captured_at: T0,
        five_hour: Some(Figure {
            percent: five,
            resets_at: Some(T0 + HOUR),
        }),
        seven_day: Some(Figure {
            percent: seven,
            resets_at: Some(T0 + 24 * HOUR),
        }),
    }
}

fn session(working: bool, told: bool) -> Session {
    Session {
        working,
        told,
        ..Session::default()
    }
}

fn idle() -> Vec<Session> {
    vec![session(false, false)]
}

fn look(e: &mut Entry, f: &Figures, s: &[Session], now: i64) -> Option<HeldView> {
    step(e, &UsageRules::default(), Some(f), s, now).2
}

#[test]
fn a_project_told_to_stop_goes_on_once_after_the_reset() {
    let mut e = Entry::default();
    let f = figures(98.0, 10.0);
    // In force but not told (nothing was going on there): not held.
    assert_eq!(look(&mut e, &f, &idle(), T0), None);
    let held = look(&mut e, &f, &[session(true, true)], T0).unwrap();
    assert_eq!(held.until, Some(T0 + HOUR));
    assert_eq!((held.action, held.due), (AfterReset::Resume, false));
    assert!(!look(&mut e, &f, &[], T0 + HOUR - 1).unwrap().due);
    assert!(look(&mut e, &f, &idle(), T0 + HOUR).unwrap().due);
    assert_eq!(
        look(&mut e, &f, &[session(true, false)], T0 + HOUR + 1),
        None
    );
    assert_eq!(look(&mut e, &f, &idle(), T0 + HOUR + 2), None);
}

#[test]
fn a_rate_limit_on_figures_from_before_their_reset_does_not_type_again_and_again() {
    let mut e = Entry::default();
    let f = figures(97.0, 96.0);
    let hit = |at| {
        [Session {
            rate_limited_at: Some(at),
            ..Session::default()
        }]
    };
    // The 5-hour figure is over: the 7-day quota is the one that was hit.
    let now = T0 + HOUR + 5;
    assert_eq!(
        look(&mut e, &f, &hit(now), now).unwrap().until,
        Some(T0 + 24 * HOUR)
    );
    e.held = None;
    // Both over: no time is known, so nothing is typed by itself.
    let now = T0 + 25 * HOUR;
    let held = look(&mut e, &f, &hit(now), now).unwrap();
    assert_eq!((held.until, held.due), (None, false));
    // Hit while the rules were off: it does not hold the project when they are on again.
    let mut e = Entry::default();
    let off = UsageRules {
        mode: Mode::Off,
        ..UsageRules::default()
    };
    let f = figures(96.0, 10.0);
    assert_eq!(step(&mut e, &off, Some(&f), &hit(T0), T0 + 1).2, None);
    assert_eq!(look(&mut e, &f, &hit(T0), T0 + 2), None);
}

#[test]
fn a_held_project_survives_a_restart_and_a_closed_one_does_not() {
    let dir = tempfile::tempdir().unwrap();
    let (a, b) = (uuid::Uuid::from_u128(1), uuid::Uuid::from_u128(2));
    let f = figures(98.0, 10.0);
    let told = [session(true, true)];
    let first = UsageControl::new(Some(dir.path().into()), None);
    for p in [&a, &b] {
        first.with(p, |e| look(e, &f, &told, T0));
    }
    first.forget(&b);
    let second = UsageControl::new(Some(dir.path().into()), None);
    assert!(
        second
            .with(&a, |e| look(e, &f, &idle(), T0 + HOUR))
            .unwrap()
            .due
    );
    assert_eq!(second.with(&b, |e| look(e, &f, &idle(), T0 + HOUR)), None);
    second.forget(&a);
    assert_eq!(second.others(&b, &BTreeSet::new()), []);
    let text = std::fs::read_to_string(dir.path().join(STATE_FILE)).unwrap();
    assert!(!text.contains(&a.to_string()), "{text}");
}

/// The state file for a moment without anybody's right to read it.
#[cfg(unix)]
#[test]
fn a_file_that_cannot_be_read_for_a_moment_loses_no_project() {
    if !crate::support::need_not_root() {
        return;
    }
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join(STATE_FILE);
    let (a, b) = (uuid::Uuid::from_u128(1), uuid::Uuid::from_u128(2));
    let ignored = |c: &UsageControl, p| c.with(p, |e: &mut Entry| e.ignore_until);
    let ignore = |c: &UsageControl, p, until| c.with(p, |e| e.ignore_until = Some(until));
    let first = UsageControl::new(Some(dir.path().into()), None);
    ignore(&first, &a, 1);
    ignore(&first, &b, 2);
    let mode = |m| std::fs::set_permissions(&file, std::fs::Permissions::from_mode(m)).unwrap();
    mode(0o000);
    let second = UsageControl::new(Some(dir.path().into()), None);
    ignore(&second, &b, 3);
    assert_eq!(ignored(&second, &b), Some(3), "kept in this run");
    mode(0o600);
    assert_eq!(ignored(&second, &a), Some(1));
    assert_eq!(ignored(&second, &b), Some(3));
    let third = UsageControl::new(Some(dir.path().into()), None);
    assert_eq!(
        (ignored(&third, &a), ignored(&third, &b)),
        (Some(1), Some(3))
    );
}

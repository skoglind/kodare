//! The desktop notification for a new pending decision (D-187 as approved, T-M7-07): its text from untrusted decision
//! fields (plain, escaped, capped), its `Notify` arguments (no sound, the click action) and which click opens what.

use kodare_lib::decisions::notify::{
    body, burst_body, claude_body, claude_summary, summary, ClaudeWaitingNote, DecisionDue,
    DesktopNote, DesktopNotes, BURST_SUMMARY, CLAUDE_GAP, DECISION_BURST, DECISION_WINDOW,
};
// The `Notify` call itself is the platform seam's (TASK-000063).
#[cfg(target_os = "linux")]
use kodare_lib::platform::notify::notify_args;

fn note(title: Option<&str>, blocking: bool, project: Option<&str>) -> DesktopNote {
    DesktopNote {
        project_id: "s1".into(),
        decision_id: "DEC-000012".into(),
        title: title.map(Into::into),
        blocking,
        project: project.map(Into::into),
    }
}

#[test]
fn the_summary_names_the_decision_and_says_blocking() {
    assert_eq!(
        summary(&note(None, false, None)),
        "DEC-000012 needs your decision"
    );
    assert_eq!(
        summary(&note(None, true, None)),
        "Blocking: DEC-000012 needs your decision"
    );
}

#[test]
fn the_body_is_plain_text_escaped_and_capped() {
    let n = note(
        Some("<a href=\"http://x\">Pick</a> & <img src=x>\u{7}"),
        true,
        Some("site<b>"),
    );
    assert_eq!(
        body(&n),
        "&lt;a href=\"http://x\"&gt;Pick&lt;/a&gt; &amp; &lt;img src=x&gt;\nin site&lt;b&gt;\n\
         Claude Code waits for it before it can go on."
    );
    let long = "x".repeat(500);
    assert_eq!(body(&note(Some(&long), false, None)).len(), 200);
    assert_eq!(body(&note(Some("  "), false, None)), "");
}

#[cfg(target_os = "linux")] // org.freedesktop.Notifications (macOS: osascript)
#[test]
fn notify_asks_for_no_sound_and_a_default_action() {
    let (app, replaces, icon, s, b, actions, hints, expire) = notify_args("S", "B");
    assert_eq!(
        (app, replaces, icon, s, b, expire),
        ("Kodare", 0, "kodare", "S", "B", -1)
    );
    assert_eq!(actions, ["default", "Open"]);
    assert_eq!(
        hints.get("suppress-sound"),
        Some(&zbus::zvariant::Value::from(true))
    );
}

#[test]
fn a_click_opens_only_a_remembered_notification() {
    let notes = DesktopNotes::default();
    notes.remember(7, "s1", "DEC-000012");
    assert_eq!(notes.target(7), Some(("s1".into(), "DEC-000012".into())));
    assert_eq!(notes.target(8), None);
    for id in 100..300 {
        notes.remember(id, "s1", "DEC-000001");
    }
    assert_eq!(notes.target(7), None, "at most 100 are remembered");
    assert!(notes.target(299).is_some());
}

// T-INV-19: Claude Code asking or waiting for the user.

fn claude(project: &str, asking: bool) -> ClaudeWaitingNote {
    ClaudeWaitingNote {
        project_id: "s1".into(),
        project: project.into(),
        asking,
    }
}

#[test]
fn a_claude_note_says_asking_or_waiting_with_the_project_as_plain_text() {
    assert_eq!(
        claude_summary(&claude("kodare", true)),
        "Claude Code is asking you"
    );
    assert_eq!(
        claude_summary(&claude("kodare", false)),
        "Claude Code is waiting for you"
    );
    let b = claude_body(&claude("<b>x</b>\u{7}&y", true));
    assert!(b.starts_with("in &lt;b&gt;x&lt;/b&gt;&amp;y\n"), "{b}");
    assert!(b.contains("answer"));
    let long = claude_body(&claude(&"a".repeat(500), false));
    assert_eq!(long.lines().next().unwrap().len(), 83, "in + 80 characters");
}

#[test]
fn claude_notes_are_rate_limited_per_project_and_a_click_shows_the_project() {
    let notes = DesktopNotes::default();
    let t = std::time::Instant::now();
    assert!(notes.claude_due("s1", t));
    assert!(!notes.claude_due("s1", t + CLAUDE_GAP / 2));
    assert!(notes.claude_due("s2", t));
    assert!(notes.claude_due("s1", t + CLAUDE_GAP));
    notes.remember_project(9, "s1");
    assert_eq!(notes.project_target(9), Some("s1".into()));
    assert_eq!(notes.target(9), None, "not a decision's");
    assert_eq!(notes.project_target(10), None);
}

// T-INV-59 (F-M7-08): a cap for decision notifications.

#[test]
fn a_burst_of_decisions_gives_one_summary_then_quiet_for_a_minute() {
    use std::time::Duration;
    let notes = DesktopNotes::default();
    let t = std::time::Instant::now();
    for i in 0..DECISION_BURST {
        assert_eq!(
            notes.decision_due(t + Duration::from_secs(i as u64)),
            DecisionDue::One
        );
    }
    let s = t + Duration::from_secs(10);
    assert_eq!(notes.decision_due(s), DecisionDue::Summary);
    for later in [11, 30, 69] {
        assert_eq!(
            notes.decision_due(t + Duration::from_secs(later)),
            DecisionDue::Quiet,
            "folded into the summary ({later} s)"
        );
    }
    // A whole window after the summary, decisions get their own notification again.
    assert_eq!(notes.decision_due(s + DECISION_WINDOW), DecisionDue::One);
}

#[test]
fn decisions_spread_over_minutes_each_get_their_own() {
    let notes = DesktopNotes::default();
    let t = std::time::Instant::now();
    for i in 0..10u32 {
        assert_eq!(
            notes.decision_due(t + DECISION_WINDOW / 2 * i),
            DecisionDue::One,
            "two per minute never reach the cap"
        );
    }
}

#[test]
fn the_summary_has_fixed_words_and_a_click_opens_the_inbox() {
    assert_eq!(BURST_SUMMARY, "Several decisions need your decision");
    assert!(burst_body().contains("Decision Inbox"), "{}", burst_body());
    assert!(!burst_body().contains('<'));
    let notes = DesktopNotes::default();
    notes.remember_summary(5);
    assert!(notes.opens_inbox(5));
    assert!(!notes.opens_inbox(6));
    assert_eq!(notes.target(5), None, "not a decision's");
    for id in 100..300 {
        notes.remember_summary(id);
    }
    assert!(!notes.opens_inbox(5), "at most 100 are remembered");
}

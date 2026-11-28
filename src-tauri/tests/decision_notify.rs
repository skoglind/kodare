//! The desktop notification for a new pending decision (D-187 as approved, T-M7-07): its text from untrusted decision
//! fields (plain, escaped, capped), its `Notify` arguments (no sound, the click action) and which click opens what.

use kodare_lib::decisions::notify::{body, notify_args, summary, DesktopNote, DesktopNotes};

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

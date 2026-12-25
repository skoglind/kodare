//! The text comes from untrusted decision fields: plain, escaped, capped.

use kodare_lib::agent::AgentId;
use kodare_lib::decisions::notify::{
    body, DecisionDue, DesktopNote, DesktopNotes, DECISION_BURST, DECISION_WINDOW,
};
// The `Notify` call itself is the platform seam's.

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
fn the_body_is_plain_text_escaped_and_capped() {
    let n = note(
        Some("<a href=\"http://x\">Pick</a> & <img src=x>\u{7}"),
        true,
        Some("site<b>"),
    );
    assert_eq!(
        body(&n, AgentId::Claude),
        "&lt;a href=\"http://x\"&gt;Pick&lt;/a&gt; &amp; &lt;img src=x&gt;\nin site&lt;b&gt;\n\
         Claude Code waits for it before it can go on."
    );
    let long = "x".repeat(500);
    assert_eq!(
        body(&note(Some(&long), false, None), AgentId::Claude).len(),
        200
    );
    assert_eq!(body(&note(Some("  "), false, None), AgentId::Claude), "");
    let of = body(&note(None, true, None), AgentId::Codex);
    assert_eq!(of, "Codex waits for it before it can go on.");
}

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
    assert_eq!(notes.decision_due(s + DECISION_WINDOW), DecisionDue::One);
}

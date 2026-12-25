//! What is half-written in the Decision Inbox and Tasks windows.

use kodare_lib::inbox::INBOX_WINDOW;
use kodare_lib::tasks_window::TASKS_WINDOW;
use kodare_lib::window_forms::{FormDraft, WindowForms};

fn draft(project: &str, key: &str, settled: bool) -> FormDraft {
    FormDraft {
        project_id: project.into(),
        key: key.into(),
        settled,
    }
}

#[test]
fn a_window_closes_at_once_only_when_what_it_holds_is_settled() {
    let forms = WindowForms::default();
    assert!(!forms.unsettled(TASKS_WINDOW));
    forms.report(
        TASKS_WINDOW,
        vec![draft("s1", "a", true), draft("s2", "b", false)],
    );
    assert!(forms.unsettled(TASKS_WINDOW));
    assert!(!forms.unsettled(INBOX_WINDOW));
    forms.report(
        TASKS_WINDOW,
        vec![draft("s1", "a", true), draft("s2", "b", true)],
    );
    assert!(!forms.unsettled(TASKS_WINDOW));
}

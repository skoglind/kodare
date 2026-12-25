//! Random task files; the generator is deterministic, so a failure names a reproducible case.

use kodare_core::tasks::board::{derive_entries, Entry, Parsed};
use kodare_core::tasks::ops;

use crate::common::Rng;

const CASES: usize = 3_000;

const LINES: &[&str] = &[
    "",
    "",
    "text",
    "  indented  ",
    "\ttab",
    "## Description",
    "## description ",
    "## Done when",
    "## Notes",
    "## ",
    "##",
    "### Deeper",
    "## Log",
    "- [ ] a box",
    "- 2026-11-29 15:10 claude: started: 1",
    "- 2026-11-29 15:10 ",
    "- - x",
    "-",
    "* 2026-11-29 15:10 x",
    "claude: said",
    "```",
    "```rust",
    "``` a`b",
    "````",
    "   ```  ",
    "    ```",
    "~~~",
    "~~~~ x",
    "---",
    "<<<<<<< HEAD",
    "=======",
    ">>>>>>> theirs",
];

/// What the check passes can be changed: a line in the log is the smallest change.
#[test]
fn a_task_that_validate_accepts_can_be_changed() {
    let head = "---\nschema_version: 1\nid: TASK-000001\ntitle: A\nstatus: todo\n\
                created_at: 2026-11-29T15:10:00+01:00\nupdated_at: 2026-11-29T15:10:00+01:00\n\
                created_by: user\nassignee: claude\nlabels: []\nblocked_reason: null\nrefs: []\n---\n";
    let mut rng = Rng(0x7A51_2026_1224_0571);
    let (mut accepted, mut stopped) = (0, 0);
    for case in 0..CASES {
        let mut text = head.to_owned();
        for _ in 0..rng.below(14) {
            text.push_str(LINES[rng.below(LINES.len())]);
            text.push('\n');
        }
        let name = "TASK-000001.md";
        let parsed = Parsed::of(name, text.as_bytes(), std::time::SystemTime::UNIX_EPOCH);
        let entry = Entry {
            name: name.into(),
            read: Ok(parsed.into()),
        };
        let board = derive_entries(vec![entry], std::time::SystemTime::now());
        let Some(state) = board.task("TASK-000001") else {
            continue;
        };
        if !state.unwritable.is_empty() {
            stopped += 1;
            assert!(
                state.unwritable.iter().all(|p| p.line.is_some()),
                "case {case}"
            );
            continue;
        }
        accepted += 1;
        let bad = ops::unwritable(state);
        assert!(bad.is_empty(), "case {case}: {bad:?}\n{text}");
        let mut changed = state.clone();
        changed.task.log.push(kodare_core::tasks::model::LogEntry {
            at: Some("2026-11-29 15:10".into()),
            by: Some("claude".into()),
            text: "a note".into(),
        });
        let bad = ops::unwritable(&changed);
        assert!(bad.is_empty(), "case {case}, with a note: {bad:?}\n{text}");
    }
    assert!(accepted > 300 && stopped > 300, "{accepted}, {stopped}");
}

//! The Tasks window's own part of its hub.

use kodare_lib::side_page::SideProject;
use kodare_lib::tasks_window::{TaskEditRef, TasksWindowHub, TasksWindowSnapshot};

use crate::support;
use support::recorder;

fn project(id: &str, name: &str) -> SideProject {
    SideProject {
        id: id.into(),
        name: name.into(),
        root: format!("/home/u/{name}"),
        agent: Default::default(),
        deaf: false,
    }
}

#[test]
fn a_close_with_unsaved_task_edits_waits_for_the_page() {
    let hub = TasksWindowHub::default();
    assert!(hub.close_requested(true), "no page: nothing to ask");
    let (channel, seen) = recorder::<TasksWindowSnapshot>();
    hub.listen(channel);
    hub.sync(vec![project("s1", "a")], None);
    assert!(hub.close_requested(false), "no edits: closes");
    let edit = |project: &str, task: &str| TaskEditRef {
        project_id: project.into(),
        task_id: task.into(),
    };
    let kept = hub.set_edits(vec![
        edit("s1", "TASK-000002"),
        edit("gone", "TASK-000003"),
        edit("s1", "nope"),
    ]);
    assert_eq!(
        kept,
        vec![edit("s1", "TASK-000002")],
        "open projects, task IDs"
    );
    assert_eq!(hub.edits(), kept);
    assert!(!hub.close_requested(true), "edits: the page is asked");
    assert!(!hub.close_requested(true));
    assert_eq!(seen.lock().unwrap().last().unwrap()["closeAsked"], 2);
    assert!(
        hub.close_requested(false),
        "saved, discarded or kept: closes"
    );
    hub.page_loading();
    let (channel, seen) = recorder::<TasksWindowSnapshot>();
    hub.listen(channel);
    assert_eq!(
        seen.lock().unwrap()[0]["closeAsked"],
        0,
        "a new page is not asked about an earlier close"
    );
}

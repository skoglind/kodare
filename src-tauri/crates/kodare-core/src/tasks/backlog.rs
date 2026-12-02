//! The backlog's order (T-TASK-a, D-200): `tasks/backlog.yaml` holds only `order: [TASK-…, …]`, top first, so a
//! reorder never rewrites a task file. The user owns the order (Kodare's reorder); `kodare-task` adds a new task at
//! the bottom (or the top with `--top`) and takes a done task out.
//!
//! Reading is lenient: the order of the tasks that exist and are not done, as the file lists them, then every other
//! task that is not done by creation time; IDs of no task, malformed entries and repeats are skipped (and reported).
//! A file that cannot be read at all gives the creation-time order.

use std::collections::HashSet;

use super::model::{is_task_id, Status, Task, SCHEMA_VERSION};
use crate::decisions::status::instant;
use crate::decisions::validate::{self, index, shorten, wrong_type, Code, Cx, Obj, Problem};
use crate::decisions::yaml::Value;

/// The order file as read: the listed IDs (well-formed, each once) and the problems found.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Order {
    pub ids: Vec<String>,
    pub problems: Vec<Problem>,
}

/// Reads `backlog.yaml`'s bytes. An empty file is an empty order.
pub fn parse(bytes: &[u8]) -> Order {
    parse_ids(bytes, "order", "backlog.yaml")
}

/// Reads the bytes of `file`, a file of `schema_version` and one list of task IDs, `field` (`backlog.yaml`'s
/// `order`, `deleted.yaml`'s `deleted`): the well-formed IDs, each once, and the problems found. An empty file is an
/// empty list.
pub fn parse_ids(bytes: &[u8], field: &str, file: &str) -> Order {
    let root = match validate::parse(bytes) {
        Ok(r) => r,
        Err(problems) => {
            return Order {
                ids: Vec::new(),
                problems,
            }
        }
    };
    if root.value == Value::Null {
        return Order::default();
    }
    let mut cx = Cx::default();
    let mut ids = Vec::new();
    if let Some(o) = Obj::new(&mut cx, &root, "", &["schema_version", field]) {
        if let Some(n) = o.get("schema_version") {
            if n.value != Value::Int(i64::from(SCHEMA_VERSION)) {
                cx.at(
                    Code::UnsupportedVersion,
                    "schema_version",
                    n,
                    format!("this Kodare reads {file} version {SCHEMA_VERSION}"),
                );
            }
        }
        match o.get(field).map(|n| (n, &n.value)) {
            None | Some((_, Value::Null)) => {}
            Some((_, Value::Seq(items))) => {
                let mut seen = HashSet::new();
                for (i, item) in items.iter().enumerate() {
                    let path = index(field, i);
                    match &item.value {
                        Value::Str(s) if !is_task_id(s) => cx.at(
                            Code::BadId,
                            &path,
                            item,
                            format!("\"{}\" is not a task ID TASK-NNNNNN", shorten(s)),
                        ),
                        Value::Str(s) if !seen.insert(s.clone()) => cx.at(
                            Code::Duplicate,
                            &path,
                            item,
                            format!("{s} is listed twice; its first place counts"),
                        ),
                        Value::Str(s) => ids.push(s.clone()),
                        _ => wrong_type(&mut cx, &path, item, "a task ID"),
                    }
                }
            }
            Some((n, _)) => wrong_type(&mut cx, field, n, "a list of task IDs"),
        }
    }
    Order {
        ids,
        problems: cx.problems,
    }
}

/// The bytes of `backlog.yaml` for `order`: one ID per line (merges stay simple), LF, a final newline.
pub fn emit(order: &[String]) -> String {
    let mut out = String::from(
        "# The backlog's order, top first: the top todo task is the next one. The user orders it in Kodare; done tasks \
         leave it,\n# tasks missing from it come after it by creation time. Kept by Kodare and kodare-task.\n",
    );
    out.push_str(&format!("schema_version: {SCHEMA_VERSION}\n"));
    if order.is_empty() {
        out.push_str("order: []\n");
    } else {
        out.push_str("order:\n");
        for id in order {
            out.push_str(&format!("  - {id}\n"));
        }
    }
    out
}

/// The order of the tasks that are not done: those `listed` names (in its order), then the others oldest first (by
/// `created_at`, then ID).
pub fn arrange<'a>(tasks: impl IntoIterator<Item = &'a Task>, listed: &[String]) -> Vec<String> {
    let open: Vec<&Task> = tasks
        .into_iter()
        .filter(|t| t.status != Status::Done)
        .collect();
    let known: HashSet<&str> = open.iter().map(|t| t.id.as_str()).collect();
    let mut out: Vec<String> = Vec::with_capacity(open.len());
    let mut placed = HashSet::new();
    for id in listed {
        if known.contains(id.as_str()) && placed.insert(id.as_str()) {
            out.push(id.clone());
        }
    }
    let mut rest: Vec<&Task> = open
        .into_iter()
        .filter(|t| !placed.contains(t.id.as_str()))
        .collect();
    rest.sort_by(|a, b| (instant(&a.created_at), &a.id).cmp(&(instant(&b.created_at), &b.id)));
    out.extend(rest.into_iter().map(|t| t.id.clone()));
    out
}

/// Where a moved task goes in the order.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Position {
    /// The very top: the next task.
    Top,
    /// After every other task.
    Bottom,
    /// At this index among the todo tasks (as the Todo list shows them); past the end is after the last todo task.
    Todo(usize),
}

/// `order` (the open tasks in order) with `id` moved to `to`; `todo` tells which IDs are todo tasks. `id` is added
/// when it is not in `order`.
pub fn moved(order: &[String], id: &str, to: Position, todo: &dyn Fn(&str) -> bool) -> Vec<String> {
    let mut out: Vec<String> = order.iter().filter(|o| *o != id).cloned().collect();
    let at = match to {
        Position::Top => 0,
        Position::Bottom => out.len(),
        Position::Todo(i) => {
            let todos: Vec<usize> = out
                .iter()
                .enumerate()
                .filter(|(_, o)| todo(o))
                .map(|(k, _)| k)
                .collect();
            match todos.get(i) {
                Some(&k) => k,
                None => todos.last().map_or(out.len(), |&k| k + 1),
            }
        }
    };
    out.insert(at, id.to_owned());
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tasks::model::{Actor, Assignee};

    fn task(id: &str, status: Status, created: &str) -> Task {
        Task {
            schema_version: 1,
            id: id.into(),
            title: "t".into(),
            status,
            created_at: created.into(),
            updated_at: created.into(),
            created_by: Actor::User,
            assignee: Assignee::Claude,
            labels: vec![],
            blocked_reason: None,
            blocked_from: None,
            refs: vec![],
            description: String::new(),
            done_when: String::new(),
            sections: vec![],
            log: vec![],
        }
    }

    #[test]
    fn round_trip_and_leniency() {
        let order = vec!["TASK-000003".to_owned(), "TASK-000001".to_owned()];
        assert_eq!(parse(emit(&order).as_bytes()).ids, order);
        assert_eq!(parse(emit(&[]).as_bytes()), Order::default());
        assert_eq!(parse(b"").ids, Vec::<String>::new());
        let flow = parse(b"order: [TASK-000002, nope, TASK-000002, 7, TASK-000001]\nextra: 1\n");
        assert_eq!(flow.ids, vec!["TASK-000002", "TASK-000001"]);
        let codes: Vec<Code> = flow.problems.iter().map(|p| p.code).collect();
        assert_eq!(
            codes,
            vec![
                Code::UnknownField,
                Code::BadId,
                Code::Duplicate,
                Code::WrongType
            ]
        );
        assert_eq!(parse(b"order: [a").problems[0].code, Code::YamlSyntax);
        assert_eq!(parse(b"order: 3").problems[0].code, Code::WrongType);
    }

    #[test]
    fn arranged_listed_first_then_by_creation_and_done_left_out() {
        let tasks = [
            task("TASK-000001", Status::Todo, "2026-11-29T10:00:00+01:00"),
            task("TASK-000002", Status::Done, "2026-11-29T09:00:00+01:00"),
            task(
                "TASK-000003",
                Status::InProgress,
                "2026-11-29T08:00:00+00:00",
            ),
            task("TASK-000004", Status::Todo, "2026-11-29T08:30:00+01:00"),
            task("TASK-000005", Status::Blocked, "2026-11-29T08:00:00+01:00"),
        ];
        let listed = vec![
            "TASK-000004".to_owned(),
            "TASK-000009".to_owned(),
            "TASK-000002".to_owned(),
        ];
        assert_eq!(
            arrange(&tasks, &listed),
            vec!["TASK-000004", "TASK-000005", "TASK-000003", "TASK-000001"]
        );
    }

    #[test]
    fn moves() {
        let order: Vec<String> = ["A", "P", "B", "C"].iter().map(|s| s.to_string()).collect();
        let todo = |id: &str| id != "P";
        assert_eq!(
            moved(&order, "C", Position::Top, &todo),
            ["C", "A", "P", "B"]
        );
        assert_eq!(
            moved(&order, "A", Position::Bottom, &todo),
            ["P", "B", "C", "A"]
        );
        assert_eq!(
            moved(&order, "C", Position::Todo(1), &todo),
            ["A", "P", "C", "B"]
        );
        assert_eq!(
            moved(&order, "A", Position::Todo(9), &todo),
            ["P", "B", "C", "A"]
        );
        assert_eq!(
            moved(&order, "N", Position::Todo(0), &todo),
            ["N", "A", "P", "B", "C"]
        );
    }
}

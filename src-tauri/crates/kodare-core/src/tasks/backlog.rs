//! The backlog's order, `tasks/backlog.yaml`, top first and apart from the task files, so a reorder
//! never rewrites one. Read leniently: open tasks the file does not list follow by creation time;
//! unknown, malformed and repeated IDs are skipped and reported.

use std::collections::HashSet;

use super::model::{is_task_id, Status, Task, SCHEMA_VERSION};
use crate::records::check::{self, index, shorten, wrong_type, Code, Cx, Obj, Problem};
use crate::records::yaml::Value;
use crate::time::instant;

/// The well-formed IDs, each once, and the problems found.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Order {
    pub ids: Vec<String>,
    pub problems: Vec<Problem>,
}

/// An empty file is an empty order.
pub fn parse(bytes: &[u8]) -> Order {
    parse_ids(bytes, "order", "backlog.yaml")
}

/// Of a file with `schema_version` and one list of task IDs, `field`. An empty file is an empty
/// list.
pub fn parse_ids(bytes: &[u8], field: &str, file: &str) -> Order {
    let root = match check::parse(bytes) {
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

/// One ID per line, so merges stay simple.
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

/// The tasks that are not done: those `listed` names, in its order, then the others oldest first.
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

/// Where a moved task goes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Position {
    /// The next task.
    Top,
    /// After every other task.
    Bottom,
    /// At this index among the todo tasks, as the Todo list shows them; past the end is after the
    /// last one.
    Todo(usize),
}

/// `todo` tells which IDs are todo tasks. `id` is added when it is not in `order`.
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

    #[test]
    fn what_is_wrong_in_the_order_is_told_and_the_rest_is_kept() {
        let read = parse(b"order: [TASK-000002, nope, TASK-000002, 7, TASK-000001]\nextra: 1\n");
        assert_eq!(read.ids, ["TASK-000002", "TASK-000001"]);
        assert_eq!(read.problems.len(), 4);
        for broken in [&b"order: [a"[..], b"order: 3"] {
            assert_eq!(parse(broken).problems.len(), 1);
        }
        assert_eq!(parse(emit(&read.ids).as_bytes()).ids, read.ids);
    }

    /// A place is counted among the todo tasks, which are the ones the page shows; `P` is in progress.
    #[test]
    fn a_task_moves_among_the_todo_tasks() {
        let order = ["A", "P", "B", "C"].map(str::to_owned);
        for (id, to, moved_to) in [
            ("C", Position::Top, "CAPB"),
            ("A", Position::Bottom, "PBCA"),
            ("C", Position::Todo(1), "APCB"),
            ("A", Position::Todo(9), "PBCA"),
            ("N", Position::Todo(0), "NAPBC"),
        ] {
            assert_eq!(moved(&order, id, to, &|id| id != "P").concat(), moved_to);
        }
    }
}

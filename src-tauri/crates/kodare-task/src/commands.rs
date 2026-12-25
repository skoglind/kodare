//! The commands. Changes go through the CLI's write gate and the core's operations.

use std::path::{Path, PathBuf};
use std::time::SystemTime;

use kodare_core::tasks::archive;
use kodare_core::tasks::backlog;
use kodare_core::tasks::board::{self, Board, FileProblem, FileStatus, TaskState};
use kodare_core::tasks::file::{log_line, read_task, validate_draft, MAX_FILE_BYTES};
use kodare_core::tasks::folder::{self, Folder};
use kodare_core::tasks::model::{claimed_id, Actor, Status, Task, BACKLOG_FILE};
use kodare_core::tasks::ops::{self, Change, Place, Saved, TaskError};
use kodare_core::tasks::rules::TaskRules;

use crate::args::Input;
use crate::report::{self, json_text, printable, problem_line, OK, PROBLEMS};
use kodare_core::cli::locate::Location;

/// The top of the backlog, shown by `list` without `--all`.
const TOP_SHOWN: usize = 20;

/// What every command gets.
pub struct Ctx {
    pub location: Location,
    /// From the settings files.
    pub rules: TaskRules,
    /// The parallel agents there can be.
    pub agents: Vec<String>,
}

impl Ctx {
    pub fn tasks(&self) -> &Path {
        &self.location.folder
    }

    fn from(&self) -> &'static str {
        self.location.source.describe()
    }

    /// The AI workspace (canonical) and the tasks folder's name in it.
    fn place(&self) -> Result<(PathBuf, PathBuf), String> {
        let dir = self.tasks();
        let (Some(parent), Some(name)) = (dir.parent(), dir.file_name()) else {
            return Err(format!(
                "{} is not a tasks folder inside an AI workspace",
                dir.display()
            ));
        };
        let aiws = kodare_core::platform::os::canonicalize(parent).map_err(|e| {
            format!(
                "the AI workspace {} of the tasks folder cannot be read ({e}; {})",
                parent.display(),
                self.from()
            )
        })?;
        Ok((aiws, PathBuf::from(name)))
    }

    /// Newest change first; none when the folder does not exist.
    pub fn archived(&self) -> Result<(Vec<TaskState>, Vec<FileProblem>), String> {
        let (aiws, name) = self.place()?;
        match archive::archived(&aiws, &name) {
            Ok(t) => Ok(t),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Default::default()),
            Err(e) => Err(format!(
                "the archive of {} cannot be read: {e}",
                self.tasks().display()
            )),
        }
    }

    /// None when the folder does not exist yet.
    pub fn board(&self) -> Result<Option<Board>, String> {
        let dir = self.tasks();
        let (aiws, name) = self.place()?;
        match board::derive(&aiws, &name, SystemTime::now()) {
            Ok(b) => Ok(Some(b)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(format!(
                "the tasks folder {} cannot be read: {e} ({})",
                dir.display(),
                self.from()
            )),
        }
    }

    /// Keep it alive until the last write: it holds the AI workspace's lock. A missing folder is
    /// made when `create`.
    pub fn gate(&self, create: bool) -> Result<Folder, String> {
        let got = match &self.location.project {
            Some(p) => folder::gate_external(&p.status, &p.id, &p.root, create),
            None => folder::gate_external_folder(self.tasks(), create),
        };
        got.map_err(|r| r.message())
    }
}

/// `claude`, or `claude (agent a-one)`.
fn assignee(t: &Task) -> String {
    let who = t.assignee.as_str();
    t.agent()
        .map_or_else(|| who.to_owned(), |a| format!("{who} (agent {a})"))
}

/// `TASK-000012  in_progress  "Title"  [bug, ui]  claude  — blocked reason`
fn line(t: &Task) -> String {
    let mut out = format!("{}  {:<11}  {:?}", t.id, t.status.as_str(), t.title);
    if !t.labels.is_empty() {
        out.push_str(&format!("  [{}]", t.labels.join(", ")));
    }
    out.push_str(&format!("  {}", assignee(t)));
    if let Some(r) = &t.blocked_reason {
        out.push_str(&format!("  — {r}"));
    }
    out
}

fn file_lines(dir: &Path, f: &FileProblem) -> Vec<String> {
    let shown = dir.join(&f.name).display().to_string();
    let mut out: Vec<String> = f.problems.iter().map(|p| problem_line(&shown, p)).collect();
    match (f.status, &f.detail) {
        (FileStatus::Unreadable, d) => out.push(printable(&format!(
            "{shown}: unreadable: {}",
            d.as_deref().unwrap_or("the file cannot be read")
        ))),
        (FileStatus::Incomplete, _) => {
            out = vec![printable(&format!(
                "{shown}: incomplete (being written; check again)"
            ))]
        }
        _ => {}
    }
    out
}

/// What `list` shows of the board.
#[derive(Clone, Copy, PartialEq, Eq)]
enum View {
    Only(Status),
    /// The default: the counts, what is going on in full, the top of the backlog.
    Top,
    /// Every task, grouped.
    All,
}

/// Grouped by status. [`View::Top`] starts with the counts, leaves Done to its count and cuts Todo
/// after [`TOP_SHOWN`].
fn board_text(b: &Board, view: View) -> String {
    let mut out = String::new();
    let groups = [
        Status::InProgress,
        Status::Blocked,
        Status::InReview,
        Status::Todo,
        Status::Done,
    ];
    let count = |s: Status| b.tasks.iter().filter(|t| t.task.status == s).count();
    if view == View::Top && !b.tasks.is_empty() {
        let counts: Vec<String> = groups
            .iter()
            .map(|s| format!("{} {}", count(*s), s.as_str()))
            .collect();
        out.push_str(&format!("counts: {}\n", counts.join(", ")));
    }
    for status in groups {
        if matches!(view, View::Only(o) if o != status)
            || (view == View::Top && status == Status::Done)
        {
            continue;
        }
        let tasks: Vec<&TaskState> = b.tasks.iter().filter(|t| t.task.status == status).collect();
        if tasks.is_empty() && !matches!(view, View::Only(_)) {
            continue;
        }
        let limit = if view == View::Top && status == Status::Todo {
            TOP_SHOWN
        } else {
            usize::MAX
        };
        let title = match status {
            Status::Todo if tasks.len() > limit => format!(
                "Todo (the backlog's order; the top {limit} of {}, --all for all)",
                tasks.len()
            ),
            Status::Todo => "Todo (the backlog's order: the top one is next)".to_owned(),
            s => s.label().to_owned(),
        };
        out.push_str(&format!("{title}\n"));
        if tasks.is_empty() {
            out.push_str("  none\n");
        }
        for t in tasks.into_iter().take(limit) {
            out.push_str(&format!("  {}\n", line(&t.task)));
        }
    }
    if view == View::Top && count(Status::Done) > 0 {
        out.push_str("Done: --status done lists them\n");
    }
    if b.tasks.is_empty() && !matches!(view, View::Only(_)) {
        out.push_str("no tasks\n");
    }
    out
}

fn problems_text(dir: &Path, b: &Board) -> String {
    let mut out = String::new();
    let bad: Vec<&FileProblem> = b.files.iter().collect();
    if !bad.is_empty() {
        out.push_str("files with problems (details: kodare-task validate):\n");
        for f in bad {
            let first = file_lines(dir, f).into_iter().next().unwrap_or_default();
            out.push_str(&format!("  {first}\n"));
        }
    }
    for p in &b.backlog_problems {
        out.push_str(&format!(
            "  {}\n",
            problem_line(&dir.join(BACKLOG_FILE).display().to_string(), p)
        ));
    }
    out
}

fn no_folder_text(ctx: &Ctx) -> String {
    format!(
        "tasks: {} ({})\nno tasks yet: the folder does not exist (kodare-task new creates it)\n",
        ctx.tasks().display(),
        ctx.from()
    )
}

fn json_head(ctx: &Ctx) -> serde_json::Map<String, serde_json::Value> {
    let mut map = serde_json::Map::new();
    map.insert(
        "tasksFolder".into(),
        ctx.tasks().display().to_string().into(),
    );
    map.insert("tasksFolderFrom".into(), ctx.from().into());
    map
}

pub fn list(ctx: &Ctx, status: Option<Status>, all: bool, json: bool) -> u8 {
    let board = match ctx.board() {
        Ok(b) => b,
        Err(why) => return report::refuse(&why),
    };
    let bad = board.as_ref().is_some_and(Board::has_invalid);
    if json {
        let mut map = json_head(ctx);
        let exists = board.is_some();
        let mut b = board.unwrap_or_default();
        if let Some(s) = status {
            b.tasks.retain(|t| t.task.status == s);
        }
        map.insert("exists".into(), exists.into());
        map.insert("next".into(), b.next().map(|t| t.task.id.clone()).into());
        if let Ok(serde_json::Value::Object(rest)) = serde_json::to_value(&b) {
            map.extend(rest);
        }
        println!("{}", json_text(&serde_json::Value::Object(map)));
    } else {
        let Some(b) = board else {
            print!("{}", printable(&no_folder_text(ctx)));
            return OK;
        };
        let head = format!("tasks: {} ({})\n", ctx.tasks().display(), ctx.from());
        let view = match (status, all) {
            (Some(s), _) => View::Only(s),
            (None, true) => View::All,
            (None, false) => View::Top,
        };
        let text = head + &board_text(&b, view) + &problems_text(ctx.tasks(), &b);
        print!("{}", printable(&text));
    }
    if bad {
        PROBLEMS
    } else {
        OK
    }
}

fn task_text(t: &TaskState, dir: &Path) -> String {
    let task = &t.task;
    let mut out = format!("{}  {}  {:?}\n", task.id, task.status.label(), task.title);
    out.push_str(&format!("file: {}\n", dir.join(&t.file).display()));
    out.push_str(&format!(
        "status: {}  assignee: {}  created: {} by {}  updated: {}\n",
        task.status.as_str(),
        assignee(task),
        task.created_at,
        task.created_by.as_str(),
        task.updated_at
    ));
    if !task.labels.is_empty() {
        out.push_str(&format!("labels: {}\n", task.labels.join(", ")));
    }
    if !task.refs.is_empty() {
        out.push_str(&format!("refs: {}\n", task.refs.join(", ")));
    }
    if let Some(r) = &task.blocked_reason {
        let from = task.blocked_from.map_or("todo", Status::as_str);
        out.push_str(&format!("blocked: {r} (unblock returns it to {from})\n"));
    }
    let section = |out: &mut String, heading: &str, text: &str| {
        out.push_str(&format!("\n## {heading}\n\n"));
        if !text.is_empty() {
            out.push_str(text);
            out.push('\n');
        }
    };
    section(&mut out, "Description", &task.description);
    section(&mut out, "Done when", &task.done_when);
    for s in &task.sections {
        section(&mut out, s.heading.as_deref().unwrap_or("(text)"), &s.text);
    }
    let log: Vec<String> = task.log.iter().map(log_line).collect();
    section(&mut out, "Log", &log.join("\n"));
    out
}

fn show_one(ctx: &Ctx, t: Option<&TaskState>, json: bool, none: &str) -> u8 {
    show_task(ctx, t, false, json, none)
}

fn show_task(ctx: &Ctx, t: Option<&TaskState>, archived: bool, json: bool, none: &str) -> u8 {
    if json {
        let mut map = json_head(ctx);
        if archived {
            map.insert("archived".into(), true.into());
        }
        map.insert(
            "task".into(),
            t.and_then(|t| serde_json::to_value(t).ok())
                .unwrap_or(serde_json::Value::Null),
        );
        println!("{}", json_text(&serde_json::Value::Object(map)));
        return OK;
    }
    match t {
        Some(t) if archived => print!(
            "{}",
            printable(&format!(
                "archived (read-only): {}\n{}",
                ctx.tasks().join(&t.file).display(),
                task_text(t, ctx.tasks())
            ))
        ),
        Some(t) => print!("{}", printable(&task_text(t, ctx.tasks()))),
        None => println!("{none}"),
    }
    OK
}

pub fn next(ctx: &Ctx, json: bool) -> u8 {
    let board = match ctx.board() {
        Ok(b) => b,
        Err(why) => return report::refuse(&why),
    };
    let b = board.unwrap_or_default();
    show_one(ctx, b.next(), json, "no todo task: the backlog is empty")
}

pub fn show(ctx: &Ctx, id: &str, json: bool) -> u8 {
    let b = match ctx.board() {
        Ok(Some(b)) => b,
        Ok(None) => {
            return report::refuse(&format!(
                "{id} does not exist: there is no tasks folder {} yet",
                ctx.tasks().display()
            ))
        }
        Err(why) => return report::refuse(&why),
    };
    if let Some(t) = b.task(id) {
        return show_one(ctx, Some(t), json, "");
    }
    match b.files.iter().find(|f| claimed_id(&f.name) == Some(id)) {
        Some(f) => {
            for l in file_lines(ctx.tasks(), f) {
                eprintln!("{l}");
            }
            report::refuse(&format!("{id} is not a valid task file"))
        }
        None => {
            let (aiws, name) = match ctx.place() {
                Ok(p) => p,
                Err(why) => return report::refuse(&why),
            };
            match archive::archived_task(&aiws, &name, id) {
                Ok(Some(Ok(t))) => show_task(ctx, Some(&t), true, json, ""),
                Ok(Some(Err(why))) => {
                    report::refuse(&format!("the archived {id} is not a valid task: {why}"))
                }
                Ok(None) => {
                    report::refuse(&format!("{id} does not exist in {}", ctx.tasks().display()))
                }
                Err(e) => report::refuse(&format!(
                    "the archive of {} cannot be read: {e}",
                    ctx.tasks().display()
                )),
            }
        }
    }
}

/// Newest change first.
pub fn list_archived(ctx: &Ctx, json: bool) -> u8 {
    let (tasks, problems) = match ctx.archived() {
        Ok(t) => t,
        Err(why) => return report::refuse(&why),
    };
    for p in &problems {
        let why = p.detail.as_deref().unwrap_or_default();
        eprintln!("{}", printable(&format!("{} is left out: {why}", p.name)));
    }
    if json {
        let mut map = json_head(ctx);
        map.insert(
            "archived".into(),
            serde_json::to_value(&tasks).unwrap_or_default(),
        );
        println!("{}", json_text(&serde_json::Value::Object(map)));
        return OK;
    }
    let mut out = format!(
        "tasks: {} ({})\nArchived (read-only; newest first)\n",
        ctx.tasks().display(),
        ctx.from()
    );
    if tasks.is_empty() {
        out.push_str("  none\n");
    }
    for t in &tasks {
        out.push_str(&format!("  {}  {}\n", line(&t.task), t.file));
    }
    print!("{}", printable(&out));
    OK
}

fn task_error(ctx: &Ctx, e: TaskError) -> u8 {
    match e {
        TaskError::NotFound(id) => {
            report::refuse(&format!("{id} does not exist in {}", ctx.tasks().display()))
        }
        other => report::refuse(&format!("{other}; nothing was written")),
    }
}

pub fn new(ctx: &Ctx, input: &Input, top: bool, by: Actor) -> u8 {
    let shown = input.shown();
    let bytes = match input.read(MAX_FILE_BYTES) {
        Ok(b) => b,
        Err(why) => return report::refuse(&why),
    };
    let draft = match validate_draft(&bytes) {
        Ok(d) => d,
        Err(problems) => {
            let why = "the draft is not a valid task; nothing was created";
            return crate::PROGRAM.refuse_file(&shown, &problems, why);
        }
    };
    let folder = match ctx.gate(true) {
        Ok(f) => f,
        Err(why) => return report::refuse(&why),
    };
    match ops::create(&folder, &draft, by, top, SystemTime::now()) {
        Ok(saved) => {
            let t = saved.state;
            println!(
                "{}",
                printable(&format!(
                    "{} {}",
                    t.task.id,
                    folder.path().join(&t.file).display()
                ))
            );
            warn_saved(saved.warning);
            OK
        }
        Err(e) => task_error(ctx, e),
    }
}

/// The task was saved but its place in the order was not: the exit code stays 0.
fn warn_saved(warning: Option<String>) {
    if let Some(w) = warning {
        crate::PROGRAM.say(&format!("warning: {w}"));
    }
}

pub fn change(ctx: &Ctx, id: &str, change: &Change, by: Actor) -> u8 {
    let folder = match ctx.gate(false) {
        Ok(f) => f,
        Err(why) => return report::refuse(&why),
    };
    changed(
        ctx,
        ops::change(
            &folder,
            id,
            change,
            by,
            &ctx.rules,
            &ctx.agents,
            SystemTime::now(),
        ),
    )
}

pub fn move_to(ctx: &Ctx, id: &str, to: &Place, by: Actor) -> u8 {
    let folder = match ctx.gate(false) {
        Ok(f) => f,
        Err(why) => return report::refuse(&why),
    };
    changed(
        ctx,
        ops::move_to(&folder, id, to, by, &ctx.rules, SystemTime::now()),
    )
}

fn changed(ctx: &Ctx, result: Result<Saved, TaskError>) -> u8 {
    match result {
        Ok(saved) => {
            println!("{}", printable(&line(&saved.state.task)));
            warn_saved(saved.warning);
            OK
        }
        Err(e) => task_error(ctx, e),
    }
}

/// Moves a done task, unchanged.
pub fn archive(ctx: &Ctx, id: &str) -> u8 {
    let folder = match ctx.gate(false) {
        Ok(f) => f,
        Err(why) => return report::refuse(&why),
    };
    match ops::archive(&folder, id, SystemTime::now()) {
        Ok(a) => {
            println!(
                "{}",
                printable(&format!(
                    "{id} archived: {}",
                    folder.path().join(a.file()).display()
                ))
            );
            OK
        }
        Err(e) => task_error(ctx, e),
    }
}

/// The user's only (`--as user`); the ID is never used again.
pub fn delete(ctx: &Ctx, id: &str, by: Actor) -> u8 {
    let folder = match ctx.gate(false) {
        Ok(f) => f,
        Err(why) => return report::refuse(&why),
    };
    match ops::delete(&folder, id, None, by, SystemTime::now()) {
        Ok(t) => {
            println!(
                "{}",
                printable(&format!(
                    "{id} deleted ({:?}); its ID is not used again",
                    t.task.title
                ))
            );
            OK
        }
        Err(e) => task_error(ctx, e),
    }
}

/// The whole folder.
pub fn validate(ctx: &Ctx) -> u8 {
    let b = match ctx.board() {
        Ok(Some(b)) => b,
        Ok(None) => {
            print!("{}", printable(&no_folder_text(ctx)));
            return OK;
        }
        Err(why) => return report::refuse(&why),
    };
    let dir = ctx.tasks();
    let mut bad = 0usize;
    for f in &b.files {
        if f.status != FileStatus::Incomplete {
            bad += 1;
        }
        for l in file_lines(dir, f) {
            println!("{l}");
        }
    }
    for p in &b.backlog_problems {
        println!(
            "{}",
            problem_line(&dir.join(BACKLOG_FILE).display().to_string(), p)
        );
    }
    for t in &b.tasks {
        for k in &t.task.kept {
            let note = format!(
                "{}: note: this Kodare does not know the field \"{}\" and keeps it as it is",
                t.task.id, k.key
            );
            println!("{}", printable(&note));
        }
    }
    for t in &b.tasks {
        let problems = ops::unwritable(t);
        bad += usize::from(!problems.is_empty());
        for p in &problems {
            println!(
                "{}",
                problem_line(&dir.join(&t.file).display().to_string(), p)
            );
        }
    }
    let retired = retired_lines(dir);
    for l in &retired {
        println!("{l}");
    }
    let checked = b.tasks.len() + b.files.len();
    if bad == 0 && b.backlog_problems.is_empty() && retired.is_empty() {
        println!(
            "{}",
            printable(&format!(
                "{checked} task files checked in {}: no problems",
                dir.display()
            ))
        );
        OK
    } else {
        println!(
            "{}",
            printable(&format!(
                "{bad} of {checked} task files have problems{}{}",
                if b.backlog_problems.is_empty() {
                    ""
                } else {
                    "; backlog.yaml has problems"
                },
                if retired.is_empty() {
                    ""
                } else {
                    "; the archived or deleted tasks have problems"
                }
            ))
        );
        PROBLEMS
    }
}

/// What in `deleted.yaml` or the archive stops `new`.
fn retired_lines(dir: &Path) -> Vec<String> {
    let deleted = dir.join(archive::DELETED_FILE);
    if deleted.symlink_metadata().is_ok() {
        let lines = check_file(&deleted, &deleted.display().to_string());
        if !lines.is_empty() {
            return lines;
        }
    }
    let retired = kodare_core::fs::beneath::open_root(dir)
        .and_then(|fd| archive::retired_highest(kodare_core::platform::sys::AsFd::as_fd(&fd)));
    retired
        .err()
        .map(|e| printable(&format!("{}: {e}", dir.display())))
        .into_iter()
        .collect()
}

/// A task file by its name, `backlog.yaml`, or else a draft for `new`.
fn check_file(path: &Path, shown: &str) -> Vec<String> {
    let bytes = match Input::File(path.to_path_buf()).read(MAX_FILE_BYTES) {
        Ok(b) => b,
        Err(why) => return vec![printable(&format!("{shown}: {why}"))],
    };
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let problems = if name == BACKLOG_FILE {
        backlog::parse(&bytes).problems
    } else if name == archive::DELETED_FILE {
        archive::parse_deleted(&bytes).problems
    } else if claimed_id(&name).is_some() {
        match read_task(&name, &bytes) {
            Ok((task, unwritable)) => ops::unwritable(&TaskState {
                file: name,
                sha256: String::new(),
                task,
                unwritable,
            }),
            Err(problems) => problems,
        }
    } else {
        validate_draft(&bytes).err().unwrap_or_default()
    };
    problems.iter().map(|p| problem_line(shown, p)).collect()
}

/// Each file on its own, relative to `cwd`; no tasks folder is looked for.
pub fn validate_files(cwd: &Path, files: &[PathBuf]) -> u8 {
    let mut bad = 0usize;
    for path in files {
        let shown = printable(&path.display().to_string());
        let lines = check_file(&cwd.join(path), &shown);
        if lines.is_empty() {
            println!("{shown}: ok");
        } else {
            bad += 1;
            for l in lines {
                println!("{l}");
            }
        }
    }
    if bad == 0 {
        OK
    } else {
        println!("{bad} of {} files have problems", files.len());
        PROBLEMS
    }
}

/// Shows the AI workspace's initialization status, or writes `state` into it: only into a file
/// Kodare created, as the command creates nothing outside `tasks/`.
pub fn init(
    ctx: &Ctx,
    state: Option<kodare_core::aiws::init_status::State>,
    note: Option<&str>,
) -> u8 {
    use kodare_core::aiws::init_status::{self, Read, Writer};
    let Some(aiws) = ctx.tasks().parent() else {
        return report::refuse("the tasks folder has no AI workspace above it");
    };
    let read = init_status::read(aiws);
    let Some(state) = state else {
        match read {
            Read::None => println!("not delivered (Kodare's Initialize has not run here)"),
            Read::Valid { file } => {
                let note = file.note.map(|n| format!("  — {n}")).unwrap_or_default();
                let by = match file.by {
                    Writer::Kodare => "Kodare",
                    Writer::Cli => "kodare-task",
                };
                println!(
                    "{}  {}  by {by}{}",
                    file.state.as_str(),
                    file.updated_at,
                    report::printable(&note)
                );
            }
            Read::Unknown { reason } => println!("unknown: {}", report::printable(&reason)),
        }
        return report::OK;
    };
    if matches!(read, Read::None) {
        return report::refuse(&format!(
            "{} does not exist: start the initialization from Kodare first; nothing was written",
            init_status::path(aiws).display()
        ));
    }
    // Through the write gate, like every other writing command. Held until the file is written.
    let gated = match &ctx.location.project {
        Some(p) => kodare_core::aiws::lock::gate_external(&p.status, &p.id, &p.root),
        None => kodare_core::aiws::lock::gate_external_folder(aiws),
    };
    let _hold = match gated {
        Ok(hold) => hold,
        Err(refusal) => return report::refuse(&refusal.message()),
    };
    match init_status::write(aiws, state, Writer::Cli, note) {
        Ok(file) => {
            println!("{}  {}", file.state.as_str(), file.updated_at);
            report::OK
        }
        Err(e) => report::refuse(&e.to_string()),
    }
}

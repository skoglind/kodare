//! Serializes one sample of every payload into `src/ipc/contract.sample.ts` with the TypeScript type the frontend
//! gives it: `npm run typecheck` fails when the two sides differ, this test when the file is not what the backend
//! sends now.
//!
//! Regenerate after an intended change: `KODARE_UPDATE_CONTRACT=1 cargo test --workspace --test app ipc_contract::`.

use std::path::PathBuf;
use std::time::{Duration, UNIX_EPOCH};

use kodare_core::decisions::model::{AnsweredBy, Category, FileLink, Priority, QuestionKind};
use kodare_core::decisions::status::{
    derive_entries, FileBytes, RawEntry, ReasonCode, Status, Was,
};
use kodare_core::records::check::{Code, Problem};
use kodare_lib::activity::Provenance;
use kodare_lib::decisions::{
    AnswerProvenance, DecisionCounts, DecisionDetail, DecisionEntry, DecisionsSummary,
    RecordedAnswer,
};
use kodare_lib::pty::claude_input::typing::Kind;
use kodare_lib::pty::followers::drive::Shown;

use kodare_lib::aiws::marker::Owner;
use kodare_lib::app_state::{AppSession, AppState, AppStateLoaded, WindowState};
use kodare_lib::error::AppError;
use kodare_lib::files::drop::{DropMessage, ImportResult, Point};
use kodare_lib::followers::{FollowersEvent, SaveEvent, SaveOutcome, SaveState};
use kodare_lib::fs::editorconfig::{EditorConfig, EndOfLine, IndentStyle};
use kodare_lib::fs::list::{DirEntry, DirListing, EntryKind};
use kodare_lib::fs::read::{Baseline, Encoding, FileContent};
use kodare_lib::fs::walk::FileList;
use kodare_lib::fs::write::{ExpectedBaseline, WriteOutcome};
use kodare_lib::pictures::{Picture, PictureList};
use kodare_lib::project::registry::OpenResult;
use kodare_lib::project::state::{
    DocumentTab, DocumentsState, ExplorerState, Layout, ProjectState, QuickOpenState, TerminalRole,
    TerminalState, TerminalsState,
};
use kodare_lib::pty::commands::{ExitMessage, ScreenMessage, ScreenSize, SpawnResult};
use kodare_lib::pty::session::ExitInfo;
use kodare_lib::search::{Hit, SearchMessage};
use kodare_lib::settings::{
    self, GlobalSettings, ProjectAiWorkspace, ProjectSettings, SettingsLoaded,
};
use kodare_lib::tasks::{TaskCounts, TaskDetail, TaskEntry, TasksSummary};
use kodare_testkit::all_of;

fn rows_with_runs() -> Vec<kodare_core::usage_rules::Row> {
    use kodare_core::usage_rules::{Runs, UsageRules};
    let mut rows = UsageRules::default().five_hour.rows;
    let runs = |model: &str, effort: &str| Runs {
        model: Some(model.into()),
        effort: Some(effort.into()),
    };
    rows[1].main = runs("sonnet", "high");
    rows[1].agents = runs("sonnet", "medium");
    rows
}

fn save_outcomes_sample() -> [SaveOutcome; 3] {
    [
        (SaveState::Saved, None),
        (SaveState::NotWritten, None),
        (SaveState::NotAsked, Some("Claude Code is busy".to_owned())),
    ]
    .map(|(state, reason)| SaveOutcome {
        project_id: "p1".into(),
        state,
        reason,
    })
}

/// A project held back, with every field set.
fn keep_going_sample() -> Vec<kodare_lib::keep_going::KeepGoing> {
    use kodare_lib::keep_going::{KeepGoing, Why};
    let all = all_of!(Why: Ask, Off, NotYet, NothingCame, Most, Usage, NoTasks, Done);
    let of = |why| KeepGoing {
        why,
        line: (why == Why::Ask).then(|| "Kodare: keep going: …".into()),
        asked_at: (why != Why::Off).then_some(1_800_000_000_000),
        in_row: 1,
    };
    all.map(of).into()
}

fn usage_control_sample() -> kodare_lib::usage_control::UsageControlView {
    use kodare_core::usage_rules::{in_force, AfterReset, Figure, Figures, Mode, UsageRules};
    let figures = Figures {
        captured_at: 1,
        five_hour: Some(Figure {
            percent: 98.5,
            resets_at: Some(9),
        }),
        seven_day: None,
    };
    let mut rules = UsageRules::default();
    rules.five_hour.rows = rows_with_runs();
    let force = in_force(&rules, Some(&figures), 2);
    kodare_lib::usage_control::UsageControlView {
        agent: kodare_lib::agent::AgentId::Claude,
        mode: Mode::Enforce,
        captured_at: Some(1),
        until: force.first_reset(),
        in_force: force,
        ignore_until: Some(3),
        held: Some(kodare_lib::usage_control::HeldView {
            until: Some(9),
            action: AfterReset::Resume,
            due: false,
            computer: false,
        }),
        agents: 2,
        own_max: Some(3),
        computer: Some(kodare_lib::usage_computer::ComputerRule {
            resource: kodare_core::computer::Resource::Memory,
            stops: true,
            ignored: false,
        }),
        switch: Some(kodare_lib::usage_model::Switch {
            kind: kodare_lib::usage_model::Kind::Model,
            to: "sonnet".into(),
        }),
        kept: vec![kodare_lib::usage_model::Kind::Effort],
    }
}

/// From the `valid/` fixture folder, with fixed times, so that the sample is the same on every run.
fn decision_samples() -> (DecisionDetail, DecisionsSummary) {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("crates/kodare-core/tests/fixtures/decisions/valid");
    let mut names: Vec<_> = std::fs::read_dir(&dir)
        .unwrap()
        .map(|e| e.unwrap().file_name())
        .collect();
    names.sort();
    let entries = names
        .into_iter()
        .map(|name| RawEntry {
            read: Some(Ok(FileBytes {
                bytes: std::fs::read(dir.join(&name)).unwrap(),
                mtime: UNIX_EPOCH,
            })),
            name,
            is_dir: false,
        })
        .collect();
    let now = UNIX_EPOCH + Duration::from_secs(1_800_000_000);
    let inbox = derive_entries(entries, now, None);
    let mut state = inbox.decision("DEC-000013").unwrap().clone();
    let problem = Problem {
        code: Code::TooLarge,
        path: "answers[0]".into(),
        message: "x".into(),
        line: Some(1),
        column: Some(2),
    };
    state.answers[0].problems.push(problem.clone());
    state.first_seen = Some("2026-11-28T16:00:00Z".into());
    state.used = inbox.decision("DEC-000012").unwrap().used.clone();
    state.archived = true;
    if let Some(d) = state.decision.as_mut() {
        d.context.files.push(FileLink {
            path: "docs/reports.md".into(),
            line: Some(3),
            note: Some("x".into()),
        });
        if let QuestionKind::Single { options, .. } = &mut d.questions[0].kind {
            for option in options {
                option.description = Some("x".into());
            }
        }
    }
    // The optional keys the fixture leaves out here but has elsewhere: `Full` takes them by name.
    if let Some(answer) = state.answers[0].answer.as_mut() {
        answer.note = Some("x".into());
        answer.x_said_in_chat = Some("x".into());
        answer.answers[0].option_ids = Some(vec!["plain".into()]);
    }
    if let Some(proposal) = state.proposal.as_mut().and_then(|p| p.proposal.as_mut()) {
        proposal.answers[0].option_ids = Some(vec!["plain".into()]);
    }
    let mut files: Vec<_> = inbox
        .files
        .iter()
        .filter(|f| f.decision_id.as_deref() == Some("DEC-000013"))
        .cloned()
        .collect();
    files[0].problems.push(problem);
    files[0].detail = Some("x".into());
    let detail = DecisionDetail {
        revision: 4,
        provenance: vec![AnswerProvenance {
            version: 1,
            provenance: Provenance::Kodare,
            recorded_at: Some("2026-11-28T16:31:00.000Z".into()),
        }],
        missing_files: vec!["docs/reports.md".into()],
        recorded_answers_lost: vec![RecordedAnswer {
            version: 2,
            file: "DEC-000013.answer.2.yaml".into(),
            recorded_at: "2026-11-28T16:40:00.000Z".into(),
            changed: false,
        }],
        files,
        state,
    };
    let summary = DecisionsSummary {
        revision: 4,
        unavailable: None,
        counts: DecisionCounts {
            pending: 1,
            blocking: 1,
            answered: 1,
            superseded: 1,
            withdrawn: 1,
            invalid: 1,
            incomplete: 1,
            archived: 3,
        },
        entries: vec![DecisionEntry {
            id: "DEC-000012".into(),
            status: Status::Withdrawn,
            was: Some(Was::Answered),
            sha256: Some("ab".into()),
            title: Some("t".into()),
            category: Some(Category::DataModel),
            priority: Some(Priority::Blocking),
            created_at: Some("2026-11-28T14:05:00+01:00".into()),
            blocked_tasks: vec!["T-42".into()],
            unanswered_required: Some(0),
            active_version: Some(2),
            versions: 2,
            answered_by: Some(AnsweredBy::ClaudeAuto),
            provenance: Some(Provenance::External),
            edited_after_seen: false,
            last_event_at: Some("2026-11-28T15:00:00Z".into()),
            reasons: vec![ReasonCode::DecisionEdited],
            warnings: 1,
            recorded_answers_lost: 1,
            used: true,
            archived: true,
        }],
    };
    (detail, summary)
}

/// A task with every optional field set, and a summary with one entry of each shape.
fn task_samples() -> (TaskDetail, TasksSummary) {
    use kodare_core::tasks::board::{FileProblem, FileStatus, TaskState};
    use kodare_core::tasks::model::{Actor, Assignee, LogEntry, Section, Status, Task};
    let problem = Problem {
        code: Code::BadId,
        path: "id".into(),
        message: "x".into(),
        line: Some(3),
        column: Some(5),
    };
    let log = LogEntry {
        at: Some("2026-11-29 15:40".into()),
        by: Some("claude".into()),
        text: "blocked — waits".into(),
    };
    let task = Task {
        schema_version: 1,
        id: "TASK-000001".into(),
        title: "Terminals keep the user's PATH order".into(),
        status: Status::Blocked,
        created_at: "2026-11-29T15:10:00+01:00".into(),
        updated_at: "2026-11-29T15:40:00+01:00".into(),
        created_by: Actor::User,
        assignee: Assignee::Claude,
        labels: vec!["bug".into()],
        blocked_reason: Some("waits".into()),
        blocked_from: Some(Status::InProgress),
        refs: vec!["PROJ-4".into()],
        kept: Vec::new(),
        description: "The PATH order.".into(),
        done_when: "- [ ] Tests green.".into(),
        sections: vec![Section {
            heading: Some("Notes".into()),
            text: "Kept.".into(),
        }],
        log: vec![log.clone()],
    };
    let detail = TaskDetail {
        revision: 3,
        archived: false,
        agent: Some("a-one".into()),
        state: TaskState {
            file: "TASK-000001.md".into(),
            sha256: "2cf24dba".into(),
            task,
            unwritable: Vec::new(),
        },
    };
    let entry = TaskEntry {
        id: "TASK-000001".into(),
        title: "Terminals keep the user's PATH order".into(),
        status: Status::Blocked,
        assignee: Assignee::Claude,
        agent: Some("a-one".into()),
        labels: vec!["bug".into()],
        blocked_reason: Some("waits".into()),
        refs: vec!["PROJ-4".into()],
        created_by: Actor::User,
        created_at: "2026-11-29T15:10:00+01:00".into(),
        updated_at: "2026-11-29T15:40:00+01:00".into(),
        last_log: Some(log),
        rank: Some(0),
        sha256: "2cf24dba".into(),
    };
    let summary = TasksSummary {
        revision: 3,
        unavailable: None,
        counts: TaskCounts {
            todo: 1,
            in_progress: 2,
            in_review: 3,
            blocked: 4,
            done: 5,
            invalid: 6,
            incomplete: 7,
            archived: 8,
        },
        entries: vec![entry],
        files: vec![FileProblem {
            name: "TASK-000002.md".into(),
            status: FileStatus::Invalid,
            problems: vec![problem.clone()],
            detail: Some("x".into()),
        }],
        backlog_problems: vec![problem],
    };
    (detail, summary)
}

/// As the keys of an object: `Record<Union, true>` then fails for a value either side lacks.
fn every<T: serde::Serialize>(values: impl IntoIterator<Item = T>) -> serde_json::Value {
    let name = |v| {
        serde_json::to_value(v)
            .unwrap()
            .as_str()
            .unwrap()
            .to_owned()
    };
    values.into_iter().map(|v| (name(v), true)).collect()
}

fn by_kind<T: serde::Serialize>(values: impl IntoIterator<Item = T>) -> serde_json::Value {
    let values = values.into_iter().map(|v| serde_json::to_value(v).unwrap());
    values
        .map(|v| (v["kind"].as_str().unwrap().to_owned(), v))
        .collect()
}

/// `satisfies` alone lets an optional key go missing: `Full` wants every one of them, but those in `Unset`.
const HEADER: &str = r#"// Generated by src-tauri/tests/app/ipc_contract.rs: do not edit.
import type * as T from "./types";

type Full<V, Unset extends string = never> = V extends readonly unknown[]
  ? { [K in keyof V]: Full<V[K], Unset> }
  : V extends object
    ? { [K in keyof V as K extends Unset ? never : K]-?: Full<V[K], Unset> } & {
        [K in keyof V as K extends Unset ? K : never]?: Full<V[K], Unset>;
      }
    : V;
type ByKind<V extends { kind: string }> = { [K in V["kind"]]: Extract<V, { kind: K }> };
"#;

/// A key is the sample's name and its TypeScript type, then the optional keys it does not have.
fn sample() -> serde_json::Value {
    let state = ProjectState {
        layout: Layout {
            zoomed_terminal: Some(TerminalRole::Personal),
            ..Layout::default()
        },
        explorer: ExplorerState {
            expanded: vec!["src".into()],
            aiws_expanded: vec!["worklog".into()],
        },
        documents: DocumentsState {
            tabs: vec![DocumentTab {
                path: "README.md".into(),
                mode: "preview".into(),
                scroll_top: 12.0,
                preview: true,
                tree: Some(serde_json::json!({ "all": false, "flip": ["a.b"], "top": 3 })),
                view: Some("settings".into()),
                root: Some("aiWorkspace".into()),
            }],
            active: Some(0),
        },
        terminals: TerminalsState {
            claude: TerminalState {
                cwd: Some(".".into()),
            },
            personal: TerminalState {
                cwd: Some("/tmp".into()),
            },
        },
        quick_open: QuickOpenState {
            recents: vec!["src/main.rs".into()],
        },
        workspace: kodare_lib::project::state::WorkspacePanelState {
            tab: "workspace".into(),
            collapsed: vec!["git".into()],
        },
        settings_view: kodare_lib::project::state::SettingsViewState {
            advanced: vec!["global".into()],
        },
        view: Some(serde_json::json!({
            "kept": { "focus": "claude" },
            "tabs": { "README.md": { "wrap": true } },
            "window": { "tabs": [{ "path": "a.rs", "mode": "edit" }], "active": 0 }
        })),
    };
    let open_result = OpenResult {
        id: "session-1".into(),
        root: "/home/u/proj".into(),
        name: "proj".into(),
        project_id: uuid::Uuid::nil(),
        persistent: true,
        already_open: false,
        state,
        notices: vec!["notice".into()],
    };
    let app_state = AppStateLoaded {
        state: AppState {
            projects: vec!["/home/u/proj".into()],
            active: Some(0),
            window: WindowState {
                width: 1280.0,
                height: 800.0,
                maximized: false,
                fullscreen: false,
                x: Some(0),
                y: Some(0),
                monitor: Some("DP-1".into()),
            },
            recent: vec!["/home/u/proj".into()],
            inbox: kodare_lib::app_state::WindowPlace {
                x: Some(1920),
                y: Some(40),
                monitor: Some("DP-1".into()),
                open: true,
                ..Default::default()
            },
            tasks_window: kodare_lib::app_state::WindowPlace {
                x: Some(0),
                y: Some(0),
                monitor: Some("DP-2".into()),
                open: true,
                ..Default::default()
            },
            documents_window: kodare_lib::app_state::WindowPlace {
                x: Some(10),
                y: Some(20),
                monitor: Some("DP-3".into()),
                open: true,
                always_on_top: true,
                ..Default::default()
            },
            ..AppState::default()
        },
        notices: vec!["notice".into()],
        homes: vec!["/home/u".into()],
    };
    let mut global = GlobalSettings::default();
    global.jira.url = Some("https://example.atlassian.net".into());
    global.jira.email = Some("u@example.com".into());
    global.workspace.widgets[2].visible = false;
    global.appearance.theme = settings::ThemePreference::Light;
    global
        .keyboard
        .shortcuts
        .insert("toggleExplorer".into(), "Alt+E".into());
    let settings = SettingsLoaded {
        settings: settings::merge(
            global,
            Some(ProjectSettings {
                ai_workspace: ProjectAiWorkspace {
                    directory: Some("ai".into()),
                },
                explorer: settings::ExplorerSettings {
                    exclude: vec!["target".into()],
                },
                ..ProjectSettings::default()
            }),
        ),
        notices: vec!["notice".into()],
        global_version: Some("ab12".into()),
        project_version: Some("cd34".into()),
        shared: Some(settings::SharedConfig {
            exclude: vec!["dist".into()],
            max_agents: Some(settings::MaxAgents::AtMost(3)),
            keep_going_after_minutes: Some(settings::PauseAfter::Minutes(5)),
            on_close: Some(settings::OnClose::Keep),
            agent: Some(kodare_lib::agent::AgentId::Codex),
            tasks: kodare_core::tasks::rules::OwnTaskRules {
                in_progress_per_agent: Some(2),
                in_review_by: Some(kodare_core::tasks::rules::Who::User),
                reorder_by: None,
                unusable: false,
            },
            gitignore: kodare_lib::project::gitignore::GitignoreStatus::Offer {
                current: Some("*\n".into()),
                proposed: "*\n!config.json\n".into(),
            },
            layout: Some(kodare_lib::project::layout::ShareStatus {
                items: vec![kodare_lib::project::layout::ShareItem {
                    name: "decisions".into(),
                    folder: true,
                    shared: true,
                }],
                current: Some("*\n".into()),
                problem: None,
            }),
        }),
    };
    let (decision_detail, decisions_summary) = decision_samples();
    let (task_detail, tasks_summary) = task_samples();
    let parts = [
        serde_json::json!({
            r#"decisionDetail: T.DecisionDetail,
        "task_id" | "alternatives" | "text" | "comment" | "language" | "placeholder" | "replaces_sha256""#: decision_detail,
            "decisionsSummary: T.DecisionsSummary": decisions_summary,
            "taskDetail: T.TaskDetail": task_detail,
            "tasksSummary: T.TasksSummary": tasks_summary,
            r#"gitOperations: Record<NonNullable<T.RepoStatus["operation"]>, true>"#: every(all_of!(
                kodare_lib::git::Operation: Merge, Rebase, Am, CherryPick, Revert, Bisect
            )),
            "prCheckStates: Record<T.PrCheckState, true>": every(all_of!(
                kodare_lib::github::CheckState: Passed, Failed, Running, Skipped, Unknown
            )),
            "taskStatuses: Record<T.TaskStatus, true>": every(all_of!(
                kodare_core::tasks::model::Status: Todo, InProgress, InReview, Blocked, Done
            )),
            "taskAssignees: Record<T.TaskAssignee, true>": every(all_of!(kodare_core::tasks::model::Assignee: Claude, User, None)),
            r#"taskFileStatuses: Record<T.TaskFileProblem["status"], true>"#: every(all_of!(kodare_core::tasks::board::FileStatus:
                Invalid, Incomplete, Unreadable
            )),
            "openResult: T.OpenResult": open_result,
            "appStateLoaded: T.AppStateLoaded": app_state,
            // Sent by the frontend; serialized here so both sides agree on its shape.
            "appSession: T.AppSession": AppSession {
                projects: vec!["/home/u/proj".into()],
                active: Some(0),
                recent: vec!["/home/u/proj".into()],
            },
            r#"settingsLoaded: T.SettingsLoaded, "main" | "agents""#: settings,
            "usageRow: T.UsageRow": rows_with_runs()[1].clone(),
            "backupInfo: T.BackupInfo": kodare_lib::fs::backup::BackupInfo {
                name: "00000001764158700000000000.bak".into(),
                time_ms: 1_764_158_700_000,
                size: 12,
            },
            "copied: T.Copied": kodare_lib::fs::ops::Copied {
                path: "docs/pkg".into(),
                left_out: vec!["pkg/link".into()],
            },
            "draft: T.Draft": kodare_lib::drafts::Draft {
                key: "file:project:src/a.md".into(),
                kind: kodare_lib::drafts::DraftKind::File,
                path: Some("src/a.md".into()),
                root: Some(kodare_lib::fs::guard::RootKind::Project),
                title: "a.md".into(),
                text: "hello".into(),
                baseline: Some(ExpectedBaseline {
                    mtime_ns: "1700000000000000000".into(),
                    size: 5,
                    sha256: "2cf24dba".into(),
                }),
                saved_ms: 1_764_158_700_000,
            },
            r#"draftKinds: Record<T.Draft["kind"], true>"#: every(all_of!(kodare_lib::drafts::DraftKind:
                File, Untitled, Form
            )),
            "runStatus: T.RunStatus": kodare_lib::crash::RunStatus {
                previous: Some(kodare_lib::crash::PreviousRun {
                    end: kodare_lib::crash::PreviousEnd::SessionEnd,
                    started_ms: 1_764_158_700_000,
                    version: "26.4.1".into(),
                    lost_unsaved: 2,
                }),
                page_end: Some(kodare_lib::crash::PageEnd {
                    reason: "crashed".into(),
                }),
            },
            r#"previousEnds: Record<T.PreviousRun["end"], true>"#: every(all_of!(kodare_lib::crash::PreviousEnd:
                Unclean, SessionEnd
            )),
            "worklogInfo: T.WorklogInfo": kodare_lib::worklog::WorklogInfo {
                root: kodare_lib::fs::guard::RootKind::AiWorkspace,
                dir: "worklog".into(),
                created: vec!["worklog/README.md".into()],
                prompt_dir: Some("/home/u/ai/proj/worklog".into()),
            },
            "blockPlan: T.BlockPlan": kodare_lib::managed::block::BlockPlan {
                state: kodare_lib::managed::block::BlockState::UpdateAvailable { installed: 1 },
                next: Some("<!-- KODARE:BEGIN kodare-md v=2 sha256=… -->\n…".into()),
            },
            "blockStates: ByKind<T.BlockState>": by_kind(all_of!(kodare_lib::managed::block::BlockState:
                NotInstalled,
                UpToDate,
                UpdateAvailable { installed: 1 },
                UserModified { installed: 1 },
                Newer { installed: 3 },
                Malformed { reason: "line 2: …".into() },
                Duplicate,
            )),
            "aiwsStatus: T.AiwsStatus": kodare_lib::aiws::AiwsStatus {
                configured: "../ai/proj".into(),
                source: kodare_lib::aiws::resolve::ValueSource::Project,
                path: "/home/u/ai/proj".into(),
                wire_path: Some("ai".into()),
                home_path: Some("~/ai/proj".into()),
                inside_root: false,
                state: kodare_lib::aiws::resolve::State::NotWritable,
                caution: Some("it is a hidden folder in your home folder".into()),
                owner: Some(Owner::Other {
                    project_id: uuid::Uuid::nil(),
                    project_root: "/home/u/other".into(),
                    name: "other".into(),
                }),
                previous: Some(kodare_lib::aiws::location::Previous {
                    path: "/home/u/proj/workspace".into(),
                    state: kodare_lib::aiws::resolve::State::Ok,
                    entries: Some(3),
                }),
                held_by: Some(kodare_lib::aiws::lock::HeldBy {
                    project_root: Some("/home/u/other".into()),
                    name: Some("other".into()),
                    pid: Some(4242),
                    this_project: false,
                }),
                abs: PathBuf::from("/home/u/ai/proj"),
                canonical: PathBuf::from("/home/u/ai/proj"),
            },
            "aiwsStates: Record<T.AiwsState, true>": every(all_of!(kodare_lib::aiws::resolve::State:
                Ok, Missing, NotADirectory, Inaccessible, NotWritable, Unconfirmed, Refused
            )),
            "aiwsSources: Record<T.AiwsSource, true>": every(all_of!(kodare_lib::aiws::resolve::ValueSource:
                Project, Builtin
            )),
            "aiwsOwners: ByKind<T.AiwsOwner>": by_kind(all_of!(Owner:
                Unowned,
                Own,
                Moved { previous_root: "/home/u/old/proj".into() },
                Other {
                    project_id: uuid::Uuid::nil(),
                    project_root: "/home/u/other".into(),
                    name: "other".into(),
                },
                Unreadable { reason: "/home/u/ai/proj/.kodare/owner.json is not valid JSON".into() },
            )),
            "aiwsInitReport: T.AiwsInitReport": kodare_lib::aiws::init::InitReport {
                root: kodare_lib::fs::guard::RootKind::Project,
                created_dirs: vec!["workspace/project".into()],
                created_files: vec!["workspace/README.md".into()],
                existing: vec!["workspace/worklog/worklog.md".into()],
                user_files: vec![kodare_lib::aiws::init::UserFile {
                    path: "workspace/quality".into(),
                    reason: kodare_lib::aiws::init::Kept::Differs,
                }],
                newer_available: vec![kodare_lib::aiws::init::NewerAvailable {
                    path: "workspace/worklog/README.md".into(),
                    on_disk: 1,
                    bundled: 2,
                }],
            },
            "aiwsInitKept: Record<T.AiwsInitKept, true>": every(all_of!(kodare_lib::aiws::init::Kept:
                Differs, Link, NotAFile, NotAFolder, Unreadable
            )),
        }),
        serde_json::json!({
            "rootKinds: Record<T.RootKind, true>": every(all_of!(kodare_lib::fs::guard::RootKind:
                Project, AiWorkspace
            )),
            "watchBatch: T.WatchBatch": kodare_lib::files::watch::WatchBatch {
                projects: vec![kodare_lib::files::watch::ProjectChanges {
                    id: "session-1".into(),
                    root: kodare_lib::fs::guard::RootKind::AiWorkspace,
                    paths: vec!["notes/a.md".into()],
                }],
                global_settings: false,
                rescan: false,
            },
            "error: { kind: T.AppErrorKind; message: string }": AppError::NotFound("/x".into()),
            "errorKinds: Record<T.AppErrorKind, true>": every(kodare_lib::error::KINDS),
            "sessionStatus: T.SessionStatus": kodare_lib::pty::commands::SessionStatus {
                session_id: "s1".into(),
                foreground: kodare_lib::pty::manager::Foreground::Claude,
                cwd: Some("src".into()),
                dir: Some("/home/u/proj/src".into()),
                claude: Some(kodare_lib::pty::hooks::ClaudeStatus {
                    state: kodare_lib::claude_hooks::ClaudeState::Busy,
                    event: Some("PreToolUse".into()),
                    detail: None,
                    session_id: Some("sid".into()),
                    background_tasks: Some(3),
                    scheduled: false,
                    prompts: 4,
                    at: Some(1_795_740_000_000),
                    usage: Some(kodare_lib::statusline::UsageSnapshot {
                        captured_at: 1_795_740_000_000,
                        session_id: Some("sid".into()),
                        five_hour: None,
                        seven_day: None,
                        model: Some("Opus".into()),
                        effort: Some("high".into()),
                        context_used: Some(12.5),
                    }),
                    unhooked: false,
                    started_at: Some(1_795_739_990_000),
                    interrupted: Some(kodare_lib::pty::interrupted::Interrupted { working: true }),
                }),
                typed: Some(kodare_lib::pty::claude_input::state::Typed {
                    unsent: true,
                    answered: true,
                    last_input: Some(1_795_740_000_000),
                }),
            },
            "agents: readonly T.AgentInfo[]": kodare_lib::agent::AgentInfo::all(),
            "spawnResult: T.SpawnResult": SpawnResult {
                session_id: "s-1".into(),
                agent: kodare_lib::agent::AgentId::Claude,
                cwd: "src".into(),
                notice: Some("notice".into()),
                resume_withheld: Some("Kodare: read ../workspace/worklog/README.md".into()),
                interrupted: Some(kodare_lib::pty::interrupted::Interrupted { working: true }),
                outdated: Some(kodare_lib::agent::Outdated {
                    version: "2.1.300".into(),
                    needed: "2.1.335".into(),
                }),
                resumed: true,
            },
            "dirListing: T.DirListing": DirListing {
                entries: vec![DirEntry {
                    name: "src".into(),
                    path: "src".into(),
                    kind: EntryKind::Dir,
                    symlink: false,
                    outside_root: false,
                    broken: false,
                }],
                limited: false,
            },
            r#"fileText: T.FileContent, "decision" | "readOnly" | "encoding" | "truncated""#: FileContent::Text {
                text: "hello".into(),
                editable: true,
                baseline: baseline(5),
                decision: None,
                read_only: false,
                encoding: None,
                truncated: None,
            },
            "fileTextFull: T.FileContent": FileContent::Text {
                text: "café".into(),
                editable: false,
                baseline: baseline(4),
                decision: Some("DEC-000001".into()),
                read_only: true,
                encoding: Some(Encoding::Windows1252),
                truncated: Some(60 * 1024 * 1024),
            },
            "fileEncodings: Record<T.TextEncoding, true>": every(all_of!(Encoding:
                Utf16Le, Utf16Be, Utf8Invalid, Windows1252
            )),
            "fileImage: T.FileContent": FileContent::Image { mime: "image/png".into(), size: 1 },
            "editorConfig: T.EditorConfig": EditorConfig {
                indent_style: Some(IndentStyle::Space),
                indent_size: Some(2),
                tab_width: Some(4),
                end_of_line: Some(EndOfLine::Lf),
                insert_final_newline: Some(true),
                trim_trailing_whitespace: Some(true),
                charset: Some("utf-8".into()),
                files: vec![".editorconfig".into()],
                problems: vec!["x".into()],
            },
            r#"editorConfigValues: Record<NonNullable<T.EditorConfig["indentStyle"]>, true>"#: every(all_of!(IndentStyle:
                Tab, Space
            )),
            r#"editorConfigEndOfLine: Record<NonNullable<T.EditorConfig["endOfLine"]>, true>"#: every(all_of!(EndOfLine:
                Lf, Crlf, Cr
            )),
            // Sent by the frontend with `fs_write_file`.
            "expectedBaseline: T.Baseline": ExpectedBaseline {
                mtime_ns: "1700000000000000000".into(),
                size: 5,
                sha256: "2cf24dba".into(),
            },
            "writeSaved: T.WriteOutcome": WriteOutcome::Saved {
                baseline: baseline(5),
            },
            "writeConflict: T.WriteOutcome": WriteOutcome::Conflict { current: None },
            "fileList: T.FileList": FileList {
                files: vec!["src/main.rs".into()],
                limited: false,
            },
            "pictures: T.PictureList": PictureList {
                pictures: vec![Picture {
                    path: ".kodare/pictures/login page.png".into(),
                    size: 48_211,
                    saved_at: 1_700_000_000_000,
                    kept: true,
                    review: Some(kodare_lib::pictures::Reviewed {
                        verdict: kodare_lib::pictures::Verdict::Rejected,
                        comment: "the button is cut off".into(),
                        version: 3,
                    }),
                }],
                reviewed: 3,
                more: 2,
                problem: Some("cannot be read".into()),
            },
            "searchHits: T.SearchMessage": SearchMessage::Hits(vec![Hit {
                path: "src/main.rs".into(),
                line: 3,
                column: [4, 8],
                snippet: "let todo = 1;".into(),
                highlights: vec![[4, 8]],
                cut_start: false,
                cut_end: false,
            }]),
            "searchDone: T.SearchMessage": SearchMessage::Done {
                limited: false,
                too_large: 0,
                too_slow: false,
                cancelled: false,
            },
            "dropEnter: T.DropMessage": DropMessage::Enter {
                position: Point { x: 1.0, y: 2.0 },
            },
            "dropDrop: T.DropMessage": DropMessage::Drop {
                token: "t".into(),
                names: vec!["a.txt".into()],
                position: Point { x: 1.0, y: 2.0 },
            },
            "dropProgress: T.DropMessage": DropMessage::Progress {
                token: "t".into(),
                copied: 1,
                total: 2,
            },
            "importResult: T.ImportResult": ImportResult {
                copied: vec!["docs/a.txt".into()],
                failed: vec!["b.txt: already exists".into()],
                left_out: vec!["folder/link".into()],
            },
            "gitStatus: T.GitStatus": kodare_lib::git::GitStatus::Repository(Box::new(kodare_lib::git::RepoStatus {
                branch: Some("main".into()),
                head: Some("abc1234".into()),
                upstream: Some("origin/main".into()),
                ahead: Some(1),
                behind: Some(0),
                staged: 1,
                unstaged: 0,
                untracked: 0,
                conflicted: 0,
                paths: vec![kodare_lib::git::ChangedPath {
                    display: "src/a.rs".into(),
                    path: Some("src/a.rs".into()),
                    state: "staged",
                    code: "M.".into(),
                    from: Some("src/old.rs".into()),
                    git: String::new(),
                }],
                more: 0,
                last_commit: Some(commit("abc1234", "Fix", 1_764_158_700)),
                operation: Some(kodare_lib::git::Operation::CherryPick),
                unpushed: vec![commit("abc1234", "Fix", 1_764_158_700)],
                stashes: vec![commit("def5678", "WIP on main: abc1234 Fix", 1_764_158_800)],
                more_stashes: true,
                slow: true,
                untracked_skipped: true,
                fetched_at: Some(1_764_158_900),
            })),
            "gitChanges: T.GitChanges": kodare_lib::git::GitChanges::Changes {
                files: vec![kodare_lib::git::ChangedFile {
                    change: kodare_lib::git::ChangedPath {
                        display: "src/a.rs".into(),
                        path: Some("src/a.rs".into()),
                        state: "staged",
                        code: "M.".into(),
                        from: None,
                        git: String::new(),
                    },
                    stamp: "1 2".into(),
                }],
                more: 0,
                untracked_skipped: false,
                slow: false,
            },
            "usageControl: T.UsageControlView": usage_control_sample(),
            "keepGoing: T.KeepGoing[]": keep_going_sample(),
        }),
        serde_json::json!({
            "lineKinds: T.LineKind[]": [
                Kind::Tell { idle_only: true },
                Kind::Resume,
                Kind::Command {
                    idle_only: true,
                    patient: false,
                },
                Kind::Prompt,
            ],
            "given: T.Given": kodare_lib::pty::claude_input::typing::Given {
                why: Some("Claude Code is busy".into()),
                text_typed: true,
                may_be_told: true,
            },
            "computer: T.ComputerView": kodare_lib::computer::ComputerView {
                level: kodare_core::computer::Level::Short,
                resource: kodare_core::computer::Resource::Memory,
                total: 8,
                available: 1,
                kodare: kodare_lib::computer::Use {
                    memory: 2,
                    cpu: None,
                },
                terminals: vec![kodare_lib::computer::TerminalUse {
                    project: "p".into(),
                    role: TerminalRole::Claude,
                    used: kodare_lib::computer::Use {
                        memory: 3,
                        cpu: Some(1.5),
                    },
                    agents: 2,
                    held: Some(kodare_lib::computer::HeldBack::Session),
                }],
                holds: true,
            },
            "saveEvents: T.SaveEvent[]": [
                SaveEvent::Asked { ids: vec!["p1".into()] },
                SaveEvent::Saved { id: "p1".into() },
            ],
            "saveOutcomes: T.SaveOutcome[]": save_outcomes_sample(),
            "followersEvents: T.FollowersEvent[]": [
                FollowersEvent::Shown {
                    id: "session-1".into(),
                    shown: Box::default(),
                },
                FollowersEvent::Shown {
                    id: "session-1".into(),
                    shown: Box::new(Shown {
                        usage: Some(usage_control_sample()),
                        goes_on: true,
                        stop: Some(4),
                        keep_going: keep_going_sample().pop(),
                        untold: vec![kodare_lib::untold::Untold::new("DEC-000012", 2), kodare_lib::untold::Untold {
                            moved: Some(kodare_lib::untold::Moved {
                                from: kodare_core::tasks::model::Status::Todo,
                                to: kodare_core::tasks::model::Status::InProgress,
                            }),
                            ..kodare_lib::untold::Untold::new("TASK-000001", 1)
                        }],
                        told: vec![kodare_lib::untold::Untold::new("DEC-000011", 1)],
                        pausing: true,
                        saved: Some(5),
                    }),
                },
                FollowersEvent::Say {
                    text: "p1: no task left".into(),
                    stays: true,
                },
            ],
            "usageSnapshot: T.UsageSnapshot": kodare_lib::statusline::UsageSnapshot {
                captured_at: 1,
                session_id: Some("s".into()),
                five_hour: Some(kodare_lib::statusline::UsageWindow {
                    used_percentage: Some(1.5),
                    resets_at: Some(2.0),
                }),
                seven_day: None,
                model: Some("Opus".into()),
                effort: None,
                context_used: Some(12.0),
            },
            "limitResets: T.LimitResets": kodare_lib::usage_resets::LimitResets {
                resets: vec![kodare_lib::usage_resets::LimitReset {
                    left: 1,
                    until_ms: Some(2),
                    five_hour: true,
                    seven_day: true,
                }],
            },
            "newsView: T.NewsView": kodare_lib::news::NewsView {
                items: vec![kodare_lib::news::NewsItem {
                    url: "https://claude.com/resources/articles/a".into(),
                    title: "t".into(),
                    date_ms: Some(1),
                    unread: true,
                }],
                failed: Some(kodare_lib::news::NewsFailure {
                    reason: "No connection".into(),
                    read_ms: Some(1),
                }),
            },
            "renderedPrompt: T.RenderedPrompt": kodare_lib::managed::init_prompt::RenderedPrompt {
                path: ".kodare/prompts/workspace-init.md".into(),
                version: 3,
                unknown: vec!["mine".into()],
            },
            "statuslineStatus: T.StatuslineStatus": kodare_lib::statusline_install::InstallStatus {
                path: "/home/u/.claude/settings.json".into(),
                note: Some("n".into()),
                backup_dir: Some("/home/u/.config/kodare/backups/claude-settings".into()),
                installed: true,
                other_path: false,
                restores: Some("{}".into()),
                record_missing: false,
                current: Some("{}".into()),
                proposed: "{}".into(),
                version: Some("v".into()),
                problem: Some("x".into()),
            },
            "commitDetail: T.CommitDetail": kodare_lib::git::CommitDetail::Commit(Box::new(kodare_lib::git::CommitInfo {
                hash: "abc1234abc1234abc1234abc1234abc1234abc12".into(),
                message: "s\n\nbody".into(),
                author: "A".into(),
                email: "a@example.com".into(),
                time: 1,
                committer: Some("C <c@example.com>".into()),
                commit_time: 2,
                parents: vec!["def5678def5678def5678def5678def5678def56".into()],
                files: vec![kodare_lib::git::CommitFile {
                    code: "R".into(),
                    display: "b.txt".into(),
                    path: Some("b.txt".into()),
                    from: Some("a.txt".into()),
                    repo_path: "b.txt".into(),
                    repo_from: Some("a.txt".into()),
                }],
                more: false,
                github: Some("o/n".into()),
            })),
            "commitDiff: T.CommitDiff": kodare_lib::git::CommitDiff::Diff {
                text: "@@ -1 +1 @@\n-a\n+b\n".into(),
                truncated: false,
            },
            "jiraIssues: T.JiraSearch": kodare_lib::jira::JiraAnswer::Answer(kodare_lib::jira::SearchResult::Issues {
                issues: vec![kodare_lib::jira::Issue {
                    key: "ABC-1".into(),
                    summary: "s".into(),
                    status: "In Progress".into(),
                    category: "indeterminate".into(),
                    issue_type: "Bug".into(),
                    priority: "High".into(),
                    updated: "t".into(),
                    url: "https://acme.atlassian.net/browse/ABC-1".into(),
                }],
                truncated: false,
            }),
            "jiraErrors: ByKind<T.JiraError>": by_kind(all_of!(kodare_lib::jira::JiraError:
                Unauthorized,
                Forbidden,
                Offline { reason: "r".into() },
                RateLimited { seconds: 30 },
                Server { status: 503 },
                Rejected { status: 400, message: "m".into() },
                Invalid { message: "m".into() },
                BadAnswer,
                TooLarge { limit_mib: 4 },
            )),
            "jiraFailed: T.JiraSearch": kodare_lib::jira::JiraAnswer::<kodare_lib::jira::SearchResult>::Failed {
                error: kodare_lib::jira::JiraError::Rejected {
                    status: 400,
                    message: "m".into(),
                },
                message: "m".into(),
            },
            "jiraIssue: T.JiraIssueResult": kodare_lib::jira::IssueResult::Issue {
                issue: Box::new(kodare_lib::jira::IssueDetail {
                    key: "ABC-7".into(),
                    summary: "s".into(),
                    status: "To Do".into(),
                    category: "new".into(),
                    description: "d".into(),
                    url: "https://acme.atlassian.net/browse/ABC-7".into(),
                    issue_type: "Bug".into(),
                    priority: "High".into(),
                    assignee: "a".into(),
                    reporter: "r".into(),
                    labels: vec!["l".into()],
                    parent: Some(jira_ref()),
                    subtasks: vec![jira_ref()],
                    links: vec![kodare_lib::jira::IssueLink {
                        relation: "blocks".into(),
                        issue: jira_ref(),
                    }],
                    attachments: vec![kodare_lib::jira::Attachment {
                        name: "n".into(),
                        size: 1,
                        url: "u".into(),
                    }],
                    due: "2026-12-24".into(),
                    created: "t".into(),
                    updated: "t".into(),
                    comments: vec![jira_comment()],
                    more_comments: false,
                    comments_total: 1,
                    comments_failed: Some("m".into()),
                }),
            },
            "jiraComments: T.JiraCommentsResult": kodare_lib::jira::CommentsResult::Comments {
                page: kodare_lib::jira::CommentsPage {
                    comments: vec![jira_comment()],
                    total: 1,
                    more: false,
                },
            },
            "gitBlame: T.FileBlame": kodare_lib::git::FileBlame::Blame {
                commits: vec![kodare_lib::git::BlameCommit {
                    hash: "abcdef12".into(),
                    author: "a".into(),
                    time: 1,
                    summary: "s".into(),
                    uncommitted: false,
                }],
                lines: vec![0],
            },
            "gitWorktrees: T.WorktreeList": kodare_lib::worktrees::WorktreeList::Worktrees {
                worktrees: vec![kodare_lib::worktrees::Worktree {
                    path: "/r".into(),
                    branch: Some("main".into()),
                    head: Some("abc".into()),
                    detached: false,
                    bare: false,
                    main: true,
                    locked: Some(String::new()),
                    prunable: None,
                    current: true,
                    inside: Some(String::new()),
                    browsable: true,
                }],
                limited: false,
            },
            "githubInbox: T.GithubInbox": kodare_lib::github::GithubInbox::Items {
                repos: vec!["o/r".into()],
                review_requests: vec![pr_item()],
                total_review_requests: 120,
                mentions: vec![kodare_lib::github::PrItem {
                    pull_request: false,
                    url: "https://github.com/o/r/issues/8".into(),
                    number: 8,
                    ..pr_item()
                }],
                total_mentions: 1,
                mine: vec![pr_item()],
                total_mine: 1,
                notifications: vec![kodare_lib::github::Notification {
                    thread_id: Some("123".into()),
                    repo: "o/r".into(),
                    title: "t".into(),
                    subject_type: "PullRequest".into(),
                    reason: "mention".into(),
                    updated_at: "t".into(),
                    pr_number: Some(7),
                    url: Some("https://github.com/o/r/pull/7".into()),
                }],
                more_notifications: true,
                refused_repos: vec![kodare_lib::github::RefusedRepo {
                    repo: "o/gone".into(),
                    reason: Some("m".into()),
                }],
            },
            "githubPr: T.PullRequestResult": kodare_lib::github::PullRequestResult::PullRequest(Box::new(
                kodare_lib::github::PullRequest {
                    repo: "o/r".into(),
                    number: 7,
                    title: "t".into(),
                    body: "b".into(),
                    url: Some("https://github.com/o/r/pull/7".into()),
                    state: "OPEN".into(),
                    draft: false,
                    author: "a".into(),
                    head_ref: "h".into(),
                    base_ref: "main".into(),
                    clone_url: "https://github.com/o/r.git".into(),
                    ssh_url: "git@github.com:o/r.git".into(),
                    in_project: true,
                    reviews: vec![kodare_lib::github::Review {
                        author: "a".into(),
                        state: "APPROVED".into(),
                        body: "b".into(),
                        submitted_at: "t".into(),
                        url: Some("https://github.com/o/r/pull/7".into()),
                    }],
                    comments: vec![gh_comment()],
                    threads: vec![kodare_lib::github::Thread {
                        id: "PRRT_1".into(),
                        resolved: false,
                        outdated: false,
                        path: "a.rs".into(),
                        line: Some(1),
                        diff_hunk: "@@".into(),
                        comments: vec![gh_comment()],
                        total_comments: 1,
                    }],
                    total_reviews: 1,
                    total_comments: 1,
                    total_threads: 1,
                    id: "PR_1".into(),
                    review_decision: Some("APPROVED".into()),
                    mergeable: "MERGEABLE".into(),
                    checks: Some(kodare_lib::github::Checks {
                        checks: vec![kodare_lib::github::Check {
                            name: "build".into(),
                            state: kodare_lib::github::CheckState::Failed,
                            outcome: "FAILURE".into(),
                            url: Some("https://github.com/o/r/actions/runs/1".into()),
                        }],
                        total: 1,
                    }),
                    commits: vec![kodare_lib::github::PrCommit {
                        oid: "a".repeat(40),
                        headline: "h".into(),
                        author: "a".into(),
                    }],
                    total_commits: 1,
                    files: vec![kodare_lib::github::PrFile {
                        path: "a.rs".into(),
                        previous_path: Some("b.rs".into()),
                        status: "renamed".into(),
                        additions: 1,
                        deletions: 1,
                        patch: Some("@@".into()),
                        patch_cut: false,
                    }],
                    total_files: 1,
                    additions: 1,
                    deletions: 1,
                    files_error: Some("m".into()),
                },
            )),
            "githubWriteUnknown: T.GithubWrite": kodare_lib::github::WriteResult::Unknown {
                message: "m".into(),
            },
            "jiraCommentUnknown: T.JiraCommentResult": kodare_lib::jira::CommentResult::Unknown {
                message: "m".into(),
            },
            "jiraTransitions: T.JiraTransitions": kodare_lib::jira::TransitionsResult::Transitions {
                transitions: vec![kodare_lib::jira::Transition {
                    id: "21".into(),
                    name: "Start".into(),
                    to: "In Progress".into(),
                    required_fields: vec!["Resolution".into()],
                }],
            },
            // A status change whose answer did not come back, read again.
            "jiraTransitionNotMoved: T.JiraTransitions": kodare_lib::jira::TransitionsResult::NotMoved {
                message: "m".into(),
                status: "In Progress".into(),
            },
            "tokenUnconfirmed: T.TokenStatus": kodare_lib::secrets::TokenStatus::Unconfirmed {
                host: "h.example".into(),
            },
            "jiraNotConfigured: T.JiraTest": kodare_lib::jira::JiraAnswer::<kodare_lib::jira::TestResult>::NotConfigured {
                missing: vec!["the API token".into()],
                refused: vec![kodare_lib::jira_site::RefusedSetting {
                    key: "jira.url".into(),
                    reason: "x".into(),
                }],
            },
            "projectTrust: T.ProjectTrust": kodare_lib::project_trust::ProjectTrust {
                trusted: true,
                root: "/home/u/proj".into(),
                held: false,
                notices: vec!["x".into()],
            },
            "terminalServiceViews: T.TerminalServiceView[]": service_views(),
        }),
        serde_json::json!({
            "gateStatus: T.GateStatus": kodare_lib::terminal_gate::GateStatus {
                allowed: true,
                trusted: false,
            },
            r#"aiToolStates: Record<T.AiToolStatus["state"], true>"#: every(all_of!(kodare_lib::agent_cli::AiToolState:
                Ready, Missing, Off
            )),
            "aiToolStatus: T.AiToolStatus": kodare_lib::agent_cli::AiToolStatus {
                state: kodare_lib::agent_cli::AiToolState::Missing,
                tools: vec![kodare_lib::agent_cli::AiTool {
                    id: kodare_lib::agent::AgentId::Claude,
                    name: "Claude Code".into(),
                    installed: false,
                    can_install: true,
                    install_command: "curl -fsSL https://claude.ai/install.sh | bash".into(),
                }],
            },
            "decisionOutcomes: ByKind<T.DecisionAnswerOutcome>": by_kind(decision_outcomes()),
            "appearanceThemes: Record<T.Theme, true>": every(all_of!(kodare_lib::appearance::Theme: Dark, Light)),
            "themePreferences: Record<T.ThemePreference, true>": every(all_of!(settings::ThemePreference:
                Dark, Light, System
            )),
            "palettes: Record<T.Palette, true>": every(all_of!(kodare_lib::appearance::Palette: Dark, Soft, Black, Light, Warm)),
            "darkPalettes: Record<T.DarkPalette, true>": every(settings::DarkPalette::ALL.iter().copied()),
            "lightPalettes: Record<T.LightPalette, true>": every(settings::LightPalette::ALL.iter().copied()),
            "accents: Record<T.Accent, true>": every(settings::Accent::ALL.iter().copied()),
            "appearanceLook: T.Look": kodare_lib::appearance::Look {
                theme: kodare_lib::appearance::Theme::Dark,
                palette: kodare_lib::appearance::Palette::Soft,
                accent: settings::Accent::Green,
                zoom: 125,
            },
            "inboxSnapshot: T.InboxSnapshot": kodare_lib::inbox::InboxSnapshot {
                projects: vec![side_project()],
                active: Some("session-1".into()),
                request: Some(kodare_lib::inbox::InboxRequest {
                    seq: 1,
                    project_id: Some("session-1".into()),
                    root: Some("/home/u/proj".into()),
                    decision_id: Some("DEC-000013".into()),
                }),
                always_on_top: false,
                close_asked: 2,
                keep_drafts: true,
                keep_asked: Some(keep_ask()),
            },
            "mainWindowDrafts: T.MainWindowEvent": kodare_lib::main_window::MainWindowEvent::Drafts {
                drafts: vec![kodare_lib::inbox::InboxDraft {
                    project_id: "session-1".into(),
                    decision_id: "DEC-000013".into(),
                    title: "Pick a colour".into(),
                }],
            },
            "mainWindowOpenDecision: T.MainWindowEvent": kodare_lib::main_window::MainWindowEvent::OpenDecision {
                project_id: "session-1".into(),
                decision_id: "DEC-000013".into(),
            },
            "mainWindowShowProject: T.MainWindowEvent": kodare_lib::main_window::MainWindowEvent::ShowProject {
                project_id: "session-1".into(),
            },
            "mainWindowOpenTask: T.MainWindowEvent": kodare_lib::main_window::MainWindowEvent::OpenTask {
                project_id: "session-1".into(),
                task_id: "TASK-000001".into(),
            },
            "mainWindowTaskEdits: T.MainWindowEvent": kodare_lib::main_window::MainWindowEvent::TaskEdits {
                edits: vec![kodare_lib::tasks_window::TaskEditRef {
                    project_id: "session-1".into(),
                    task_id: "TASK-000001".into(),
                }],
            },
            "mainWindowFormsLeft: T.MainWindowEvent": kodare_lib::main_window::MainWindowEvent::FormsLeft {
                window: "tasks".into(),
                drafts: vec![kodare_lib::window_forms::FormDraft {
                    project_id: "session-1".into(),
                    key: "window-1-forms".into(),
                    settled: true,
                }],
            },
            "tasksWindowSnapshot: T.TasksWindowSnapshot": kodare_lib::tasks_window::TasksWindowSnapshot {
                projects: vec![side_project()],
                active: Some("session-1".into()),
                request: Some(kodare_lib::tasks_window::TasksWindowRequest {
                    seq: 1,
                    project_id: Some("session-1".into()),
                    root: Some("/home/u/proj".into()),
                }),
                always_on_top: true,
                close_asked: 1,
                keep_drafts: true,
                keep_asked: Some(keep_ask()),
            },
            "documentsWindowState: T.DocumentsWindowEvent": kodare_lib::documents_window::DocumentsWindowEvent::State {
                projects: vec![side_project()],
                active: Some("session-1".into()),
                panel_tabs: [("session-1".to_owned(), vec!["src/main.rs".to_owned()])]
                    .into_iter()
                    .collect(),
                always_on_top: false,
                close_asked: 1,
            },
            "documentsWindowMessage: T.DocumentsWindowEvent": kodare_lib::documents_window::DocumentsWindowEvent::Message {
                project_id: "session-1".into(),
                body: serde_json::json!({ "kind": "show", "id": "src/main.rs" }),
            },
            "documentsWindowReturn: T.DocumentsWindowEvent": kodare_lib::documents_window::DocumentsWindowEvent::Return {
                seq: 1,
                project_ids: vec!["session-1".into()],
            },
            "documentsWindowTrust: T.DocumentsWindowEvent": kodare_lib::documents_window::DocumentsWindowEvent::Trust {
                project_id: "session-1".into(),
                trusted: false,
            },
            "documentsWindowSessionEnd: T.DocumentsWindowEvent": kodare_lib::documents_window::DocumentsWindowEvent::SessionEnd,
            "documentsMainTabs: T.DocumentsMainEvent": kodare_lib::documents_window::DocumentsMainEvent::Tabs {
                project_id: "session-1".into(),
                tabs: vec![kodare_lib::documents_window::WindowTab {
                    id: "src/main.rs".into(),
                    path: Some("src/main.rs".into()),
                    root: kodare_lib::fs::guard::RootKind::AiWorkspace,
                    unsaved: true,
                    mode: "edit".into(),
                    active: true,
                    draft: Some("window-1-file:project:src/main.rs".into()),
                }],
            },
            "documentsMainOpen: T.DocumentsMainEvent": kodare_lib::documents_window::DocumentsMainEvent::Open { open: true },
            "mainWindowOpenFile: T.MainWindowEvent": kodare_lib::main_window::MainWindowEvent::OpenFile {
                project_id: "session-1".into(),
                path: "src/main.rs".into(),
                line: Some(12),
            },
            "memoryKill: T.MemoryKill": kodare_lib::pty::manager::MemoryKill {
                session_id: "terminal-1".into(),
                project: "session-1".into(),
                role: TerminalRole::Claude,
                programs: vec!["mongod".into()],
            },
            // The last message on a terminal's output channel; output itself is raw bytes.
            "screenMessage: T.ScreenMessage": ScreenMessage {
                screen: ScreenSize { cols: 120, rows: 40 },
            },
            "exitMessage: T.ExitMessage": ExitMessage {
                exit: ExitInfo {
                    code: Some(0),
                    signal: Some("Hangup".into()),
                },
            },
        }),
    ];
    let parts = parts
        .into_iter()
        .filter_map(|part| part.as_object().cloned());
    parts.flatten().collect()
}

#[test]
fn ipc_payloads_match_the_committed_contract_sample() {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../src/ipc/contract.sample.ts");
    let mut actual = HEADER.to_owned();
    for (key, value) in sample().as_object().unwrap() {
        let (name, ty) = key.split_once(": ").unwrap();
        let value = serde_json::to_string_pretty(value).unwrap();
        actual += &format!("\nexport const {name} = {value} satisfies Full<{ty}>;\n");
    }
    if std::env::var_os("KODARE_UPDATE_CONTRACT").is_some() {
        std::fs::write(&path, &actual).unwrap();
    }
    let committed = std::fs::read_to_string(&path).unwrap_or_default();
    assert_eq!(
        committed, actual,
        "IPC payloads changed; regenerate the sample (KODARE_UPDATE_CONTRACT=1 cargo test --workspace --test app ipc_contract::) \
         and update src/ipc/types/ until npm run typecheck passes"
    );
}

fn decision_outcomes() -> Vec<kodare_lib::decisions::answer::AnswerOutcome> {
    use kodare_core::decisions::status::Status;
    use kodare_core::records::check::{Code, Problem};
    use kodare_lib::decisions::answer::AnswerOutcome as O;
    let m = || "m".to_owned();
    all_of!(O:
        Answered {
            decision_id: "DEC-000012".into(),
            answer_file: "DEC-000012.answer.2.yaml".into(),
            answer_version: 2,
        },
        Gate { message: m() },
        Changed { message: m() },
        AnsweredMeanwhile {
            message: m(),
            active_version: Some(1),
        },
        CorrectedMeanwhile {
            message: m(),
            active_version: Some(2),
        },
        NotAnswerable {
            message: m(),
            status: Some(Status::Superseded),
        },
        Invalid {
            problems: vec![Problem {
                code: Code::UnknownOption,
                path: "answers[0].option_ids[0]".into(),
                message: m(),
                line: Some(7),
                column: Some(19),
            }],
        },
        Io { message: m() },
    )
    .into()
}

fn pr_item() -> kodare_lib::github::PrItem {
    kodare_lib::github::PrItem {
        repo: "o/r".into(),
        number: 7,
        title: "t".into(),
        url: "https://github.com/o/r/pull/7".into(),
        author: "a".into(),
        draft: false,
        updated_at: "t".into(),
        pull_request: true,
        unread: true,
        unread_threads: vec![kodare_lib::github::UnreadThread {
            thread_id: "124".into(),
            updated_at: "t".into(),
        }],
    }
}

fn gh_comment() -> kodare_lib::github::Comment {
    kodare_lib::github::Comment {
        author: "a".into(),
        body: "b".into(),
        created_at: "t".into(),
        url: Some("https://github.com/o/r/pull/7".into()),
    }
}

fn jira_ref() -> kodare_lib::jira::IssueRef {
    kodare_lib::jira::IssueRef {
        key: "ABC-1".into(),
        summary: "s".into(),
        status: "To Do".into(),
        category: "new".into(),
    }
}

fn jira_comment() -> kodare_lib::jira::IssueComment {
    kodare_lib::jira::IssueComment {
        id: "10001".into(),
        author: "a".into(),
        created: "t".into(),
        body: "b".into(),
    }
}

fn service_views() -> Vec<kodare_lib::pty::service::ServiceView> {
    use kodare_lib::terminals::Place;
    let service = Place::Service {
        build: "26.4.1".into(),
        pid: 7,
        apart: true,
    };
    let failed = Place::Failed { why: "x".into() };
    [Place::Here, Place::Later, service, failed]
        .map(|place| kodare_lib::pty::service::ServiceView {
            offered: true,
            place,
            unseen: vec![kodare_lib::terminals::Unseen {
                folder: "/w/a".into(),
                sessions: vec!["s".into()],
                doing: "Claude Code works".into(),
            }],
        })
        .into()
}

fn side_project() -> kodare_lib::side_page::SideProject {
    kodare_lib::side_page::SideProject {
        id: "session-1".into(),
        name: "proj".into(),
        root: "/home/u/proj".into(),
        agent: kodare_lib::agent::AgentId::Claude,
        deaf: true,
    }
}

fn keep_ask() -> kodare_lib::window_forms::KeepAsk {
    kodare_lib::window_forms::KeepAsk {
        seq: 3,
        project_id: "session-1".into(),
        discard: false,
    }
}

fn commit(hash: &str, subject: &str, time: i64) -> kodare_lib::git::Commit {
    kodare_lib::git::Commit {
        hash: hash.into(),
        subject: subject.into(),
        author: "A".into(),
        time,
    }
}

fn baseline(size: u64) -> Baseline {
    Baseline {
        mtime_ns: "1700000000000000000".into(),
        size,
        sha256: "2cf24dba".into(),
    }
}

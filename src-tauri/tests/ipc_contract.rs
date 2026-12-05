//! IPC contract fixture (review F-T-M1-05-05): serializes one sample of every IPC payload and compares it with
//! `src/ipc/contract.sample.json`, which `src/ipc/contract.test.ts` checks against the TypeScript types. A change
//! on either side that is not mirrored on the other fails one of the two tests.
//!
//! Regenerate after an intended change: `KODARE_UPDATE_CONTRACT=1 cargo test --test ipc_contract`.

#![recursion_limit = "512"]

use std::path::PathBuf;
use std::time::{Duration, UNIX_EPOCH};

use kodare_core::decisions::auto::IneligibleReason as R;
use kodare_core::decisions::model::{AnsweredBy, Category, FileLink, Priority};
use kodare_core::decisions::status::{
    derive_entries, FileBytes, ProposalStatus, RawEntry, ReasonCode, Status, Was,
};
use kodare_core::decisions::validate::{Code, Problem};
use kodare_lib::activity::Provenance;
use kodare_lib::decisions::{
    AnswerProvenance, DecisionCounts, DecisionDetail, DecisionEntry, DecisionsSummary,
    DecisionsUpdate, RecordedAnswer, Unavailable, UnavailableReason,
};

use kodare_lib::aiws::marker::Owner;
use kodare_lib::app_state::{AppSession, AppState, AppStateLoaded, WindowState};
use kodare_lib::error::AppError;
use kodare_lib::fs::drop::{DropMessage, ImportResult, Point};
use kodare_lib::fs::editorconfig::{EditorConfig, EndOfLine, IndentStyle};
use kodare_lib::fs::list::{DirEntry, DirListing, EntryKind};
use kodare_lib::fs::read::{Baseline, Encoding, FileContent, FileStat};
use kodare_lib::fs::walk::FileList;
use kodare_lib::fs::write::{ExpectedBaseline, WriteOutcome};
use kodare_lib::project::registry::OpenResult;
use kodare_lib::project::state::{
    DocumentTab, DocumentsState, ExplorerState, Layout, ProjectState, QuickOpenState, TerminalRole,
    TerminalState, TerminalsState,
};
use kodare_lib::pty::commands::{ExitMessage, SpawnResult};
use kodare_lib::pty::session::ExitInfo;
use kodare_lib::search::{Hit, SearchMessage};
use kodare_lib::settings::{
    self, GlobalSettings, ProjectAiWorkspace, ProjectSettings, SettingsLoaded,
};
use kodare_lib::tasks::{TaskCounts, TaskDetail, TaskEntry, TasksSummary, TasksUpdate};

/// T-M6-06: the decisions payloads — a decision in full derived from the `valid/` fixture folder (a superseded
/// decision with answer, proposal and closure; deterministic: fixed time and file times, no cache), plus one problem so
/// the problem shape is covered; a summary entry with every field set; the unavailable state; an update.
fn decision_samples() -> (
    DecisionDetail,
    DecisionsSummary,
    DecisionsSummary,
    DecisionsUpdate,
) {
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
    // T-INV-50: a used mark (DEC-000012's, current) and the archived flag.
    state.used = inbox.decision("DEC-000012").unwrap().used.clone();
    state.archived = true;
    if let Some(d) = state.decision.as_mut() {
        d.context.files.push(FileLink {
            path: "docs/reports.md".into(),
            line: Some(3),
            note: Some("x".into()),
        });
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
            requires_human: true,
            blocked_tasks: vec!["T-42".into()],
            unanswered_required: Some(0),
            active_version: Some(2),
            versions: 2,
            answered_by: Some(AnsweredBy::ClaudeAuto),
            provenance: Some(Provenance::External),
            proposal: Some(ProposalStatus::NotUsed),
            edited_after_seen: false,
            first_seen: Some("2026-11-28T14:06:00Z".into()),
            last_event_at: Some("2026-11-28T15:00:00Z".into()),
            reasons: vec![ReasonCode::DecisionEdited],
            warnings: 1,
            recorded_answers_lost: 1,
            used: true,
            archived: true,
        }],
    };
    let unavailable = DecisionsSummary {
        revision: 1,
        unavailable: Some(Unavailable {
            reason: UnavailableReason::NoFolder,
            detail: Some("x".into()),
        }),
        counts: DecisionCounts::default(),
        entries: Vec::new(),
    };
    let update = DecisionsUpdate {
        id: "session-1".into(),
        summary: summary.clone(),
    };
    (detail, summary, unavailable, update)
}

/// T-TASK-c: the tasks payloads — a task in full with every optional field set (blocked, a section of its own, a
/// log line), a summary with one entry of each shape, a file problem and a backlog problem; the unavailable state; an
/// update.
fn task_samples() -> (TaskDetail, TasksSummary, TasksSummary, TasksUpdate) {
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
        refs: vec!["BUG-04".into()],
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
        state: TaskState {
            file: "TASK-000001.md".into(),
            sha256: "2cf24dba".into(),
            task,
        },
    };
    let entry = TaskEntry {
        id: "TASK-000001".into(),
        title: "Terminals keep the user's PATH order".into(),
        status: Status::Blocked,
        assignee: Assignee::Claude,
        labels: vec!["bug".into()],
        blocked_reason: Some("waits".into()),
        refs: vec!["BUG-04".into()],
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
    let unavailable = TasksSummary {
        revision: 1,
        unavailable: Some(Unavailable {
            reason: UnavailableReason::NoFolder,
            detail: None,
        }),
        counts: TaskCounts::default(),
        entries: vec![],
        files: vec![],
        backlog_problems: vec![],
    };
    let update = TasksUpdate {
        id: "p1".into(),
        summary: summary.clone(),
    };
    (detail, summary, unavailable, update)
}

fn sample() -> serde_json::Value {
    let state = ProjectState {
        layout: Layout {
            zoomed_terminal: Some(TerminalRole::Personal),
            ..Layout::default()
        },
        explorer: ExplorerState {
            expanded: vec!["src".into()],
            show_excluded: true,
            // T-M5-07: the AI workspace node's expanded folders.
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
                // T-M5-02: the root a file tab's path is relative to (absent = the project).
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
            activity_shown: Some("kodare".into()),
        },
        // TASK-000112: the Settings view's open Advanced groups.
        settings_view: kodare_lib::project::state::SettingsViewState {
            advanced: vec!["global".into()],
        },
    };
    let open_result = OpenResult {
        id: "session-1".into(),
        root: "/home/u/proj".into(),
        name: "proj".into(),
        project_id: uuid::Uuid::nil(),
        persistent: true,
        already_open: false,
        state: Some(state),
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
            },
            recent: vec!["/home/u/proj".into()],
            inbox: kodare_lib::app_state::InboxWindowState {
                x: Some(1920),
                y: Some(40),
                monitor: Some("DP-1".into()),
                open: true,
                ..Default::default()
            },
            // The Tasks window (T-TASK-e): the same kind of state.
            tasks_window: kodare_lib::app_state::InboxWindowState {
                x: Some(0),
                y: Some(0),
                monitor: Some("DP-2".into()),
                reopen: true,
                ..Default::default()
            },
            // The Documents window (TASK-000090): the same kind of state.
            documents_window: kodare_lib::app_state::InboxWindowState {
                x: Some(10),
                y: Some(20),
                monitor: Some("DP-3".into()),
                open: true,
                always_on_top: true,
                ..Default::default()
            },
            // Its terminal pane (TASK-000100).
            documents_terminal: kodare_lib::app_state::DocumentsTerminal {
                visible: true,
                split: 0.3,
            },
            ..AppState::default()
        },
        notices: vec!["notice".into()],
        // T-INV-57 (UX-07): the terminal header's `~`.
        homes: vec!["/home/u".into()],
    };
    let mut global = GlobalSettings::default();
    global.terminal.shell = Some("/bin/bash".into());
    global.explorer.exclude = vec!["target".into()];
    global.claude.path = Some("/home/u/.local/bin/claude".into());
    global.claude.args = vec!["--model".into(), "opus".into()];
    global.jira.url = Some("https://example.atlassian.net".into());
    global.jira.email = Some("u@example.com".into());
    global.jira.projects = vec!["ABC".into()];
    global.workspace.widgets[2].visible = false;
    global.appearance.theme = settings::ThemePreference::Light;
    global
        .keyboard
        .shortcuts
        .insert("toggleExplorer".into(), "Ctrl+Alt+E".into());
    let settings = SettingsLoaded {
        settings: settings::merge(
            global,
            Some(ProjectSettings {
                ai_workspace: ProjectAiWorkspace {
                    directory: Some("ai".into()),
                },
                ..ProjectSettings::default()
            }),
        ),
        notices: vec!["notice".into()],
        global_version: Some("ab12".into()),
        project_version: Some("cd34".into()),
        // T-P10-06 (Q2, D-147): where the shareable keys come from, what can move, the `.gitignore` offer.
        shared: Some(settings::SharedConfig {
            sources: [
                (
                    "aiWorkspace.directory".to_owned(),
                    settings::ProjectSource::Local,
                ),
                ("jira.url".to_owned(), settings::ProjectSource::Shared),
            ]
            .into_iter()
            .collect(),
            movable: vec!["aiWorkspace.directory".into()],
            // T-INV-76 (SET-07): the project's own exclude patterns.
            exclude: vec!["dist".into()],
            // TASK-000103: the project's own indentation (here tabs, the global width).
            documents: settings::ProjectDocuments {
                indent_with: Some(settings::IndentWith::Tabs),
                tab_width: None,
            },
            gitignore: kodare_lib::project::gitignore::GitignoreStatus::Offer {
                current: Some("*\n".into()),
                proposed: "*\n!config.json\n".into(),
            },
            // TASK-000078: the Kodare layout's sharing per folder.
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
    let (decision_detail, decisions_summary, decisions_unavailable, decisions_update) =
        decision_samples();
    let (task_detail, tasks_summary, tasks_unavailable, tasks_update) = task_samples();
    serde_json::json!({
        // T-M6-06: `decision_show`, `decisions_list` and `decisions_listen`'s channel.
        "decisionDetail": decision_detail,
        "decisionsSummary": decisions_summary,
        "decisionsUnavailable": decisions_unavailable,
        "decisionsUpdate": decisions_update,
        // T-TASK-c: `task_show` (and every change's answer), `tasks_list` and `tasks_listen`'s channel; the status,
        // assignee and file-status values.
        "taskDetail": task_detail,
        "tasksSummary": tasks_summary,
        "tasksUnavailable": tasks_unavailable,
        "tasksUpdate": tasks_update,
        "taskStatuses": kodare_core::tasks::model::Status::ALL.map(|(_, s)| s),
        "taskAssignees": kodare_core::tasks::model::Assignee::ALL.map(|(_, a)| a),
        "taskFileStatuses": [
            kodare_core::tasks::board::FileStatus::Invalid,
            kodare_core::tasks::board::FileStatus::Incomplete,
            kodare_core::tasks::board::FileStatus::Unreadable,
        ],
        "openResult": open_result,
        "appStateLoaded": app_state,
        // T-INV-57 (UX-03): `recent_projects`.
        "recentProjects": [kodare_lib::app_state::RecentProject {
            root: "/home/u/old".into(),
            exists: false,
        }],
        // Sent by the frontend (`app_state_save`); serialized here so both sides agree on its shape.
        "appSession": AppSession {
            projects: vec!["/home/u/proj".into()],
            active: Some(0),
            recent: vec!["/home/u/proj".into()],
        },
        "settingsLoaded": settings,
        // T-INV-55 (SET-05): `settings_files`, and the files `settings_reveal` takes.
        "settingsFiles": settings::SettingsFiles {
            global: Some(settings::SettingsFile {
                path: "/home/u/.config/kodare/settings.json".into(),
                exists: true,
            }),
            project: Some(settings::SettingsFile {
                path: "/home/u/proj/.kodare/settings.json".into(),
                exists: false,
            }),
            shared: None,
        },
        "settingsFileKinds": [
            settings::SettingsFileKind::Global,
            settings::SettingsFileKind::Project,
            settings::SettingsFileKind::Shared,
        ],
        "gitignoreShared": kodare_lib::project::gitignore::GitignoreStatus::Shared,
        "gitignoreUnavailable": kodare_lib::project::gitignore::GitignoreStatus::Unavailable {
            reason: "x".into(),
        },
        "backupInfo": kodare_lib::fs::backup::BackupInfo {
            name: "00000001764158700000000000.bak".into(),
            time_ms: 1_764_158_700_000,
            size: 12,
        },
        // T-P10-03 (J12): a draft of an unsaved document (`drafts_write` sends one, `drafts_list` returns them).
        "draft": kodare_lib::drafts::Draft {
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
        "draftKinds": [
            kodare_lib::drafts::DraftKind::File,
            kodare_lib::drafts::DraftKind::Untitled,
        ],
        // T-INV-16: how the previous run or the page ended, told once (`run_status`).
        "runStatus": kodare_lib::crash::RunStatus {
            previous: Some(kodare_lib::crash::PreviousRun {
                end: kodare_lib::crash::PreviousEnd::SessionEnd,
                started_ms: 1_764_158_700_000,
                version: "26.4.1".into(),
                lost_unsaved: 2,
            }),
            page_end: Some(kodare_lib::crash::PageEnd {
                reason: "crashed".into(),
                at_ms: 1_764_158_700_000,
            }),
            drafts_offered: true,
        },
        "previousEnds": [
            kodare_lib::crash::PreviousEnd::Unclean,
            kodare_lib::crash::PreviousEnd::SessionEnd,
        ],
        // T-M5-06: the worklog folder with its root, and how a line for Claude Code names it.
        "worklogInfo": kodare_lib::worklog::WorklogInfo {
            root: kodare_lib::fs::guard::RootKind::AiWorkspace,
            dir: "worklog".into(),
            created: vec!["worklog/README.md".into()],
            prompt_dir: Some("/home/u/ai/proj/worklog".into()),
        },
        // `managed_block_plan` (TASK-000069): a plan with its new text, a refused one, and every state.
        "blockPlan": kodare_lib::managed::block::BlockPlan {
            state: kodare_lib::managed::block::BlockState::UpdateAvailable { installed: 1 },
            next: Some("<!-- KODARE:BEGIN kodare-md v=2 sha256=… -->\n…".into()),
            refused: None,
        },
        "blockPlanRefused": kodare_lib::managed::block::BlockPlan {
            state: kodare_lib::managed::block::BlockState::UserModified { installed: 1 },
            next: None,
            refused: Some("look at the change and confirm it first".into()),
        },
        "blockStates": [
            kodare_lib::managed::block::BlockState::NotInstalled,
            kodare_lib::managed::block::BlockState::UpToDate,
            kodare_lib::managed::block::BlockState::Newer { installed: 3 },
            kodare_lib::managed::block::BlockState::Malformed { reason: "line 2: …".into() },
            kodare_lib::managed::block::BlockState::Duplicate,
        ],
        // `aiws_status` and `aiws_confirm` (T-M5-01).
        "aiwsStatus": kodare_lib::aiws::AiwsStatus {
            configured: "../ai/proj".into(),
            source: kodare_lib::aiws::resolve::ValueSource::Project,
            path: "/home/u/ai/proj".into(),
            wire_path: Some("ai".into()),
            home_path: Some("~/ai/proj".into()),
            inside_root: false,
            state: kodare_lib::aiws::resolve::State::NotWritable,
            needs_confirmation: true,
            // T-M5-10 (D-143): a refusal's reason or a warning about a sensitive folder.
            caution: Some("it is a hidden folder in your home folder".into()),
            owner: Some(Owner::Other {
                project_id: uuid::Uuid::nil(),
                project_root: "/home/u/other".into(),
                name: "other".into(),
            }),
            // T-M5-04 (D-119): the location used before the setting changed.
            previous: Some(kodare_lib::aiws::location::Previous {
                path: "/home/u/proj/workspace".into(),
                state: kodare_lib::aiws::resolve::State::Ok,
                entries: Some(3),
            }),
            // T-M5-08: another open project holds the folder's write lock.
            held_by: Some(kodare_lib::aiws::lock::HeldBy {
                project_root: Some("/home/u/other".into()),
                name: Some("other".into()),
                pid: Some(4242),
                this_project: false,
            }),
            abs: PathBuf::from("/home/u/ai/proj"),
            canonical: PathBuf::from("/home/u/ai/proj"),
        },
        // T-M5-09 (M5 review): every state and source value, and a holder whose record could not be read.
        "aiwsStates": [
            kodare_lib::aiws::resolve::State::Ok,
            kodare_lib::aiws::resolve::State::Missing,
            kodare_lib::aiws::resolve::State::NotADirectory,
            kodare_lib::aiws::resolve::State::Inaccessible,
            kodare_lib::aiws::resolve::State::NotWritable,
            kodare_lib::aiws::resolve::State::Unconfirmed,
            kodare_lib::aiws::resolve::State::Refused,
        ],
        "aiwsSources": [
            kodare_lib::aiws::resolve::ValueSource::Project,
            kodare_lib::aiws::resolve::ValueSource::Global,
            kodare_lib::aiws::resolve::ValueSource::Builtin,
        ],
        "aiwsHeldByUnknown": kodare_lib::aiws::lock::HeldBy {
            project_root: None,
            name: None,
            pid: None,
            this_project: true,
        },
        // T-M5-03: every owner outcome.
        "aiwsOwners": [
            Owner::Unowned,
            Owner::Own,
            Owner::Moved { previous_root: "/home/u/old/proj".into() },
            Owner::Other {
                project_id: uuid::Uuid::nil(),
                project_root: "/home/u/other".into(),
                name: "other".into(),
            },
            Owner::Unreadable { reason: "/home/u/ai/proj/.kodare/owner.json is not valid JSON".into() },
        ],
        // T-M5-05: what "Initialize structure" did, with every reason a path was left alone.
        "aiwsInitReport": kodare_lib::aiws::init::InitReport {
            root: kodare_lib::fs::guard::RootKind::Project,
            created_dirs: vec!["workspace/project".into()],
            created_files: vec!["workspace/README.md".into()],
            existing: vec!["workspace/worklog/worklog.md".into()],
            user_files: [
                kodare_lib::aiws::init::Kept::Differs,
                kodare_lib::aiws::init::Kept::Link,
                kodare_lib::aiws::init::Kept::NotAFile,
                kodare_lib::aiws::init::Kept::NotAFolder,
                kodare_lib::aiws::init::Kept::Unreadable,
            ]
            .into_iter()
            .map(|reason| kodare_lib::aiws::init::UserFile {
                path: "workspace/quality".into(),
                reason,
            })
            .collect(),
            newer_available: vec![kodare_lib::aiws::init::NewerAvailable {
                path: "workspace/worklog/README.md".into(),
                on_disk: 1,
                bundled: 2,
            }],
        },
        // T-M5-02 (D-114): the `root` argument of the fs commands and `watch_set`, and a change batch under the AI
        // workspace.
        "rootKinds": [
            kodare_lib::fs::guard::RootKind::Project,
            kodare_lib::fs::guard::RootKind::AiWorkspace,
        ],
        "watchBatch": kodare_lib::fs::watch::WatchBatch {
            projects: vec![kodare_lib::fs::watch::ProjectChanges {
                id: "session-1".into(),
                root: kodare_lib::fs::guard::RootKind::AiWorkspace,
                paths: vec!["notes/a.md".into()],
            }],
            global_settings: false,
            rescan: false,
        },
        "error": AppError::NotFound("/x".into()),
        "errorKinds": kodare_lib::error::KINDS,
        "sessionStatus": kodare_lib::pty::commands::SessionStatus {
            session_id: "s1".into(),
            foreground: kodare_lib::pty::manager::Foreground::Claude,
            cwd: Some("src".into()),
            dir: Some("/home/u/proj/src".into()),
            // T-HOOK-02: Claude Code's hook state and this terminal's own usage snapshot.
            claude: Some(kodare_lib::pty::hooks::ClaudeStatus {
                state: kodare_lib::claude_hooks::ClaudeState::Busy,
                event: Some("PreToolUse".into()),
                detail: None,
                session_id: Some("sid".into()),
                background_tasks: Some(3),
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
            }),
        },
        "spawnResult": SpawnResult {
            session_id: "s-1".into(),
            cwd: "src".into(),
            notice: Some("notice".into()),
            resume_withheld: Some("Kodare: read ../workspace/worklog/README.md".into()),
        },
        "dirListing": DirListing {
            entries: vec![DirEntry {
                name: "src".into(),
                path: "src".into(),
                kind: EntryKind::Dir,
                symlink: false,
                outside_root: false,
                broken: false,
                excluded: false,
            }],
            limited: false,
        },
        "fileText": FileContent::Text {
            text: "hello".into(),
            editable: true,
            baseline: Baseline {
                mtime_ns: "1700000000000000000".into(),
                size: 5,
                sha256: "2cf24dba".into(),
            },
            decision: None,
            read_only: false,
            encoding: None,
            truncated: None,
        },
        "fileTextReadOnly": FileContent::Text {
            text: "hello".into(),
            editable: true,
            baseline: Baseline {
                mtime_ns: "1700000000000000000".into(),
                size: 5,
                sha256: "2cf24dba".into(),
            },
            decision: None,
            read_only: true,
            encoding: None,
            truncated: None,
        },
        "fileTextDecision": FileContent::Text {
            text: "id: DEC-000001".into(),
            editable: false,
            baseline: Baseline {
                mtime_ns: "1700000000000000000".into(),
                size: 14,
                sha256: "2cf24dba".into(),
            },
            decision: Some("DEC-000001".into()),
            read_only: false,
            encoding: None,
            truncated: None,
        },
        // T-INV-63: text decoded from another encoding, read-only with its name.
        "fileTextEncoded": FileContent::Text {
            text: "café".into(),
            editable: false,
            baseline: Baseline {
                mtime_ns: "1700000000000000000".into(),
                size: 4,
                sha256: "2cf24dba".into(),
            },
            decision: None,
            read_only: false,
            encoding: Some(Encoding::Windows1252),
            truncated: None,
        },
        // T-INV-71: the head of a file over 50 MiB, read-only, with the file's size.
        "fileTextTruncated": FileContent::Text {
            text: "first lines".into(),
            editable: false,
            baseline: Baseline {
                mtime_ns: "1700000000000000000".into(),
                size: 11,
                sha256: "2cf24dba".into(),
            },
            decision: None,
            read_only: false,
            encoding: None,
            truncated: Some(60 * 1024 * 1024),
        },
        "fileEncodings": [
            Encoding::Utf16Le,
            Encoding::Utf16Be,
            Encoding::Utf8Invalid,
            Encoding::Windows1252,
        ],
        "fileImage":FileContent::Image { mime: "image/png".into(), size: 1 },
        "fileTooLarge": FileContent::TooLarge { size: 1 },
        "fileBinary": FileContent::Binary { size: 1 },
        "fileStat": FileStat {
            kind: EntryKind::File,
            size: 5,
            mtime_ns: "1700000000000000000".into(),
        },
        // T-INV-77: `fs_editorconfig`, every field set.
        "editorConfig": EditorConfig {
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
        "editorConfigValues": [
            IndentStyle::Tab,
            IndentStyle::Space,
        ],
        "editorConfigEndOfLine": [
            EndOfLine::Lf,
            EndOfLine::Crlf,
            EndOfLine::Cr,
        ],
        // Sent by the frontend with `fs_write_file`.
        "expectedBaseline": ExpectedBaseline {
            mtime_ns: "1700000000000000000".into(),
            size: 5,
            sha256: "2cf24dba".into(),
        },
        "writeSaved": WriteOutcome::Saved {
            baseline: Baseline {
                mtime_ns: "1700000000000000000".into(),
                size: 5,
                sha256: "2cf24dba".into(),
            },
        },
        "writeConflict": WriteOutcome::Conflict { current: None },
        "fileList": FileList {
            files: vec!["src/main.rs".into()],
            limited: false,
        },
        // Messages on a search's channel: batches of hits, then `done` once.
        "searchHits": SearchMessage::Hits(vec![Hit {
            path: "src/main.rs".into(),
            line: 3,
            column: [4, 8],
            snippet: "let todo = 1;".into(),
            highlights: vec![[4, 8]],
            cut_start: false,
            cut_end: false,
        }]),
        "searchDone": SearchMessage::Done {
            limited: false,
            cancelled: false,
            files_searched: 1,
        },
        // Messages on the drop channel.
        "dropEnter": DropMessage::Enter {
            position: Point { x: 1.0, y: 2.0 },
        },
        "dropOver": DropMessage::Over {
            position: Point { x: 1.0, y: 2.0 },
        },
        "dropLeave": DropMessage::Leave,
        "dropDrop": DropMessage::Drop {
            token: "t".into(),
            names: vec!["a.txt".into()],
            position: Point { x: 1.0, y: 2.0 },
        },
        "dropProgress": DropMessage::Progress {
            token: "t".into(),
            copied: 1,
            total: 2,
        },
        "importResult": ImportResult {
            copied: vec!["docs/a.txt".into()],
            failed: vec!["b.txt: already exists".into()],
        },
        "gitStatus": kodare_lib::git::GitStatus::Repository(Box::new(kodare_lib::git::RepoStatus {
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
            }],
            more: 0,
            last_commit: Some(kodare_lib::git::Commit {
                hash: "abc1234".into(),
                subject: "Fix".into(),
                author: "A".into(),
                time: 1_764_158_700,
            }),
            operation: Some(kodare_lib::git::Operation::CherryPick),
            unpushed: vec![kodare_lib::git::Commit {
                hash: "abc1234".into(),
                subject: "Fix".into(),
                author: "A".into(),
                time: 1_764_158_700,
            }],
            stashes: vec![kodare_lib::git::Commit {
                hash: "def5678".into(),
                subject: "WIP on main: abc1234 Fix".into(),
                author: "A".into(),
                time: 1_764_158_800,
            }],
            more_stashes: true,
            slow: true,
            untracked_skipped: true,
        })),
        "gitNotRepository": kodare_lib::git::GitStatus::NotRepository,
        "claudeInfo": kodare_lib::claude_cli::ClaudeInfo {
            discovery: kodare_lib::claude_cli::Discovery::Found {
                path: "/home/u/.local/bin/claude".into(),
                source: kodare_lib::claude_cli::Source::Installer,
            },
            version: Some("2.1.332".into()),
            problem: Some("x".into()),
        },
        "claudeNotFound": kodare_lib::claude_cli::Discovery::NotFound {
            configured: Some("/x/claude".into()),
        },
        "agentsList": kodare_lib::agents::AgentsList::Sessions {
            sessions: vec![kodare_lib::agents::Session {
                id: Some("d8da2696".into()),
                session_id: Some("d8da2696-db00".into()),
                pid: Some(1),
                cwd: Some("/home/u/proj".into()),
                kind: Some("background".into()),
                started_at: Some(1_795_693_998_907),
                name: Some("job".into()),
                state: Some("done".into()),
                status: Some("idle".into()),
                waiting_for: Some("permission".into()),
                projects: vec!["session-1".into()],
                canonical_cwd: Some("/home/u/proj".into()),
            }],
        },
        "agentsCliMissing": kodare_lib::agents::AgentsList::CliMissing,
        "activityView": kodare_lib::activity::ActivityView {
            events: vec![kodare_lib::activity::Event {
                version: 1,
                ts: 1,
                source: kodare_lib::activity::EventSource::Session,
                kind: "session.changed".into(),
                data: serde_json::json!({ "observed": true }),
            }],
            skipped: 1,
            other_version: 1,
            git: Some(kodare_lib::git::GitLog::Commits {
                commits: vec![kodare_lib::git::Commit {
                    hash: "abc1234".into(),
                    subject: "s".into(),
                    author: "a".into(),
                    time: 1,
                }],
                more: true,
                tag: Some("v1".into()),
            }),
            git_error: Some("x".into()),
            worklog: Some(kodare_lib::fs::guard::FileRef {
                root: kodare_lib::fs::guard::RootKind::Project,
                path: "workspace/worklog/worklog.md".into(),
            }),
        },
        "gitLogNotRepository": kodare_lib::git::GitLog::NotRepository,
        "usageSnapshot": kodare_lib::statusline::UsageSnapshot {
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
        // TASK-000072: the initialization prompt's source and a rendered prompt.
        "initPromptStatus": kodare_lib::managed::init_prompt::InitPromptStatus {
            bundled_version: 2,
            copy_path: Some("/home/u/.config/kodare/prompts/workspace-init.md".into()),
            customized: true,
            copy_version: Some(1),
            newer_bundled: true,
            problem: Some("x".into()),
        },
        "renderedPrompt": kodare_lib::managed::init_prompt::RenderedPrompt {
            path: ".kodare/prompts/workspace-init.md".into(),
            source: kodare_lib::managed::init_prompt::PromptSource::Copy,
            version: Some(1),
            unknown: vec!["mine".into()],
        },
        "statuslineStatus": kodare_lib::statusline_install::InstallStatus {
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
        "changelogView": kodare_lib::changelog::ChangelogView {
            git: kodare_lib::git::GitLog::Commits {
                commits: vec![kodare_lib::git::Commit {
                    hash: "abc1234".into(),
                    subject: "s".into(),
                    author: "a".into(),
                    time: 1,
                }],
                more: false,
                tag: Some("v1".into()),
            },
            release: Some("v2".into()),
            tags: vec![kodare_lib::git::Tag {
                name: "v2".into(),
                time: 1,
            }],
            github: Some("o/n".into()),
        },
        "commitDetail": kodare_lib::git::CommitDetail::Commit(Box::new(kodare_lib::git::CommitInfo {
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
        "commitNotFound": kodare_lib::git::CommitDetail::NotFound,
        "commitDiff": kodare_lib::git::CommitDiff::Diff {
            text: "@@ -1 +1 @@\n-a\n+b\n".into(),
            truncated: false,
        },
        "commitDiffNotFound": kodare_lib::git::CommitDiff::NotFound,
        "jiraIssues": kodare_lib::jira::SearchResult::Issues {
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
        },
        "jiraFailed": kodare_lib::jira::SearchResult::Failed {
            error: kodare_lib::jira::JiraError::Rejected {
                status: 400,
                message: "m".into(),
            },
            message: "m".into(),
        },
        "jiraIssue": kodare_lib::jira::IssueResult::Issue {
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
        "jiraComments": kodare_lib::jira::CommentsResult::Comments {
            page: kodare_lib::jira::CommentsPage {
                comments: vec![jira_comment()],
                total: 1,
                more: false,
            },
        },
        "gitBlame": kodare_lib::git::FileBlame::Blame {
            commits: vec![kodare_lib::git::BlameCommit {
                hash: "abcdef12".into(),
                author: "a".into(),
                time: 1,
                summary: "s".into(),
                uncommitted: false,
            }],
            lines: vec![0],
        },
        "gitWorktrees": kodare_lib::worktrees::WorktreeList::Worktrees {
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
        "githubInbox": kodare_lib::github::GithubInbox::Items {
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
        },
        "githubNoRepository": kodare_lib::github::GithubInbox::NoRepository,
        "githubNoneChosen": kodare_lib::github::GithubInbox::NoneChosen,
        "githubRepos": kodare_lib::github_repos::GithubRepos::Found {
            repos: vec![kodare_lib::github_repos::RepoChoice {
                repo: "o/r".into(),
                folders: vec!["libs/r".into()],
                root: false,
            }],
            truncated: false,
            unreadable: 0,
        },
        "githubReposGitMissing": kodare_lib::github_repos::GithubRepos::GitMissing,
        "githubGitFailed": kodare_lib::github::GithubInbox::GitFailed {
            message: "m".into(),
        },
        "githubRateLimited": kodare_lib::github::GithubInbox::RateLimited {
            reset_at: Some(1_764_000_000),
        },
        "githubPr": kodare_lib::github::PullRequestResult::PullRequest(Box::new(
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
                // T-INV-40 (WA-17): the read-only facts.
                id: "PR_1".into(),
                head_oid: "a".repeat(40),
                review_decision: Some("APPROVED".into()),
                mergeable: "MERGEABLE".into(),
                checks: Some(kodare_lib::github::Checks {
                    rollup: "FAILURE".into(),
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
                    committed_at: "t".into(),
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
        "githubWriteUnknown": kodare_lib::github::WriteResult::Unknown {
            message: "m".into(),
        },
        "githubMarkReadRateLimited": kodare_lib::github::MarkReadResult::RateLimited {
            reset_at: Some(1_764_000_000),
        },
        "githubMarkReadUnknown": kodare_lib::github::MarkReadResult::Unknown {
            message: "m".into(),
        },
        "jiraCommentUnknown": kodare_lib::jira::CommentResult::Unknown {
            message: "m".into(),
        },
        "jiraTransitions": kodare_lib::jira::TransitionsResult::Transitions {
            transitions: vec![kodare_lib::jira::Transition {
                id: "21".into(),
                name: "Start".into(),
                to: "In Progress".into(),
                to_category: "indeterminate".into(),
                required_fields: vec!["Resolution".into()],
            }],
        },
        // T-INV-42 (WA-26): a status change whose answer did not come back, read again.
        "jiraTransitionNotMoved": kodare_lib::jira::TransitionsResult::NotMoved {
            message: "m".into(),
            status: "In Progress".into(),
        },
        "jiraTransitionMoved": kodare_lib::jira::TransitionsResult::MovedAfterFailure {
            message: "m".into(),
        },
        "jiraTestOk": kodare_lib::jira::TestResult::Ok {
            display_name: "Ada".into(),
        },
        "tokenKeyring": kodare_lib::secrets::TokenStatus::Keyring,
        "tokenUnavailable": kodare_lib::secrets::TokenStatus::Unavailable {
            reason: "x".into(),
        },
        // T-SAFE-06 (J4): a site from the project's file, not confirmed yet.
        "tokenUnconfirmed": kodare_lib::secrets::TokenStatus::Unconfirmed {
            host: "h.example".into(),
        },
        "jiraUnconfirmed": kodare_lib::jira::SearchResult::Unconfirmed {
            host: "h.example".into(),
        },
        // TASK-000060 (F-M11-R-08): what is missing and what the settings reader refused.
        "jiraNotConfigured": kodare_lib::jira::TestResult::NotConfigured {
            missing: vec!["the API token".into()],
            refused: vec![kodare_lib::jira::RefusedSetting {
                key: "jira.url".into(),
                reason: "x".into(),
            }],
        },
        // `project_trust_status` and `project_trust_set` (T-TRUST-01, D-135).
        "projectTrust": kodare_lib::project_trust::ProjectTrust {
            trusted: true,
            root: "/home/u/proj".into(),
        },
        // `terminal_gate_status` / `terminal_gate_start` (T-INV-11, SEC-07).
        "gateStatus": kodare_lib::terminal_gate::GateStatus {
            allowed: true,
            trusted: false,
        },
        // `ai_tool_status` (T-INV-11, D-023 amended): every state, in the order of the TS union.
        "aiToolStates": [
            kodare_lib::claude_cli::AiToolState::Ready,
            kodare_lib::claude_cli::AiToolState::Missing,
            kodare_lib::claude_cli::AiToolState::Off,
        ],
        "aiToolStatus": kodare_lib::claude_cli::AiToolStatus {
            state: kodare_lib::claude_cli::AiToolState::Missing,
            tools: vec![kodare_lib::claude_cli::AiTool {
                id: "claude".into(),
                name: "Claude Code".into(),
                installed: false,
                can_install: true,
                install_command: "curl -fsSL https://claude.ai/install.sh | bash".into(),
            }],
        },
        "claudeTest": kodare_lib::claude_cli::ClaudeTest {
            ok: true,
            message: "ok".into(),
        },
        // `decision_answer` / `decision_commit_proposal` (T-M6-04): every outcome, in the order of the TS union.
        "decisionOutcomes": decision_outcomes(),
        // `decision_auto_status` / `decision_auto_set` (T-M6-04, D-165) and every level.
        "decisionAuto": kodare_lib::decisions::answer::AutoSetting {
            level: kodare_lib::decisions::answer::AutoLevel::Normal,
            countdown_seconds: 10,
        },
        "decisionAutoLevels": [
            kodare_lib::decisions::answer::AutoLevel::Off,
            kodare_lib::decisions::answer::AutoLevel::Normal,
            kodare_lib::decisions::answer::AutoLevel::AllExceptLocked,
        ],
        // Every `notEligible` reason (T-INV-49, WB-22): the frontend matches on these codes, never on the text.
        "decisionIneligibleReasons": [
            R::Off,
            R::NotPending,
            R::HasProposal,
            R::RequiresHuman,
            R::Blocking,
            R::EditedAfterSeen,
            R::Paused,
            R::NotYet,
        ],
        // `appearance_listen`'s answer and channel (T-THEME-c), and the setting's values.
        "appearanceThemes": [
            kodare_lib::appearance::Theme::Dark,
            kodare_lib::appearance::Theme::Light,
        ],
        "themePreferences": [
            settings::ThemePreference::Dark,
            settings::ThemePreference::Light,
            settings::ThemePreference::System,
        ],
        // `appearance_listen`'s look (T-INV-73): the theme, the zoom and the fonts; every cursor and text mode.
        "appearanceLook": kodare_lib::appearance::Look {
            theme: kodare_lib::appearance::Theme::Dark,
            settings: kodare_lib::appearance::LookSettings {
                zoom: 125,
                terminal: kodare_lib::appearance::TerminalLook {
                    font_family: "\"Fira Code\", monospace".into(),
                    cursor_style: settings::CursorStyle::Bar,
                    cursor_blink: false,
                },
                editor: kodare_lib::appearance::EditorLook {
                    font_family: "JetBrains Mono".into(),
                    font_size: 14.0,
                },
            },
        },
        "cursorStyles": [
            settings::CursorStyle::Block,
            settings::CursorStyle::Bar,
            settings::CursorStyle::Underline,
        ],
        "textModes": [settings::TextMode::View, settings::TextMode::Edit],
        // TASK-000103: `documents.indentWith`'s values.
        "indentWiths": [
            settings::IndentWith::Auto,
            settings::IndentWith::Tabs,
            settings::IndentWith::Spaces,
        ],
        // `update_check` (T-INV-27) and every install kind.
        "updateCheck": kodare_lib::update_check::UpdateCheck {
            current: "26.4.0373".into(),
            latest: "26.4.0380".into(),
            available: true,
            development: false,
            url: "https://github.com/skoglind/kodare/releases/tag/v26.4.380".into(),
            install: kodare_lib::update_check::InstallKind::Deb,
        },
        "installKinds": [
            kodare_lib::update_check::InstallKind::AppImage,
            kodare_lib::update_check::InstallKind::DnfRepository,
            kodare_lib::update_check::InstallKind::Rpm,
            kodare_lib::update_check::InstallKind::Deb,
            kodare_lib::update_check::InstallKind::Flatpak,
            kodare_lib::update_check::InstallKind::MacApp,
            kodare_lib::update_check::InstallKind::Homebrew,
            kodare_lib::update_check::InstallKind::Other,
        ],
        // The Decision Inbox window's channel (`inbox_listen`, T-M7-06).
        "inboxSnapshot": kodare_lib::inbox::InboxSnapshot {
            projects: vec![kodare_lib::inbox::InboxProject {
                id: "session-1".into(),
                name: "proj".into(),
                root: "/home/u/proj".into(),
            }],
            active: Some("session-1".into()),
            request: Some(kodare_lib::inbox::InboxRequest {
                seq: 1,
                project_id: Some("session-1".into()),
                root: Some("/home/u/proj".into()),
                decision_id: Some("DEC-000013".into()),
            }),
            always_on_top: false,
            reopen_at_start: true,
            close_asked: 2,
        },
        // The main window's Inbox channel (`inbox_main_listen`, T-M7-07).
        "inboxMainDrafts": kodare_lib::inbox::InboxMainEvent::Drafts {
            drafts: vec![kodare_lib::inbox::InboxDraft {
                project_id: "session-1".into(),
                decision_id: "DEC-000013".into(),
                title: "Pick a colour".into(),
            }],
        },
        "inboxMainOpenDecision": kodare_lib::inbox::InboxMainEvent::OpenDecision {
            project_id: "session-1".into(),
            decision_id: "DEC-000013".into(),
        },
        "inboxMainShowProject": kodare_lib::inbox::InboxMainEvent::ShowProject {
            project_id: "session-1".into(),
        },
        // A card of the Tasks window (T-TASK-e).
        "inboxMainOpenTask": kodare_lib::inbox::InboxMainEvent::OpenTask {
            project_id: "session-1".into(),
            task_id: "TASK-000001".into(),
        },
        // The Tasks window's channel (`tasks_window_listen`, T-TASK-e).
        "tasksWindowSnapshot": kodare_lib::tasks_window::TasksWindowSnapshot {
            projects: vec![kodare_lib::inbox::InboxProject {
                id: "session-1".into(),
                name: "proj".into(),
                root: "/home/u/proj".into(),
            }],
            active: Some("session-1".into()),
            request: Some(kodare_lib::tasks_window::TasksWindowRequest {
                seq: 1,
                project_id: Some("session-1".into()),
                root: Some("/home/u/proj".into()),
            }),
            always_on_top: true,
            reopen_at_start: false,
        },
        // The Documents window's channel (`documents_window_listen`, TASK-000090): its state, a relayed message (a
        // body the receiving page checks) and a hand-back request.
        "documentsWindowState": kodare_lib::documents_window::DocumentsWindowEvent::State {
            projects: vec![kodare_lib::inbox::InboxProject {
                id: "session-1".into(),
                name: "proj".into(),
                root: "/home/u/proj".into(),
            }],
            active: Some("session-1".into()),
            panel_tabs: [("session-1".to_owned(), vec!["src/main.rs".to_owned()])]
                .into_iter()
                .collect(),
            always_on_top: false,
            reopen_at_start: true,
            close_asked: 1,
            // Its terminal pane (TASK-000100).
            terminal: kodare_lib::app_state::DocumentsTerminal {
                visible: true,
                split: 0.4,
            },
        },
        "documentsWindowMessage": kodare_lib::documents_window::DocumentsWindowEvent::Message {
            project_id: "session-1".into(),
            body: serde_json::json!({ "kind": "show", "id": "src/main.rs" }),
        },
        "documentsWindowReturn": kodare_lib::documents_window::DocumentsWindowEvent::Return {
            seq: 1,
            project_ids: vec!["session-1".into()],
        },
        // The main window's side (`documents_window_main_listen`): the window's tabs of a project.
        "documentsMainTabs": kodare_lib::documents_window::DocumentsMainEvent::Tabs {
            project_id: "session-1".into(),
            tabs: vec![kodare_lib::documents_window::WindowTab {
                id: "src/main.rs".into(),
                path: Some("src/main.rs".into()),
                root: kodare_lib::fs::guard::RootKind::AiWorkspace,
                unsaved: true,
            }],
        },
        "documentsMainMessage": kodare_lib::documents_window::DocumentsMainEvent::Message {
            project_id: "session-1".into(),
            body: serde_json::json!({ "kind": "show", "id": "src/main.rs" }),
        },
        "inboxMainOpenFile": kodare_lib::inbox::InboxMainEvent::OpenFile {
            project_id: "session-1".into(),
            path: "src/main.rs".into(),
            line: Some(12),
        },
        // `decision_proposals_paused` (T-M7-04, F-M6-02).
        "decisionPaused": [kodare_lib::decisions::answer::Paused {
            decision_id: "DEC-000013".into(),
            proposal_sha256: "0".repeat(64),
            paused_at: "2026-11-28T10:00:00Z".into(),
        }],
        // Last message on a terminal's output channel (output itself is raw bytes).
        "exitMessage": ExitMessage {
            exit: ExitInfo {
                code: Some(0),
                signal: Some("Hangup".into()),
            },
        },
    })
}

#[test]
fn ipc_payloads_match_the_committed_contract_sample() {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../src/ipc/contract.sample.json");
    let mut actual = serde_json::to_string_pretty(&sample()).unwrap();
    actual.push('\n');
    if std::env::var_os("KODARE_UPDATE_CONTRACT").is_some() {
        std::fs::write(&path, &actual).unwrap();
    }
    let committed = std::fs::read_to_string(&path).unwrap_or_default();
    assert_eq!(
        committed, actual,
        "IPC payloads changed; update the TypeScript types in src/ipc/types.ts and regenerate the sample \
         (KODARE_UPDATE_CONTRACT=1 cargo test --test ipc_contract)"
    );
}

fn decision_outcomes() -> Vec<kodare_lib::decisions::answer::AnswerOutcome> {
    use kodare_core::decisions::status::Status;
    use kodare_core::decisions::validate::{Code, Problem};
    use kodare_lib::decisions::answer::AnswerOutcome as O;
    let m = || "m".to_owned();
    vec![
        O::Answered {
            decision_id: "DEC-000012".into(),
            answer_file: "DEC-000012.answer.2.yaml".into(),
            answer_version: 2,
            answer_sha256: "0".repeat(64),
        },
        O::Gate { message: m() },
        O::Changed { message: m() },
        O::AnsweredMeanwhile {
            message: m(),
            active_version: Some(1),
        },
        O::CorrectedMeanwhile {
            message: m(),
            active_version: Some(2),
        },
        O::NotAnswerable {
            message: m(),
            status: Some(Status::Superseded),
        },
        O::NotEligible {
            reason: R::NotYet,
            message: m(),
        },
        O::Invalid {
            problems: vec![Problem {
                code: Code::UnknownOption,
                path: "answers[0].option_ids[0]".into(),
                message: m(),
                line: Some(7),
                column: Some(19),
            }],
        },
        O::Io { message: m() },
    ]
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

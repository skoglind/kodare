//! T-INV-21 (STAB-06, SET-10, D-199): state files as the released Kodare 26.4.0373 wrote them load with today's code
//! without a notice and without loss, and a file of a newer version than this Kodare knows is never overwritten.
//!
//! `tests/fixtures/state-26.4.0373/` holds one file of each kind, written in the format of the release's source
//! (private commit `f5ed762`, published as `v26.4.373`): `config/` is Kodare's config folder, `project/kodare/` a
//! project's `.kodare/`, `aiws/kodare/` an AI workspace's `.kodare/` (stored without the dot: `.kodare/` is excluded
//! from Git here), `drafts/` two drafts (stored by kind; the store names them by their key's hash), `runtime/` the
//! usage snapshot. The activity lines carry the MAC of `config/activity.key`. A new release adds its own folder;
//! these files are never edited (the policy in `.kodare/workspace/project/architecture.md`, "State files and
//! migrations").

use std::fs;
use std::path::{Path, PathBuf};

use kodare_core::platform::os::Canonical;
use kodare_lib::persist::{load_app_state, Source, Versioned};
use serde::{de::DeserializeOwned, Serialize};
use serde_json::Value;

const PID: &str = "6f9619ff-8b86-4d01-b42d-00cf4fc964ff";
const PROJECT: &str = "/home/user/code/my-project";

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/state-26.4.0373")
}

fn pid() -> uuid::Uuid {
    uuid::Uuid::parse_str(PID).unwrap()
}

/// Copies `from` into `to` (created 0700) with every file 0600, as Kodare leaves them (Git keeps no modes).
fn copy_private(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    kodare_core::platform::os::set_mode(to, 0o700).unwrap();
    for e in fs::read_dir(from).unwrap() {
        let e = e.unwrap();
        let dest = to.join(e.file_name());
        if e.file_type().unwrap().is_dir() {
            copy_private(&e.path(), &dest);
        } else {
            fs::copy(e.path(), &dest).unwrap();
            kodare_core::platform::os::set_mode(&dest, 0o600).unwrap();
        }
    }
}

/// A temporary copy of the fixtures: `config/`, a project at `project/` with its `.kodare/`, an AI workspace at
/// `aiws/` with its `.kodare/`, and `runtime/`.
struct Copy {
    _dir: tempfile::TempDir,
    base: PathBuf,
}

impl Copy {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().to_path_buf();
        copy_private(&fixtures().join("config"), &base.join("config"));
        copy_private(
            &fixtures().join("project/kodare"),
            &base.join("project/.kodare"),
        );
        copy_private(&fixtures().join("aiws/kodare"), &base.join("aiws/.kodare"));
        copy_private(&fixtures().join("runtime"), &base.join("runtime"));
        Copy { _dir: dir, base }
    }
    fn config(&self) -> PathBuf {
        self.base.join("config")
    }
    fn project(&self) -> PathBuf {
        self.base.join("project")
    }
}

fn json(path: &Path) -> Value {
    serde_json::from_slice(&fs::read(path).unwrap()).unwrap()
}

/// Every value in `old` is in `now` at the same place (objects may have gained keys; arrays and scalars are equal).
fn assert_kept(old: &Value, now: &Value, at: &str) {
    match (old, now) {
        (Value::Object(o), Value::Object(n)) => {
            for (k, v) in o {
                let inner = format!("{at}.{k}");
                let Some(nv) = n.get(k) else {
                    panic!("{inner} was lost (had {v})");
                };
                assert_kept(v, nv, &inner);
            }
        }
        (Value::Array(o), Value::Array(n)) => {
            assert_eq!(o.len(), n.len(), "{at}: {old} became {now}");
            for (i, (a, b)) in o.iter().zip(n).enumerate() {
                assert_kept(a, b, &format!("{at}[{i}]"));
            }
        }
        _ => assert_eq!(old, now, "{at}"),
    }
}

/// Loads `path` as `T` with today's code: no notice, writable, nothing of the file lost, the file left as it was.
fn loads_without_loss<T>(path: &Path) -> T
where
    T: DeserializeOwned + Default + Versioned + Serialize,
{
    let before = fs::read(path).unwrap();
    let loaded = load_app_state::<T>(path, Source::Config);
    assert_eq!(loaded.notice, None, "{}", path.display());
    assert!(loaded.writable, "{}", path.display());
    let now = serde_json::to_value(&loaded.value).unwrap();
    assert_kept(&json(path), &now, &path.display().to_string());
    assert_eq!(
        fs::read(path).unwrap(),
        before,
        "loading changed {}",
        path.display()
    );
    loaded.value
}

// --- Released files load with today's code ---

#[test]
fn every_versioned_config_file_of_26_4_0373_loads_without_loss() {
    use kodare_core::aiws::{location::LocationsFile, trust::TrustFile as AiwsTrust};
    use kodare_core::decisions::{auto::AutoFile, pause::PauseFile};
    use kodare_core::project_trust::TrustFile as ProjectTrust;
    use kodare_lib::app_state::AppState;
    use kodare_lib::jira_site::TrustFile as JiraTrust;

    let c = Copy::new();
    let cfg = c.config();
    let app: AppState = loads_without_loss(&cfg.join("app.json"));
    // `normalized` (what the store applies) keeps a released file as it is.
    assert_eq!(app.clone().normalized(), app);
    loads_without_loss::<ProjectTrust>(&cfg.join("project-trust.json"));
    loads_without_loss::<AiwsTrust>(&cfg.join("aiws-trust.json"));
    loads_without_loss::<LocationsFile>(&cfg.join("aiws-locations.json"));
    loads_without_loss::<AutoFile>(&cfg.join("decisions-auto.json"));
    loads_without_loss::<PauseFile>(&cfg.join("decisions-paused.json"));
    loads_without_loss::<JiraTrust>(&cfg.join("jira-trust.json"));

    // And they mean what they meant.
    let root = Path::new(PROJECT);
    assert!(kodare_core::project_trust::is_trusted(
        Some(&cfg),
        &pid(),
        root
    ));
    assert!(kodare_core::aiws::trust::is_confirmed(
        Some(&cfg),
        &pid(),
        root,
        Path::new("/home/user/notes/my-project-ai")
    ));
    assert!(kodare_lib::jira_site::is_confirmed(
        Some(&cfg),
        &pid(),
        root,
        "example.atlassian.net"
    ));
    let auto = kodare_core::decisions::auto::load(Some(&cfg), &pid(), root);
    assert_eq!(
        (auto.level, auto.countdown_seconds),
        (kodare_core::decisions::auto::AutoLevel::Normal, 10)
    );
}

#[test]
fn app_json_of_26_4_0373_restores_its_projects_and_windows() {
    let c = Copy::new();
    let store = kodare_lib::app_state::AppStateStore::default();
    let loaded = store.load(Some(&c.config()));
    assert!(loaded.notices.is_empty(), "{:?}", loaded.notices);
    assert_eq!(loaded.state.projects.len(), 2);
    assert_eq!(loaded.state.active, Some(0));
    assert_eq!(loaded.state.recent.len(), 3);
    assert_eq!(loaded.state.window.width, 1600.0);
    assert!(loaded.state.inbox.reopen);
    assert_eq!(loaded.state.inbox.monitor.as_deref(), Some("DP-1"));
}

#[test]
fn project_files_of_26_4_0373_load_without_loss() {
    use kodare_lib::project::registry::Registry;
    use kodare_lib::project::state::ProjectFile;

    let c = Copy::new();
    let root = c.project();
    let file = root.join(".kodare/project.json");
    let before = loads_without_loss::<ProjectFile>(&file);
    let opened = Registry::new(None).open(&root).unwrap();
    assert!(opened.notices.is_empty(), "{:?}", opened.notices);
    assert!(opened.persistent);
    assert_eq!(opened.project_id, pid());
    assert_eq!(opened.state, Some(before.state));
    // The open writes the file again: still everything of the released one.
    assert_kept(
        &json(&fixtures().join("project/kodare/project.json")),
        &json(&file),
        "project.json after open",
    );

    // The first-seen cache.
    let seen = kodare_core::decisions::seen::load(&root);
    assert_kept(
        &json(&fixtures().join("project/kodare/decisions-seen.json")),
        &serde_json::to_value(&seen).unwrap(),
        "decisions-seen.json",
    );
    assert!(seen.get("DEC-000001").is_some());
}

#[test]
fn settings_of_26_4_0373_load_without_a_notice() {
    let c = Copy::new();
    let root = c.project();
    let loaded = kodare_lib::settings::load(Some(&c.config()), Some(&root));
    assert!(loaded.notices.is_empty(), "{:?}", loaded.notices);
    let s = loaded.settings;
    assert_eq!(s.terminal.font_size, 15.0);
    assert_eq!(s.terminal.scrollback, 20000);
    assert!(s.explorer.show_excluded);
    assert!(!s.claude.auto_start);
    assert_eq!(s.claude.poll_seconds, 10);
    assert_eq!(s.workspace.agents.max, 5);
    assert_eq!(s.jira.url.as_deref(), Some("https://example.atlassian.net"));
    assert_eq!(s.jira.refresh_minutes, 10);
    assert!(s.documents.keep_drafts);
    // The project's settings.json and config.json.
    assert!(s.explorer.exclude.iter().any(|p| p == "target"));
    assert_eq!(
        s.ai_workspace.project_directory.as_deref(),
        Some("~/notes/my-project-ai")
    );
    assert_eq!(s.jira.projects, vec!["KOD".to_string()]);
    let ids: Vec<(&str, bool)> = s
        .workspace
        .widgets
        .iter()
        .map(|w| (w.id.as_str(), w.visible))
        .take(3)
        .collect();
    assert_eq!(
        ids,
        vec![("decisions", true), ("git", true), ("jira", false)]
    );
}

#[test]
fn activity_files_of_26_4_0373_read_with_their_key() {
    use kodare_lib::activity;

    let c = Copy::new();
    let key = activity::Key::load_or_create(&c.config()).unwrap();
    let read = activity::read(&c.project(), &key);
    assert_eq!((read.skipped, read.other_version), (0, 0));
    let kinds: Vec<&str> = read.events.iter().map(|e| e.kind.as_str()).collect();
    assert_eq!(
        kinds,
        vec![
            "document.saved",
            "session.appeared",
            "document.saved",
            "session.changed",
            "jira.transition",
            "decision.answered"
        ]
    );
    let answers = activity::answer_records(&c.project(), &key);
    let answer = "0123456789abcdef".repeat(4);
    assert_eq!(
        activity::provenance(&answers, &answer),
        activity::Provenance::Kodare
    );
}

#[test]
fn owner_record_statusline_record_and_usage_snapshot_of_26_4_0373_are_read() {
    let c = Copy::new();
    // The owner record names the project by a Linux path (`/home/…`), which is no absolute folder on Windows: there
    // it is refused, as any record naming a relative one.
    #[cfg(unix)]
    {
        use kodare_core::aiws::marker;
        let owner = marker::read_record(&c.base.join("aiws")).unwrap().unwrap();
        assert_eq!(
            (owner.project_id, owner.project_root.as_str()),
            (pid(), PROJECT)
        );
    }

    assert_eq!(
        kodare_lib::statusline::previous_command(Some(&c.config())).as_deref(),
        Some("~/.claude/statusline.sh")
    );

    let usage = kodare_lib::statusline::read_snapshot(&c.base.join("runtime/claude-usage.json"))
        .expect("the snapshot is read");
    assert_eq!(usage.session_id.as_deref(), Some("1f2e3d4c"));
    assert_eq!(usage.model.as_deref(), Some("Opus"));
    assert_eq!(usage.five_hour.and_then(|w| w.used_percentage), Some(42.5));
}

#[test]
fn drafts_of_26_4_0373_are_offered_again() {
    use kodare_lib::drafts::{scope_of, Draft, Store};

    let dir = tempfile::tempdir().unwrap();
    let base = dir.path().join("drafts");
    let project = dir.path().join("project");
    fs::create_dir(&project).unwrap();
    let scope = scope_of(&project.canonical().unwrap());
    let folder = base.join(&scope);
    for d in [&base, &folder] {
        fs::create_dir_all(d).unwrap();
        kodare_core::platform::os::set_mode(d, 0o700).unwrap();
    }
    let mut released = Vec::new();
    for name in ["file", "untitled"] {
        let bytes = fs::read(fixtures().join(format!("drafts/{name}.json"))).unwrap();
        let value: Value = serde_json::from_slice(&bytes).unwrap();
        let key = value["key"].as_str().unwrap();
        let at = folder.join(format!(
            "{}.json",
            kodare_lib::activity::sha256_hex(key.as_bytes())
        ));
        fs::write(&at, &bytes).unwrap();
        kodare_core::platform::os::set_mode(&at, 0o600).unwrap();
        released.push(value);
    }
    let listed: Vec<Draft> = Store::at(base).list(&scope).unwrap();
    assert_eq!(listed.len(), 2);
    for (old, now) in released.iter().zip(&listed) {
        assert_kept(old, &serde_json::to_value(now).unwrap(), "draft");
    }
}

// --- A newer file is never overwritten (D-199) ---

/// `path`'s JSON with `version` raised by one and a field this Kodare does not know.
fn make_newer(path: &Path) -> Vec<u8> {
    let mut v = json(path);
    let next = v["version"].as_u64().unwrap() + 1;
    v["version"] = next.into();
    v["fromTheFuture"] = Value::Bool(true);
    let bytes = serde_json::to_vec_pretty(&v).unwrap();
    fs::write(path, &bytes).unwrap();
    bytes
}

#[test]
fn a_newer_app_json_is_read_but_never_overwritten() {
    use kodare_lib::app_state::{AppSession, AppStateStore};

    let c = Copy::new();
    let file = c.config().join("app.json");
    let newer = make_newer(&file);
    let store = AppStateStore::default();
    let loaded = store.load(Some(&c.config()));
    // Read as far as it goes (a downgrade keeps the open projects), and said once.
    assert_eq!(loaded.state.projects.len(), 2);
    assert_eq!(loaded.notices.len(), 1);
    assert!(
        loaded.notices[0].contains("newer Kodare"),
        "{:?}",
        loaded.notices
    );
    assert!(store.load(Some(&c.config())).notices.is_empty());
    let err = store
        .save_session(
            &c.config(),
            AppSession {
                projects: vec![],
                active: None,
                recent: vec![],
            },
        )
        .unwrap_err();
    assert!(err.to_string().contains("not overwritten"), "{err}");
    assert_eq!(fs::read(&file).unwrap(), newer);
    assert_eq!(
        fs::read_dir(c.config()).unwrap().count(),
        10,
        "nothing moved aside"
    );
}

#[test]
fn a_newer_project_json_keeps_the_identity_and_is_never_overwritten() {
    use kodare_lib::project::registry::Registry;

    let c = Copy::new();
    let root = c.project();
    let file = root.join(".kodare/project.json");
    let newer = make_newer(&file);
    let reg = Registry::new(None);
    let opened = reg.open(&root).unwrap();
    assert_eq!(opened.project_id, pid());
    assert!(!opened.persistent);
    assert!(
        opened.notices.iter().any(|n| n.contains("newer Kodare")),
        "{:?}",
        opened.notices
    );
    // The layout and tabs still come back.
    assert_eq!(opened.state.clone().unwrap().documents.tabs.len(), 4);
    assert!(reg.save(&opened.id, opened.state.unwrap()).is_err());
    assert_eq!(fs::read(&file).unwrap(), newer);
    let names: Vec<String> = fs::read_dir(root.join(".kodare"))
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert!(!names.iter().any(|n| n.contains("corrupt")), "{names:?}");
}

#[test]
fn newer_trust_and_decision_files_count_as_empty_and_are_never_overwritten() {
    let c = Copy::new();
    let cfg = c.config();
    let root = Path::new(PROJECT);
    let other = Path::new("/home/user/code/other");

    let trust = cfg.join("project-trust.json");
    let newer = make_newer(&trust);
    // A newer format's entries are not honoured: they may mean something else now.
    assert!(!kodare_core::project_trust::is_trusted(
        Some(&cfg),
        &pid(),
        root
    ));
    assert!(kodare_core::project_trust::set(&cfg, &pid(), other, true).is_err());
    assert_eq!(fs::read(&trust).unwrap(), newer);

    let aiws = cfg.join("aiws-trust.json");
    let newer = make_newer(&aiws);
    assert!(kodare_core::aiws::trust::confirm(&cfg, &pid(), other, Path::new("/x")).is_err());
    assert_eq!(fs::read(&aiws).unwrap(), newer);

    let auto = cfg.join("decisions-auto.json");
    let newer = make_newer(&auto);
    assert_eq!(
        kodare_core::decisions::auto::load(Some(&cfg), &pid(), root).level,
        kodare_core::decisions::auto::AutoLevel::Off
    );
    assert_eq!(fs::read(&auto).unwrap(), newer);

    let jira = cfg.join("jira-trust.json");
    let newer = make_newer(&jira);
    assert!(kodare_lib::jira_site::confirm(&cfg, &pid(), other, "x.atlassian.net").is_err());
    assert_eq!(fs::read(&jira).unwrap(), newer);

    // The first-seen cache: read as empty, and the next save leaves it.
    let root = c.project();
    let seen = root.join(".kodare/decisions-seen.json");
    let newer = make_newer(&seen);
    let cache = kodare_core::decisions::seen::load(&root);
    assert!(cache.get("DEC-000001").is_none());
    assert!(kodare_core::decisions::seen::save(&root, &cache).is_err());
    assert_eq!(fs::read(&seen).unwrap(), newer);
}

#[test]
fn a_newer_statusline_record_is_neither_replaced_nor_removed() {
    use kodare_lib::statusline_install::{install, status, uninstall};

    let c = Copy::new();
    let cfg = c.config();
    let record = cfg.join("statusline.json");
    let newer = make_newer(&record);
    kodare_core::platform::os::set_mode(&record, 0o600).unwrap();
    let claude = c.base.join("claude-settings.json");
    // Kodare's hook as this platform writes it (Windows: a double-quoted path with `/`, the binary's `.exe`).
    let command = if cfg!(windows) {
        r#""C:/Kodare/kodare-statusline.exe""#
    } else {
        "'/usr/bin/kodare-statusline'"
    };
    let hooked =
        serde_json::json!({ "statusLine": { "type": "command", "command": command } }).to_string();
    fs::write(&claude, &hooked).unwrap();

    // A repair for another path, and a removal: both refused, both files as they were.
    let exe = Path::new("/opt/kodare/kodare");
    let s = status(&claude, Some(&cfg), exe);
    let err = install(&claude, &cfg, exe, s.version.as_deref()).unwrap_err();
    assert!(err.to_string().contains("newer Kodare"), "{err}");
    let err = uninstall(&claude, &cfg, s.version.as_deref()).unwrap_err();
    assert!(err.to_string().contains("newer Kodare"), "{err}");
    assert_eq!(fs::read(&record).unwrap(), newer);
    assert_eq!(fs::read_to_string(&claude).unwrap(), hooked);
}

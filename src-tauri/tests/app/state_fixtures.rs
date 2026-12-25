//! State files as released versions of Kodare wrote them load without a notice and without loss.
//! `tests/fixtures/state-<release>/`: `config/` is Kodare's config folder, `project/kodare/` a project's
//! `.kodare/` and `aiws/kodare/` an AI workspace's (without the dot, as `.kodare/` is excluded from Git),
//! `drafts/` two drafts by kind (the store names them by their key's hash), `runtime/` the usage snapshot. The
//! activity lines carry the MAC of `config/activity.key`. A release adds its own folder, written by its own
//! code, and a line in `RELEASES`; these files are never edited.

use std::fs;
use std::path::{Path, PathBuf};

use kodare_core::platform::os::Canonical;
use kodare_lib::persist::{load_app_state, Source, Versioned};
use serde::{de::DeserializeOwned, Serialize};
use serde_json::Value;

const PROJECT: &str = "/home/user/code/my-project";

struct Release {
    version: &'static str,
    project_id: &'static str,
}

const RELEASES: [Release; 3] = [
    Release {
        version: "26.4.0373",
        project_id: "6f9619ff-8b86-4d01-b42d-00cf4fc964ff",
    },
    Release {
        version: "26.4.1101",
        project_id: "0b8f7a52-3d6c-4e19-9a41-5c2e7d90b6f3",
    },
    Release {
        version: "26.4.3689",
        project_id: "0b8f7a52-3d6c-4e19-9a41-5c2e7d90b6f3",
    },
];

impl Release {
    fn files(&self) -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join(format!("tests/fixtures/state-{}", self.version))
    }
    fn pid(&self) -> uuid::Uuid {
        uuid::Uuid::parse_str(self.project_id).unwrap()
    }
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
    fn of(release: &Release) -> Self {
        let files = release.files();
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().to_path_buf();
        copy_private(&files.join("config"), &base.join("config"));
        copy_private(&files.join("project/kodare"), &base.join("project/.kodare"));
        copy_private(&files.join("aiws/kodare"), &base.join("aiws/.kodare"));
        copy_private(&files.join("runtime"), &base.join("runtime"));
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

/// What has been removed on purpose since a release: the "Show excluded files" switch, "Open at start" of the
/// windows, which now always open again, the Documents window's terminal and the Activity widget.
const REMOVED: [&str; 6] = [
    "/explorer/showExcluded",
    "/inbox/reopen",
    "/tasksWindow/reopen",
    "/documentsWindow/reopen",
    "/documentsTerminal",
    "/workspace/activityShown",
];

fn without_removed(mut released: Value) -> Value {
    for pointer in REMOVED {
        let (parent, field) = pointer.rsplit_once('/').unwrap();
        if let Some(o) = released.pointer_mut(parent).and_then(Value::as_object_mut) {
            o.remove(field);
        }
    }
    released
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
    assert_kept(
        &without_removed(json(path)),
        &now,
        &path.display().to_string(),
    );
    assert_eq!(
        fs::read(path).unwrap(),
        before,
        "loading changed {}",
        path.display()
    );
    loaded.value
}

#[test]
fn every_versioned_config_file_of_each_release_loads_without_loss() {
    use kodare_core::aiws::{location::LocationsFile, trust::TrustFile as AiwsTrust};
    use kodare_core::project_trust::TrustFile as ProjectTrust;
    use kodare_lib::app_state::AppState;
    use kodare_lib::jira_site::TrustFile as JiraTrust;
    use kodare_terminals::terminal_gate::KnownFile;

    for release in RELEASES {
        let c = Copy::of(&release);
        let cfg = c.config();
        let app: AppState = loads_without_loss(&cfg.join("app.json"));
        // `normalized` (what the store applies) keeps a released file as it is.
        assert_eq!(app.clone().normalized(), app);
        assert_eq!((app.projects.len(), app.recent.len()), (2, 3));
        loads_without_loss::<ProjectTrust>(&cfg.join("project-trust.json"));
        loads_without_loss::<AiwsTrust>(&cfg.join("aiws-trust.json"));
        loads_without_loss::<LocationsFile>(&cfg.join("aiws-locations.json"));
        loads_without_loss::<JiraTrust>(&cfg.join("jira-trust.json"));
        if cfg.join("known-folders.json").exists() {
            loads_without_loss::<KnownFile>(&cfg.join("known-folders.json"));
        }

        // And they mean what they meant.
        let root = Path::new(PROJECT);
        assert!(kodare_core::project_trust::is_trusted(
            Some(&cfg),
            &release.pid(),
            root
        ));
        assert!(kodare_core::aiws::trust::is_confirmed(
            Some(&cfg),
            &release.pid(),
            root,
            Path::new("/home/user/notes/my-project-ai")
        ));
        assert!(kodare_lib::jira_site::is_confirmed(
            Some(&cfg),
            &release.pid(),
            root,
            "https://example.atlassian.net"
        ));
    }
}

#[test]
fn project_files_of_each_release_load_without_loss() {
    use kodare_lib::project::registry::Registry;
    use kodare_lib::project::state::ProjectFile;

    for release in RELEASES {
        let c = Copy::of(&release);
        let root = c.project();
        let file = root.join(".kodare/project.json");
        let before = loads_without_loss::<ProjectFile>(&file);
        let opened = Registry::default().open(&root).unwrap();
        assert!(opened.notices.is_empty(), "{:?}", opened.notices);
        assert!(opened.persistent);
        assert_eq!(opened.project_id, release.pid());
        assert_eq!(opened.state, before.state);
        // The open writes the file again: still everything of the released one.
        assert_kept(
            &without_removed(json(&release.files().join("project/kodare/project.json"))),
            &json(&file),
            "project.json after open",
        );

        // The first-seen cache.
        let seen = kodare_core::decisions::seen::load(&root);
        assert_kept(
            &json(&release.files().join("project/kodare/decisions-seen.json")),
            &serde_json::to_value(&seen).unwrap(),
            "decisions-seen.json",
        );
        assert!(seen.get("DEC-000001").is_some());
    }
}

#[test]
fn settings_of_each_release_load_without_a_notice() {
    for release in RELEASES {
        let c = Copy::of(&release);
        let root = c.project();
        let loaded = kodare_lib::settings::load(Some(&c.config()), Some(&root));
        assert!(loaded.notices.is_empty(), "{:?}", loaded.notices);
        let s = loaded.settings;
        assert_eq!(s.jira.url.as_deref(), Some("https://example.atlassian.net"));
        assert!(s.documents.keep_drafts);
        // The project's settings.json and config.json.
        assert!(s.explorer.exclude.iter().any(|p| p == "target"));
        assert_eq!(
            s.ai_workspace.project_directory.as_deref(),
            Some("~/notes/my-project-ai")
        );
    }
}

#[test]
fn answer_records_of_each_release_read_with_their_key() {
    use kodare_lib::activity;

    for release in RELEASES {
        let c = Copy::of(&release);
        let key = activity::Key::load_or_create(&c.config()).unwrap();
        let answers = activity::answer_records(&c.project(), &key);
        let answer = "0123456789abcdef".repeat(4);
        assert_eq!(
            activity::provenance(&answers, &answer),
            activity::Provenance::Kodare
        );
    }
}

#[test]
fn owner_record_statusline_record_and_usage_snapshot_of_each_release_are_read() {
    for release in RELEASES {
        let c = Copy::of(&release);
        // The owner record names the project by a Linux path (`/home/…`), which is no absolute folder on Windows: there
        // it is refused, as any record naming a relative one.
        #[cfg(unix)]
        {
            use kodare_core::aiws::marker;
            let owner = marker::read_record(&c.base.join("aiws")).unwrap().unwrap();
            assert_eq!(
                (owner.project_id, owner.project_root.as_str()),
                (release.pid(), PROJECT)
            );
        }

        assert_eq!(
            kodare_lib::statusline::previous_command(Some(&c.config())).as_deref(),
            Some("~/.claude/statusline.sh")
        );

        let usage =
            kodare_lib::statusline::read_snapshot(&c.base.join("runtime/claude-usage.json"))
                .expect("the snapshot is read");
        assert!(usage.five_hour.is_some_and(|w| w.used_percentage.is_some()));
    }
}

#[test]
fn drafts_of_each_release_are_offered_again() {
    use kodare_lib::drafts::{scope_of, Draft, Store};

    for release in RELEASES {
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
            let bytes = fs::read(release.files().join(format!("drafts/{name}.json"))).unwrap();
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
}

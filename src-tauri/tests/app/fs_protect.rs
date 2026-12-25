//! Kodare's own file commands never change, replace, remove or create a decision protocol file in
//! the AI workspace's `decisions/`, nor rename, move or trash the folder, under each root.
//! `README.md`, `schema/` and other files stay editable; a protocol file reads as read-only with
//! its decision ID. Tested through [`Writable`], the only way the commands change a file.

use kodare_core::platform::os::symlink;
use std::fs;
use std::path::{Path, PathBuf};

use kodare_core::decisions::protect::REFUSED;
use kodare_core::platform::os::Canonical;
use kodare_lib::aiws::{lock::Locks, resolve_at, select_root, trust, AiwsStatus, At};
use kodare_lib::error::AppError;
use kodare_lib::files::change::Writable;
use kodare_lib::fs::backup::{project_scope, Store};
use kodare_lib::fs::guard::{Access, RootKind};
use kodare_lib::fs::write::WriteOutcome;

const PROTOCOL: [&str; 6] = [
    "DEC-000001.decision.yaml",
    "DEC-000001.answer.yaml",
    "DEC-000001.answer.2.yaml",
    "DEC-000001.closed.yaml",
    "DEC-000001.proposed.yaml",
    "DEC-000001.used.yaml",
];

/// A project `proj` whose AI workspace is `proj/workspace` (inside, the built-in value) or `ai` next to it (outside,
/// confirmed); its `decisions/` holds every kind of protocol file, the README, a schema, a note and a look-alike.
struct Fixture {
    _dir: tempfile::TempDir,
    base: PathBuf,
    project: PathBuf,
    id: uuid::Uuid,
    config: PathBuf,
    home: PathBuf,
    kind: RootKind,
    /// The guard root the commands use for the AI workspace's files.
    root: PathBuf,
    /// `decisions/` relative to `root`.
    rel: PathBuf,
}

impl Fixture {
    fn new(kind: RootKind) -> Self {
        Self::build(kind, false)
    }

    /// The AI workspace is the project's own `.kodare/`.
    fn kodare_layout() -> Self {
        Self::build(RootKind::Project, true)
    }

    fn build(kind: RootKind, layout: bool) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().canonical().unwrap();
        let project = base.join("proj");
        fs::create_dir_all(project.join(".kodare")).unwrap();
        fs::create_dir_all(project.join("src")).unwrap();
        let config = base.join("config");
        let home = base.join("home");
        fs::create_dir_all(&config).unwrap();
        fs::create_dir_all(&home).unwrap();
        let id = uuid::Uuid::new_v4();
        let aiws = match kind {
            RootKind::Project if layout => {
                fs::write(
                    project.join(".kodare/settings.json"),
                    r#"{ "aiWorkspace": { "directory": ".kodare" } }"#,
                )
                .unwrap();
                project.join(".kodare")
            }
            RootKind::Project => project.join("workspace"),
            RootKind::AiWorkspace => {
                fs::write(
                    project.join(".kodare/settings.json"),
                    r#"{ "aiWorkspace": { "directory": "../ai" } }"#,
                )
                .unwrap();
                base.join("ai")
            }
        };
        let decisions = aiws.join("decisions");
        fs::create_dir_all(decisions.join("schema")).unwrap();
        fs::create_dir_all(aiws.join("notes")).unwrap();
        for name in PROTOCOL {
            fs::write(decisions.join(name), format!("{name}\n")).unwrap();
        }
        for name in [
            "README.md",
            "schema/decision.schema.json",
            "notes.md",
            "DEC-1.decision.yaml",
        ] {
            fs::write(decisions.join(name), "editable\n").unwrap();
        }
        let mut f = Self {
            _dir: dir,
            base,
            project: project.clone(),
            id,
            config,
            home,
            kind,
            root: PathBuf::new(),
            rel: PathBuf::new(),
        };
        if kind == RootKind::AiWorkspace {
            trust::confirm(&f.config, &f.id, &f.project, &f.status().canonical).unwrap();
        }
        f.root = select_root(&project, kind, Access::Write, || f.status()).unwrap();
        f.rel = decisions.strip_prefix(&f.root).unwrap().to_owned();
        f
    }

    fn at(&self) -> At<'static> {
        At {
            locks: Locks::global(),
            root: self.project.clone(),
            project_id: self.id,
            config_dir: Some(self.config.clone()),
            home: Some(self.home.clone()),
        }
    }

    fn status(&self) -> AiwsStatus {
        resolve_at(&self.at())
    }

    /// As the commands get it, with backups of the test's own.
    fn writable(&self) -> Writable {
        Writable::of(&self.project, self.kind, &self.status(), self.backups()).unwrap()
    }

    fn backups(&self) -> Store {
        Store::at(self.base.join("backups"))
    }

    /// The contents backed up for `rel`, newest first.
    fn backed_up(&self, rel: &Path) -> Vec<String> {
        let (store, scope) = (self.backups(), project_scope(&self.root));
        let list = store.list(&scope, rel).unwrap();
        list.iter()
            .map(|b| String::from_utf8(store.read(&scope, rel, &b.name).unwrap()).unwrap())
            .collect()
    }

    /// Forced, as after "Replace".
    fn save(&self, rel: &Path, text: &str) -> Result<WriteOutcome, AppError> {
        self.writable().write_file(rel, text, None, true, false)
    }

    fn trash(&self, rel: &Path) -> Result<(), AppError> {
        self.writable().trash(rel, &self.base.join("data"))
    }

    /// `decisions/<name>` relative to the guard root.
    fn d(&self, name: &str) -> PathBuf {
        self.rel.join(name)
    }

    fn abs(&self, rel: &Path) -> PathBuf {
        self.root.join(rel)
    }

    /// Every protocol file is still there with its bytes.
    fn intact(&self) {
        for name in PROTOCOL {
            assert_eq!(
                fs::read_to_string(self.abs(&self.d(name))).unwrap(),
                format!("{name}\n"),
                "{name} under {:?}",
                self.kind
            );
        }
    }
}

const KINDS: [RootKind; 2] = [RootKind::Project, RootKind::AiWorkspace];

/// The two roots, and the Kodare layout, where the `.kodare/` guard refuses the folder as well.
fn layouts() -> Vec<Fixture> {
    let mut all: Vec<_> = KINDS.into_iter().map(Fixture::new).collect();
    all.push(Fixture::kodare_layout());
    all
}

fn refused<T: std::fmt::Debug>(r: Result<T, AppError>) {
    match r {
        Err(AppError::NotWritable(m)) => assert!(m.contains(REFUSED), "{m}"),
        other => panic!("expected a refusal, got {other:?}"),
    }
}

#[test]
fn saving_over_a_protocol_file_is_refused_and_other_files_save() {
    for kind in KINDS {
        let f = Fixture::new(kind);
        // Editor save and Save As over an existing protocol file.
        for name in PROTOCOL {
            refused(f.save(&f.d(name), "changed\n"));
        }
        // Save As / the untitled save to a new protocol name in the folder.
        refused(f.save(&f.d("DEC-000002.decision.yaml"), "new\n"));
        refused(f.save(&f.d("DEC-000001.answer.3.yaml"), "new\n"));
        // Through a link to the file or to the folder.
        symlink(f.abs(&f.d(PROTOCOL[0])), f.root.join("link.yaml")).unwrap();
        refused(f.save(Path::new("link.yaml"), "changed\n"));
        symlink(f.abs(&f.rel), f.root.join("dlink")).unwrap();
        refused(f.save(Path::new("dlink/DEC-000001.answer.yaml"), "changed\n"));
        f.intact();
        // README, schemas, notes, a look-alike and new other files stay editable.
        for name in [
            "README.md",
            "schema/decision.schema.json",
            "notes.md",
            "DEC-1.decision.yaml",
            "new-note.md",
        ] {
            f.save(&f.d(name), "edited\n").unwrap();
            assert_eq!(fs::read_to_string(f.abs(&f.d(name))).unwrap(), "edited\n");
        }
    }
}

#[test]
fn rename_move_and_trash_of_protocol_files_and_the_folder_are_refused() {
    for f in layouts() {
        let w = f.writable();
        let aiws_rel = f.rel.parent().unwrap().to_owned();
        for name in PROTOCOL {
            refused(w.rename(&f.d(name), "x.yaml"));
            refused(w.move_to(&f.d(name), &aiws_rel.join("notes")));
            refused(f.trash(&f.d(name)));
        }
        // The folder itself: rename, move, trash.
        refused(w.rename(&f.rel, "old-decisions"));
        refused(w.move_to(&f.rel, &aiws_rel.join("notes")));
        refused(f.trash(&f.rel));
        // A file renamed or moved into a protocol name.
        refused(w.rename(&f.d("notes.md"), "DEC-000005.decision.yaml"));
        fs::write(f.abs(&aiws_rel.join("notes/DEC-000006.answer.yaml")), "x\n").unwrap();
        refused(w.move_to(&aiws_rel.join("notes/DEC-000006.answer.yaml"), &f.rel));
        f.intact();
        assert!(f.abs(&f.d("notes.md")).exists());
    }
}

#[test]
fn creating_copying_or_dropping_a_protocol_name_into_the_folder_is_refused() {
    for f in layouts() {
        let w = f.writable();
        let aiws_rel = f.rel.parent().unwrap().to_owned();
        // New file, new folder.
        let name = "DEC-000002.decision.yaml";
        refused(w.create_file(&f.rel, name));
        refused(w.create_dir(&f.rel, name));
        assert!(!f.abs(&f.d(name)).exists());
        // Copy into the folder under a protocol name; a copy next to the original gets a duplicate name.
        fs::write(
            f.abs(&aiws_rel.join("notes/DEC-000007.decision.yaml")),
            "x\n",
        )
        .unwrap();
        refused(w.copy_to(&aiws_rel.join("notes/DEC-000007.decision.yaml"), &f.rel));
        assert!(!f.abs(&f.d("DEC-000007.decision.yaml")).exists());
        let copy = w.copy_to(&f.d(PROTOCOL[0]), &f.rel).unwrap().path;
        // `DEC-000001.decision copy.yaml`: a look-alike (`bad_file_name`), not a protocol file.
        assert!(copy.ends_with("DEC-000001.decision copy.yaml"), "{copy}");
        // Drop: the protocol name fails with the reason, the rest is copied.
        let outside = f.base.join("dropped");
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("DEC-000001.answer.2.yaml"), "replacement\n").unwrap();
        fs::write(outside.join("DEC-000008.decision.yaml"), "new\n").unwrap();
        fs::write(outside.join("plan.md"), "plan\n").unwrap();
        let sources = [
            outside.join("DEC-000001.answer.2.yaml"),
            outside.join("DEC-000008.decision.yaml"),
            outside.join("plan.md"),
        ];
        let result = w.import(&f.rel, &sources, &mut |_, _| {}).unwrap();
        assert_eq!(result.copied.len(), 1, "{result:?}");
        assert!(result.copied[0].ends_with("plan.md"));
        assert_eq!(result.failed.len(), 2);
        assert!(result.failed.iter().all(|m| m.contains(REFUSED)));
        assert!(!f.abs(&f.d("DEC-000008.decision.yaml")).exists());
        f.intact();
    }
}

/// `decisions/archive/` is Kodare's own; a folder of that name cannot be made in `decisions/`.
#[test]
fn the_archive_and_everything_in_it_are_refused() {
    for kind in KINDS {
        let f = Fixture::new(kind);
        let arch = f.abs(&f.d("archive/2026/DEC-000003"));
        fs::create_dir_all(&arch).unwrap();
        fs::write(arch.join("DEC-000003.decision.yaml"), "archived\n").unwrap();
        fs::write(arch.join("notes.md"), "x\n").unwrap();
        let w = f.writable();
        let aiws_rel = f.rel.parent().unwrap().to_owned();
        for rel in [
            "archive",
            "archive/2026/DEC-000003",
            "archive/2026/DEC-000003/DEC-000003.decision.yaml",
        ] {
            refused(f.trash(&f.d(rel)));
            refused(w.rename(&f.d(rel), "other"));
            refused(w.move_to(&f.d(rel), &aiws_rel.join("notes")));
        }
        refused(f.save(
            &f.d("archive/2026/DEC-000003/DEC-000003.decision.yaml"),
            "changed\n",
        ));
        refused(f.save(&f.d("archive/2026/new.md"), "new\n"));
        refused(w.create_file(&f.d("archive/2026"), "anything"));
        fs::remove_dir_all(f.abs(&f.d("archive"))).unwrap();
        refused(f.writable().create_dir(&f.rel, "archive"));
        f.intact();
    }
}

#[test]
fn a_rename_and_a_move_take_the_backups_along() {
    for f in layouts() {
        let w = f.writable();
        f.save(&f.d("notes.md"), "second\n").unwrap();
        let renamed = w.rename(&f.d("notes.md"), "plan.md").unwrap();
        assert_eq!(f.backed_up(Path::new(&renamed)), ["editable\n"]);
        let notes = f.rel.parent().unwrap().join("notes");
        let moved = w.move_to(Path::new(&renamed), &notes).unwrap();
        assert_eq!(f.backed_up(Path::new(&moved)), ["editable\n"]);
        assert!(f.backed_up(Path::new(&renamed)).is_empty());
    }
}

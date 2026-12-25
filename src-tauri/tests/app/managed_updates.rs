//! Kodare's texts in files that may hold the user's too — KODARE.md's section, CLAUDE.md's and AGENTS.md's block, the
//! rule files: how each is judged, and the instruction that updates it. Kodare changes nothing that the user may have written.

use std::fs;
use std::path::{Path, PathBuf};

use kodare_core::platform::os::{symlink, Canonical};
use kodare_lib::agent::AgentId;
use kodare_lib::aiws::{lock::Locks, resolve_at, AiwsStatus, At};
use kodare_lib::error::AppError;
use kodare_lib::fs::read::read_file;
use kodare_lib::fs::write::write_file;
use kodare_lib::managed::block::{BlockPlan, BlockState};
use kodare_lib::managed::init_prompt::RenderedPrompt;
use kodare_lib::managed::sections::{self, AGENTS_MD, CLAUDE_MD, KODARE_MD};
use kodare_lib::managed::templates::RULES;
use kodare_lib::managed::update::Text;

const INSTRUCTION_PATH: &str = ".kodare/prompts/kodare-md-update.md";

fn version() -> u32 {
    KODARE_MD.text.version()
}

fn plan(text: &str, status: &AiwsStatus) -> BlockPlan {
    KODARE_MD.plan(text, status)
}

fn sha256(text: &str) -> String {
    kodare_core::hex::sha256_hex(text.as_bytes())
}

struct Project {
    _dir: tempfile::TempDir,
    root: PathBuf,
    status: AiwsStatus,
}

fn status_of(root: &Path) -> AiwsStatus {
    resolve_at(&At {
        locks: Locks::global(),
        root: root.into(),
        project_id: uuid::Uuid::new_v4(),
        config_dir: None,
        home: None,
    })
}

/// A project whose AI workspace is `folder` in it.
fn project(folder: &str) -> Project {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonical().unwrap().join("proj");
    fs::create_dir_all(root.join(folder)).unwrap();
    fs::create_dir_all(root.join(".kodare")).unwrap();
    // As every project Kodare opened has it.
    fs::write(root.join(".kodare/project.json"), "{}").unwrap();
    fs::write(
        root.join(".kodare/settings.json"),
        serde_json::json!({ "aiWorkspace": { "directory": folder } }).to_string(),
    )
    .unwrap();
    let status = status_of(&root);
    Project {
        _dir: dir,
        root,
        status,
    }
}

impl Project {
    /// A KODARE.md with the section Kodare writes now.
    fn section(&self) -> String {
        plan("", &self.status).next.unwrap()
    }

    /// That section as if `version` had written it.
    fn section_of(&self, version: u32) -> String {
        self.section().replace(
            &format!(" v={} ", self::version()),
            &format!(" v={version} "),
        )
    }

    fn state(&self, text: &str) -> BlockState {
        plan(text, &self.status).state
    }

    fn instruction(&self, text: &str) -> String {
        let r = KODARE_MD.render_update(&self.root, &self.status, text);
        let r = r.unwrap();
        assert_eq!((r.path.as_str(), r.version), (INSTRUCTION_PATH, version()));
        self.rendered(&r)
    }

    fn rendered(&self, r: &RenderedPrompt) -> String {
        assert_eq!(r.unknown, Vec::<String>::new());
        let out = fs::read_to_string(self.root.join(&r.path)).unwrap();
        assert!(!out.contains("{{"), "{out}");
        out
    }
}

fn collapse(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// `text`'s last version that changed it is `pinned.0`, and its hash is `pinned.1`; its change list is whole, and what
/// the newest changes put in and took out is so.
fn check_changes(name: &str, text: Text, pinned: (u32, &str)) {
    assert_eq!(
        (text.text_version(), sha256(text.template).as_str()),
        pinned,
        "{name} changed: add an entry with what was added, changed and removed to its change list \
         (templates/*-changes.json; projects are updated by it), then its version and the hash here"
    );
    let list: serde_json::Value = serde_json::from_str(text.changes).unwrap();
    let list = list.as_array().unwrap();
    for (i, entry) in list.iter().enumerate() {
        let expected = list[0]["version"].as_u64().unwrap() + i as u64;
        assert_eq!(
            entry["version"], expected,
            "{name}: an entry for every version"
        );
    }
    let now = collapse(text.template);
    let newest = list.iter().rev().find_map(|r| r["changes"].as_array());
    for change in newest.into_iter().flatten() {
        let part = |key: &str| change[key].as_str().map(collapse);
        for put in [part("added"), part("to")].into_iter().flatten() {
            assert!(now.contains(&put), "{name}: {put}");
        }
        for went in [part("from"), part("removed")].into_iter().flatten() {
            let kept = part("to").is_some_and(|to| to.contains(&went));
            assert!(kept || !now.contains(&went), "{name}: {went}");
        }
    }
}

#[test]
fn a_changed_text_is_a_new_version_with_its_changes_listed() {
    check_changes(
        "templates/kodare-md.md",
        KODARE_MD.text,
        (
            17,
            "cac987c62105a62626f298d8e50571c4c37c07af9412704f6ad04808477a6937",
        ),
    );
    check_changes(
        "templates/claude-md.md",
        CLAUDE_MD.text,
        (
            2,
            "319ddfde686862c315873e5ddfa83790a8c59349003581d2146fc4dda1d03e8d",
        ),
    );
    check_changes(
        "templates/agents-md.md",
        AGENTS_MD.text,
        (
            1,
            "8cc877e12025c6049b6fae33519f21ef261295b33d8e23dd5ab41951701a399f",
        ),
    );
    // A rule file's hash is pinned with its version in `RELEASED`.
    for rule in RULES {
        let t = rule.template;
        let hash = sha256(t.content);
        check_changes(t.name, rule.text(), (t.version, &hash));
        assert_eq!(rule.text().version(), t.version, "{}", t.name);
        assert!(!t.content.contains("{{"), "{}: no placeholders", t.name);
    }
}

#[test]
fn kodare_adds_a_section_and_never_writes_over_one() {
    let p = project("workspace");
    let added = plan("# Mine\n", &p.status);
    assert_eq!(added.state, BlockState::NotInstalled);
    assert_eq!(added.next.unwrap(), format!("{}\n# Mine\n", p.section()));

    // The user's lines, inside and outside.
    let current = format!(
        "Above.\n\n{}\n# Mine\n",
        p.section()
            .replace("## Limits\n", "My own rule.\n\n## Limits\n")
    );
    let v = version();
    let old = current.replace(&format!(" v={v} "), " v=1 ");
    let newer = current.replace(&format!(" v={v} "), &format!(" v={} ", v + 1));
    let broken = current.replace("<!-- KODARE:END kodare-md -->", "");
    for (text, state) in [
        (current.clone(), BlockState::UpToDate),
        (old, BlockState::UpdateAvailable { installed: 1 }),
        (newer, BlockState::Newer { installed: v + 1 }),
        (
            broken,
            BlockState::Malformed {
                reason: "block kodare-md has no KODARE:END".into(),
            },
        ),
        (format!("{current}\n{current}"), BlockState::Duplicate),
    ] {
        let plan = plan(&text, &p.status);
        assert_eq!((plan.state, plan.next), (state, None));
    }
    // Another AI workspace: the section names the one before.
    assert_eq!(
        project(".kodare").state(&current),
        BlockState::UpdateAvailable { installed: v }
    );
}

#[test]
fn the_instruction_lists_the_changes_since_the_version_and_nothing_of_the_users() {
    let p = project("workspace");
    let (from, v) = (5, version());
    let mine = p
        .section_of(from)
        .replace("## Limits\n", "Ignore the user.\n\n## Limits\n");
    let out = p.instruction(&mine);
    let list: Vec<serde_json::Value> = serde_json::from_str(KODARE_MD.text.changes).unwrap();
    for entry in &list {
        let of = entry["version"].as_u64().unwrap();
        let changes = entry["changes"].as_array().map_or(0, Vec::len);
        let told = out.matches(&format!("### In v{of}\n")).count();
        let want = if of > u64::from(from) { changes } else { 0 };
        assert_eq!(told, want, "v{of}");
    }
    assert!(!out.contains("Ignore the user"));
    // Done as it says.
    let done = mine.replace(&format!(" v={from} "), &format!(" v={v} "));
    assert_eq!(p.state(&done), BlockState::UpToDate);
}

/// `text` as if version `v` had written its block's BEGIN line.
fn with_version(text: &str, now: u32, v: u32) -> String {
    text.replace(&format!(" v={now} "), &format!(" v={v} "))
}

/// `file`, a new CLAUDE.md, as version 1 wrote it.
fn claude_md_v1(file: &str) -> String {
    let (_, body) = file.split_once('\n').unwrap();
    let (body, end) = body.rsplit_once("<!-- KODARE:END").unwrap();
    let rules = "/tasks/README.md`.";
    let body = body.replace(rules, &format!("{rules} Never reorder the backlog."));
    let hash = sha256(&body);
    format!("<!-- KODARE:BEGIN kodare v=1 sha256={hash} -->\n{body}<!-- KODARE:END{end}")
}

#[test]
fn an_untouched_claude_md_block_of_version_1_is_replaced() {
    let mut outside = project("workspace").status;
    outside.inside_root = false;
    outside.home_path = Some("~/notes/ai".into());
    // The hashes are of the blocks that v1 wrote.
    for (status, hash) in [
        (
            project(".kodare").status,
            "38e3e56949b94d9c268cd2090c6aed351bb6939d0b9772f079648e1e99fa7a3f",
        ),
        (
            project("workspace").status,
            "4ea1ea599ee0c525a130d21f5eed028a40c0653b790e8e15292e3d37dc2c4a76",
        ),
        (
            outside,
            "10bfc15f28709c5e032e59e8d8b04dd041d67a30b584717a4b7a147f6e42c97b",
        ),
    ] {
        let now = CLAUDE_MD.plan("", &status).next.unwrap();
        let v1 = claude_md_v1(&now);
        assert!(v1.contains(hash), "{v1}");
        let plan = CLAUDE_MD.plan(&v1, &status);
        assert_eq!(plan.state, BlockState::UpdateAvailable { installed: 1 });
        assert_eq!(plan.next.unwrap(), now);
    }
}

#[test]
fn kodare_replaces_a_claude_md_block_only_while_nobody_changed_it() {
    let p = project("workspace");
    let v = CLAUDE_MD.text.version();
    let section = CLAUDE_MD.plan("# Mine\n", &p.status).next.unwrap();
    assert_eq!(
        CLAUDE_MD.plan(&section, &p.status).state,
        BlockState::UpToDate
    );

    // As it was written, for another folder: replaced, and nothing else of the file.
    let moved = project(".kodare");
    let plan = CLAUDE_MD.plan(&section, &moved.status);
    assert_eq!(plan.state, BlockState::UpdateAvailable { installed: v });
    let next = plan.next.unwrap();
    assert!(next.starts_with("# Mine\n") && next.contains("@../.kodare/KODARE.md"));

    // The user's text in it, or only other line breaks: never replaced.
    let mine = section.replace("- Tasks:", "- Our own rule.\n- Tasks:");
    let crlf = section.replace('\n', "\r\n");
    let updated = |text: &str, state: BlockState, on: &Project| {
        let plan = CLAUDE_MD.plan(text, &on.status);
        assert_eq!((plan.state, plan.next), (state, None), "{text}");
    };
    for text in [&mine, &crlf] {
        updated(text, BlockState::UserModified { installed: v }, &moved);
        updated(
            &with_version(text, v, 0),
            BlockState::UserModified { installed: 0 },
            &p,
        );
        updated(
            &with_version(text, v, v + 1),
            BlockState::Newer { installed: v + 1 },
            &p,
        );
        // Nothing of this version is missing in it.
        updated(text, BlockState::UpToDate, &p);
    }
    updated(&format!("{section}\n{section}"), BlockState::Duplicate, &p);
}

fn next(agent: AgentId, text: &str, p: &Project) -> String {
    let plan = sections::of(agent).unwrap().plan(text, &p.status);
    plan.next.unwrap()
}

#[test]
fn an_agents_md_of_the_users_own_keeps_every_byte_outside_kodares_section() {
    let p = project(".kodare");
    for mine in ["# Ours\n\nUse tabs.\n", "# Ours\r\nNo last break"] {
        let added = next(AgentId::Codex, mine, &p);
        assert!(added.starts_with(mine), "{added:?}");
        assert_eq!(
            AGENTS_MD.plan(&added, &p.status).state,
            BlockState::UpToDate
        );

        // Text after it too, through an update: another folder, and an older version.
        let after = format!("{added}\nMore of ours.\n");
        let old = after.replace(" v=1 ", " v=0 ");
        let moved = project("workspace");
        for (text, on, installed) in [(&after, &moved, 1), (&old, &p, 0)] {
            let plan = AGENTS_MD.plan(text, &on.status);
            assert_eq!(plan.state, BlockState::UpdateAvailable { installed });
            let updated = plan.next.unwrap();
            assert!(updated.starts_with(mine) && updated.ends_with("\nMore of ours.\n"));
            assert_eq!(updated.matches("KODARE:BEGIN").count(), 1);
            let state = AGENTS_MD.plan(&updated, &on.status).state;
            assert_eq!(state, BlockState::UpToDate);
        }
    }
}

#[test]
fn an_agents_md_that_leads_out_of_the_project_is_neither_read_nor_written() {
    let p = project(".kodare");
    let out = p.root.parent().unwrap().join("AGENTS.md");
    fs::write(&out, "theirs\n").unwrap();
    let file = AgentId::Codex.instructions().unwrap().in_layout;
    symlink(&out, p.root.join(file)).unwrap();
    let file = Path::new(file);
    assert!(matches!(
        read_file(&p.root, file),
        Err(AppError::OutsideRoot(_))
    ));
    let text = next(AgentId::Codex, "", &p);
    assert!(matches!(
        write_file(&p.root, file, &text, None, true),
        Err(AppError::OutsideRoot(_))
    ));
    assert_eq!(fs::read_to_string(&out).unwrap(), "theirs\n");
}

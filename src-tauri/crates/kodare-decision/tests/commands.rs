//! The built `kodare-decision` in temporary projects: what an agent can write with it, and what it says of who answered.

use std::collections::BTreeSet;
use std::io::Read;
use std::path::PathBuf;
use std::process::{Child, Output, Stdio};
use std::time::{Duration, SystemTime};

use kodare_core::activity::{self, sha256_hex, AnsweredData, Event, EventSource, Key};
use kodare_core::platform::os::canonicalize;
use kodare_testkit::{expect, stderr, stdout, Cli};

const DRAFT: &str = "\
# Claude's draft: no id, no created_at
schema_version: 1
title: Pick a colour
category: product # the UI's colour
priority: normal
blocking: []
context:
  description: |
    Which colour should the theme use?
  why_human_input: A matter of taste.
  impact: The theme.
questions:
  - id: colour
    header: Colour
    prompt: Which colour?
    type: single
    options:
      - id: red
        label: Red
      - id: blue
        label: Blue
recommendation:
  - question_id: colour
    option_ids: [blue]
    rationale: Calm.
";

const SAID: &str = "\
answers:
  - question_id: colour
    option_ids: [blue]
said: |
  Blue: \"calm\".
";

const D1: &str = "DEC-000001";
const D2: &str = "DEC-000002";
const D3: &str = "DEC-000003";
const D4: &str = "DEC-000004";

/// A project with `decisions` decisions from the draft.
struct Project {
    _tmp: tempfile::TempDir,
    cli: Cli,
    root: PathBuf,
    dir: PathBuf,
}

impl Project {
    fn new(decisions: usize) -> Project {
        let tmp = tempfile::tempdir().unwrap();
        let folder = canonicalize(tmp.path()).unwrap();
        let cli = Cli::new(env!("CARGO_BIN_EXE_kodare-decision"), folder);
        let root = cli.project();
        let dir = root.join("workspace/decisions");
        std::fs::create_dir(&dir).unwrap();
        let p = Project {
            _tmp: tmp,
            cli,
            root,
            dir,
        };
        for _ in 0..decisions {
            p.input(&["new", "-"], DRAFT, 0);
        }
        p
    }

    fn run(&self, args: &[&str], code: i32) -> Output {
        expect(self.cli.run(&self.root, args), code)
    }

    fn input(&self, args: &[&str], input: &str, code: i32) -> Output {
        expect(self.cli.run_stdin(&self.root, args, input), code)
    }

    fn start(&self, args: &[&str]) -> Child {
        let mut command = self.cli.command(&self.root, args);
        let command = command.stdout(Stdio::piped()).stderr(Stdio::piped());
        command.spawn().unwrap()
    }

    fn show(&self, id: &str) -> serde_json::Value {
        let out = self.run(&["show", id, "--json"], 0);
        serde_json::from_slice::<serde_json::Value>(&out.stdout).unwrap()["decision"].take()
    }

    fn file(&self, id: &str, what: &str) -> PathBuf {
        self.dir.join(format!("{id}.{what}.yaml"))
    }

    fn names(&self) -> BTreeSet<String> {
        let entries = std::fs::read_dir(&self.dir).unwrap();
        let names = entries.map(|e| e.unwrap().file_name().into_string().unwrap());
        names.collect()
    }

    /// An answer as Kodare would write it, or an agent by hand; its bytes.
    fn answer(&self, id: &str, option: &str) -> Vec<u8> {
        let sha = sha256_hex(&std::fs::read(self.file(id, "decision")).unwrap());
        let text = format!(
            "schema_version: 1\ndecision_id: {id}\ndecision_sha256: {sha}\n\
             answered_at: 2026-11-30T10:00:00Z\nanswer_version: 1\nanswered_by: user\n\
             answers:\n  - question_id: colour\n    option_ids: [{option}]\n"
        );
        std::fs::write(self.file(id, "answer"), &text).unwrap();
        text.into_bytes()
    }

    /// Kodare's record of the answer `bytes`, authenticated with `key`.
    fn record(&self, key: &Key, id: &str, bytes: &[u8]) {
        let decision = std::fs::read(self.file(id, "decision")).unwrap();
        let data = AnsweredData::new(id, 1, &format!("{id}.answer.yaml"), bytes, &decision);
        let data = serde_json::to_value(data).unwrap();
        let event = Event::new(EventSource::Kodare, activity::DECISION_ANSWERED, data);
        let line = key.line(&event).unwrap();
        let (file, max) = (activity::ANSWERS_FILE, activity::ANSWERS_MAX_BYTES);
        activity::append_line(&self.root, &line, file, None, max).unwrap();
    }
}

#[test]
fn an_answer_counts_as_the_users_only_with_this_machines_record_of_it() {
    let p = Project::new(1);
    let answer = p.answer(D1, "red");
    let provenance = || p.show(D1)["provenance"].as_str().unwrap().to_owned();
    // Written by hand: it says `answered_by: user`, and Kodare never ran here.
    let before = p.cli.snapshot();
    assert_eq!(provenance(), "external");
    assert_eq!(p.cli.snapshot(), before, "no key is made");
    let key = Key::load_or_create(&p.cli.config()).unwrap();
    let shown = stdout(&p.run(&["show", D1], 0));
    assert!(shown.contains("ask the user to confirm it"), "{shown}");
    // A record that came with the repository.
    p.record(&Key::random(), D1, &answer);
    assert_eq!(provenance(), "external");
    p.record(&key, D1, &answer);
    assert_eq!(provenance(), "kodare");
    // Changed after Kodare wrote it.
    p.answer(D1, "blue");
    assert_eq!(provenance(), "external");
}

#[test]
fn an_answer_from_the_chat_counts_at_once_and_never_reads_as_given_in_kodare() {
    let p = Project::new(2);
    let key = Key::load_or_create(&p.cli.config()).unwrap();
    let before = p.cli.snapshot();
    p.input(&["answer", D1, "-"], SAID, 0);
    let recorded = p.cli.config().join(activity::CHAT_ANSWERS_FILE);
    let after = p.cli.snapshot();
    let new: Vec<_> = after.difference(&before).map(|(path, _)| path).collect();
    assert_eq!(new, [&recorded, &p.file(D1, "answer")]);
    assert!(activity::answer_records(&p.root, &key).is_empty());

    let decision = p.show(D1);
    assert_eq!(decision["status"], "answered");
    assert_eq!(decision["provenance"], "chat");
    let shown = stdout(&p.run(&["show", D1], 0));
    assert!(
        shown.contains("said in the chat:\n    Blue: \"calm\".\n"),
        "{shown}"
    );
    assert!(!shown.contains("answered in Kodare"), "{shown}");
    p.run(&["wait", D1, "--timeout", "0"], 0);

    // An input that claims more is refused.
    for claim in [
        "answered_by: kodare",
        "provenance: kodare",
        "answer_version: 1",
    ] {
        p.input(&["answer", D2, "-"], &format!("{SAID}{claim}\n"), 1);
    }
    // Only this machine's own list makes it so.
    std::fs::remove_file(&recorded).unwrap();
    assert_eq!(p.show(D1)["provenance"], "external");
}

#[test]
fn an_answer_from_the_chat_is_refused_with_nothing_written() {
    let p = Project::new(4);
    p.answer(D1, "red");
    p.run(&["withdraw", D2], 0);
    p.run(&["supersede", D3, "--by", D4], 0);
    let before = p.cli.snapshot();
    let answers = SAID.split("said:").next().unwrap();
    let entry = |rest: &str| format!("answers:\n  - question_id: colour\n    {rest}\nsaid: Blue\n");
    for (id, input, why) in [
        // The user corrects an answer in Kodare.
        (D1, SAID.to_owned(), "answered already"),
        (D2, SAID.to_owned(), "was withdrawn"),
        (D3, SAID.to_owned(), "was superseded by"),
        ("DEC-000009", SAID.to_owned(), "no decision"),
        // Without the user's words.
        (D4, answers.to_owned(), "missing_field: said"),
        (D4, format!("{answers}said: \" \"\n"), "empty_text: said"),
        (D4, "answers: []\nsaid: Blue\n".to_owned(), "not_answered"),
        (D4, entry("option_ids: [green]"), "unknown_option"),
        (D4, entry("option_ids: [red, blue]"), "answer_shape"),
        (D4, String::new(), "wrong_type"),
    ] {
        let out = p.input(&["answer", id, "-"], &input, 1);
        assert!(stderr(&out).contains(why), "{why}: {}", stderr(&out));
        assert_eq!(p.cli.snapshot(), before, "{id}: {why}");
    }
}

#[test]
fn of_eight_answers_at_once_one_is_written() {
    let p = Project::new(1);
    let inputs = ["red", "blue"].map(|colour| {
        let text = SAID.replace("[blue]", &format!("[{colour}]"));
        p.cli.write(&format!("{colour}.yaml"), &text)
    });
    let runs = (0..8).map(|i| p.start(&["answer", D1, inputs[i % 2].to_str().unwrap()]));
    let runs: Vec<Child> = runs.collect();
    let ended = runs.into_iter().map(|c| c.wait_with_output().unwrap());
    let won = ended.filter(|out| out.status.success()).count();
    assert_eq!(won, 1);
    let decision = p.show(D1);
    assert_eq!(decision["provenance"], "chat");
    assert_eq!(decision["answers"].as_array().unwrap().len(), 1);
}

#[test]
fn no_other_command_writes_an_answer_or_outside_the_decisions() {
    let p = Project::new(5);
    p.answer(D1, "red");
    // An option the decision does not have: a mark would send it to the archive.
    p.answer(D2, "green");
    let file = std::fs::File::options()
        .write(true)
        .open(p.file(D2, "answer"))
        .unwrap();
    file.set_modified(SystemTime::now() - Duration::from_secs(3600))
        .unwrap();
    let before = p.cli.snapshot();
    let d5 = "DEC-000005";
    for (args, code) in [
        (&["list"][..], 1),
        (&["show", D1], 0),
        (&["used", D1], 0),
        (&["used", D1], 1),
        (&["used", D2], 1),
        (&["used", D3], 1),
        (&["wait", D3, "--timeout", "0"], 3),
        (&["withdraw", D1], 1),
        (&["supersede", D1, "--by", D3], 1),
        (&["withdraw", D3, "--reason", "Not:\n# any more"], 0),
        (&["withdraw", D3], 1),
        (&["supersede", D4, "--by", D4], 1),
        (&["supersede", D4, "--by", "DEC-000099"], 1),
        (&["supersede", D4, "--by", d5], 0),
        (&["wait", D3], 1),
        (&["wait", D4], 1),
        (&["respond", d5, "blue"], 2),
    ] {
        p.run(args, code);
    }
    let after = p.cli.snapshot();
    assert!(before.is_subset(&after), "a file changed");
    let new: Vec<_> = after.difference(&before).map(|(path, _)| path).collect();
    let made = [
        p.file(D1, "used"),
        p.file(D3, "closed"),
        p.file(D4, "closed"),
    ];
    assert_eq!(new, made.iter().collect::<Vec<_>>());
    let status = |id| p.show(id)["status"].as_str().unwrap().to_owned();
    assert_eq!(
        [D3, D4, d5].map(status),
        ["withdrawn", "superseded", "pending"]
    );
}

#[test]
fn a_new_decision_takes_the_next_number_and_keeps_the_draft_as_written() {
    let p = Project::new(0);
    // The highest number of every name counts, an answer without a decision included.
    std::fs::write(p.dir.join("DEC-000041.answer.yaml"), "x").unwrap();
    p.input(&["new", "-"], DRAFT, 0);
    let text = std::fs::read_to_string(p.file("DEC-000042", "decision")).unwrap();
    let own = |line: &&str| !line.starts_with("id: DEC-000042") && !line.starts_with("created_at:");
    let kept: Vec<&str> = text.lines().filter(own).collect();
    assert_eq!(kept, DRAFT.lines().collect::<Vec<_>>());
    assert_eq!(p.show("DEC-000042")["status"], "pending");
}

#[test]
fn a_refused_draft_creates_nothing() {
    let p = Project::new(0);
    for (draft, why) in [
        (DRAFT.replace("product", "colours"), "bad_enum"),
        (format!("id: DEC-000001\n{DRAFT}"), "field_not_allowed"),
        (
            format!("{DRAFT}x: \"{}\"\n", "a".repeat(256 * 1024)),
            "256 KiB",
        ),
    ] {
        let out = p.input(&["new", "-"], &draft, 1);
        assert!(stderr(&out).contains(why), "{why}: {}", stderr(&out));
    }
    // The AI workspace is another project's.
    let other = serde_json::json!({
        "version": 1,
        "projectId": "00000000-0000-4000-8000-000000000001",
        "projectRoot": p.cli.path().join("other"),
    });
    let records = p.root.join("workspace/.kodare");
    std::fs::create_dir(&records).unwrap();
    std::fs::write(records.join("owner.json"), other.to_string()).unwrap();
    p.input(&["new", "-"], DRAFT, 1);
    assert!(p.names().is_empty());
}

#[test]
fn eight_new_decisions_at_once_get_a_number_each() {
    let p = Project::new(0);
    p.cli.write("draft.yaml", DRAFT);
    let runs: Vec<Child> = (0..8).map(|_| p.start(&["new", "../draft.yaml"])).collect();
    for run in runs {
        expect(run.wait_with_output().unwrap(), 0);
    }
    let want = (1..=8).map(|n| format!("DEC-{n:06}.decision.yaml"));
    assert_eq!(p.names(), want.collect());
}

/// An agent waits in a terminal for the user.
#[test]
fn wait_returns_as_soon_as_the_user_has_answered_or_withdrawn() {
    let p = Project::new(2);
    let wait = |id| {
        let mut child = p.start(&["wait", id, "--timeout", "60"]);
        // It says that it waits.
        let said = child.stderr.as_mut().unwrap().read(&mut [0; 16]).unwrap();
        assert!(said > 0);
        child
    };
    let (one, two) = (wait(D1), wait(D2));
    p.answer(D1, "red");
    p.run(&["withdraw", D2], 0);
    let out = expect(one.wait_with_output().unwrap(), 0);
    assert!(stdout(&out).contains("DEC-000001.answer.yaml"));
    expect(two.wait_with_output().unwrap(), 1);
}

#[test]
fn what_a_terminal_acts_on_reaches_it_only_escaped() {
    let p = Project::new(1);
    let file = p.file(D1, "decision");
    let text = std::fs::read_to_string(&file).unwrap();
    let title = "title: \"\\x9b2J\\e]0;x\\a\"";
    std::fs::write(&file, text.replace("title: Pick a colour", title)).unwrap();
    std::fs::write(p.dir.join("DEC-\u{9b}31m.yaml"), "").unwrap();
    for args in [
        &["list"][..],
        &["list", "--json"],
        &["show", D1],
        &["validate"],
    ] {
        let out = p.cli.run(&p.root, args);
        let said = stdout(&out) + &stderr(&out);
        let raw = |c: char| c.is_control() && c != '\n' && c != '\t';
        assert!(said.contains(D1) && !said.contains(raw), "{said:?}");
    }
}

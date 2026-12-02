//! The command line, parsed by hand (D-169; the statusline binary does the same): a command and its arguments, and
//! `--dir <path>` anywhere. Anything else — an unknown command (`respond`), an unknown flag, a missing or extra
//! argument — is a usage error: exit 2 with the usage on stderr, nothing read or written (AC-M6-09).

use std::ffi::{OsStr, OsString};
use std::path::PathBuf;
use std::time::Duration;

pub const USAGE: &str = "\
usage: kodare-decision [--dir <path>] <command> [<args>]

Claude Code's side of Kodare's decision protocol: create decisions, read their answers and, in auto mode, propose
answers. The protocol is decisions/README.md in the AI workspace. No command writes an answer file: the user answers
in Kodare's Decision Inbox.

commands:
  list [--pending] [--archived] [--json]        every decision and its status; shows the auto level; with
                                                --archived also the decisions in decisions/archive/
  show <id> [--json]                            one decision, its active answer and earlier versions (also an
                                                archived one)
  new <draft>|-                                 create a decision from a draft without id and created_at (the
                                                command sets them); prints its ID and path
  validate [<file>...]                          check files, each in its own folder (without arguments: the whole
                                                decisions folder); a file not named DEC-NNNNNN.*.yaml is checked as
                                                a draft for new
  withdraw <id> [--reason <text>]               close a pending decision as withdrawn
  supersede <id> --by <id> [--reason <text>]    close a pending decision as superseded by another
  answer <id> <file>|-                          auto mode only: propose an answer (answers and rationale); never
                                                the answer itself
  used <id> [--note <text>]                     mark that you have acted on the decision's active answer; Kodare
                                                then moves the decision to decisions/archive/
  wait <id> [--timeout <time>] [--json]         wait until the user has answered the decision in Kodare, then print
                                                it as show does; <time> in seconds or with s, m, h (15m); exit 3
                                                when it is still not answered then, 1 when it was closed without an
                                                answer

examples:
  kodare-decision list [--pending] [--json]      # every decision and its status; shows the auto level
  kodare-decision show DEC-000012 [--json]       # one decision, its active answer and earlier versions
  kodare-decision new draft.yaml                 # create a decision (or `-` for stdin); prints its ID and path
  kodare-decision validate [file …]              # check files (without arguments: the whole folder)
  kodare-decision withdraw DEC-000012 [--reason \"…\"]
  kodare-decision supersede DEC-000012 --by DEC-000014 [--reason \"…\"]
  kodare-decision answer DEC-000012 proposal.yaml  # auto mode only: propose an answer
  kodare-decision used DEC-000012 [--note \"…\"]   # you have acted on the active answer: it may be archived
  kodare-decision wait DEC-000012 [--timeout 30m]  # until the user answers (run it in the background)

options:
  --dir <path>   the decisions folder to use; otherwise that of the AI workspace of the project $KODARE_PROJECT
                 names (set in Kodare's terminals, read anew each time), otherwise $KODARE_AIWS/decisions, otherwise
                 the decisions folder of the AI workspace of the nearest Kodare project above the current folder
  --help         this text
  --version      the version

The command never starts Kodare and creates nothing outside the decisions folder. The auto level (auto: off, normal,
all_except_locked) is the one set in Kodare for the project above the current folder, read when that project's
decisions folder is the one used; otherwise it is off.

Kodare (never this command) moves an answered, withdrawn or superseded decision into
decisions/archive/<year>/DEC-NNNNNN/ once it is marked used, otherwise after the number of days set in Kodare; its
files keep their names and bytes, its ID stays taken, and list --archived and show still read it. An archived decision
is read-only: to reconsider it, create a new decision with supersedes.

list and show mark each answer \"answered in Kodare\" when Kodare on this machine recorded writing that file, else
\"external — no Kodare record on this machine\" (by hand, by an agent, shipped with the repository, or answered on
another machine): ask the user to confirm an external answer before acting on it. validate names a file Git left
conflict markers in (merge_conflict).

When the user answers or corrects a decision in Kodare, Kodare types one line into the project's Claude terminal once
Claude Code is idle there with an empty prompt (\"Kodare: DEC-000012 answered — read it with kodare-decision show
DEC-000012\"), unless the user turned that off in Kodare's Settings; wait is for waiting on purpose.

exit status: 0 ok, 1 problems found or refused, 2 usage error; wait: 3 still not answered at --timeout";

/// What to do.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Command {
    List {
        pending: bool,
        archived: bool,
        json: bool,
    },
    Show {
        id: String,
        json: bool,
    },
    Validate {
        files: Vec<PathBuf>,
    },
    New {
        draft: Input,
    },
    Answer {
        id: String,
        answer: Input,
    },
    Withdraw {
        id: String,
        reason: Option<String>,
    },
    Supersede {
        id: String,
        by: String,
        reason: Option<String>,
    },
    Used {
        id: String,
        note: Option<String>,
    },
    Wait {
        id: String,
        /// `None`: until the decision is settled.
        timeout: Option<Duration>,
        json: bool,
    },
}

/// A file argument that may be `-` for standard input.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Input {
    Stdin,
    File(PathBuf),
}

/// The parsed command line.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Invocation {
    Help,
    Version,
    Run {
        dir: Option<PathBuf>,
        command: Command,
    },
}

/// Parses the arguments after the program name. `Err` is the reason for a usage error.
pub fn parse<I>(args: I) -> Result<Invocation, String>
where
    I: IntoIterator,
    I::Item: Into<OsString>,
{
    let mut dir: Option<PathBuf> = None;
    let mut words: Vec<OsString> = Vec::new();
    let mut flags: Vec<(String, Option<OsString>)> = Vec::new();
    let mut it = args.into_iter().map(Into::into);
    while let Some(arg) = it.next() {
        let Some(text) = arg.to_str() else {
            words.push(arg);
            continue;
        };
        if text == "-" || !text.starts_with('-') {
            words.push(arg);
            continue;
        }
        let (name, inline) = match text.split_once('=') {
            Some((n, v)) if n.starts_with("--") => (n.to_owned(), Some(OsString::from(v))),
            _ => (text.to_owned(), None),
        };
        match name.as_str() {
            "--help" | "-h" if inline.is_none() => return Ok(Invocation::Help),
            "--version" | "-V" if inline.is_none() => return Ok(Invocation::Version),
            "--dir" | "--by" | "--reason" | "--note" | "--timeout" => {
                let value = match inline {
                    Some(v) => v,
                    None => it.next().ok_or_else(|| format!("{name} needs a value"))?,
                };
                if value.is_empty() {
                    return Err(format!("{name} needs a value"));
                }
                if name == "--dir" {
                    if dir.replace(PathBuf::from(value)).is_some() {
                        return Err("--dir given twice".into());
                    }
                } else {
                    flags.push((name, Some(value)));
                }
            }
            "--pending" | "--archived" | "--json" if inline.is_none() => flags.push((name, None)),
            _ => return Err(format!("unknown option {text}")),
        }
    }
    let mut words = words.into_iter();
    let Some(name) = words.next() else {
        return Err("no command given".into());
    };
    let rest: Vec<OsString> = words.collect();
    let command = command(&name, rest, Flags(flags))?;
    Ok(Invocation::Run { dir, command })
}

/// The flags given, taken out by the command that accepts them; any left over is a usage error.
struct Flags(Vec<(String, Option<OsString>)>);

impl Flags {
    fn switch(&mut self, name: &str) -> bool {
        let before = self.0.len();
        self.0.retain(|(n, _)| n != name);
        before != self.0.len()
    }

    fn value(&mut self, name: &str) -> Result<Option<String>, String> {
        let mut found = None;
        let mut error = None;
        self.0.retain(|(n, v)| {
            if n != name {
                return true;
            }
            if found.is_some() {
                error = Some(format!("{name} given twice"));
            }
            match v.as_ref().and_then(|v| v.to_str()) {
                Some(v) => found = Some(v.to_owned()),
                None => error = Some(format!("{name} must be UTF-8 text")),
            }
            false
        });
        match error {
            Some(e) => Err(e),
            None => Ok(found),
        }
    }

    fn done(self, command: &str) -> Result<(), String> {
        match self.0.first() {
            Some((n, _)) => Err(format!("{command} does not take {n}")),
            None => Ok(()),
        }
    }
}

fn command(name: &OsStr, rest: Vec<OsString>, mut flags: Flags) -> Result<Command, String> {
    let name = name
        .to_str()
        .ok_or_else(|| format!("unknown command {}", name.to_string_lossy()))?;
    let command = match name {
        "list" => {
            positionals(name, &rest, 0)?;
            Command::List {
                pending: flags.switch("--pending"),
                archived: flags.switch("--archived"),
                json: flags.switch("--json"),
            }
        }
        "show" => {
            positionals(name, &rest, 1)?;
            Command::Show {
                id: text(&rest[0], "the ID")?,
                json: flags.switch("--json"),
            }
        }
        "validate" => Command::Validate {
            files: rest.iter().map(PathBuf::from).collect(),
        },
        "new" => {
            positionals(name, &rest, 1)?;
            Command::New {
                draft: input(&rest[0]),
            }
        }
        "answer" => {
            positionals(name, &rest, 2)?;
            Command::Answer {
                id: text(&rest[0], "the ID")?,
                answer: input(&rest[1]),
            }
        }
        "withdraw" => {
            positionals(name, &rest, 1)?;
            Command::Withdraw {
                id: text(&rest[0], "the ID")?,
                reason: flags.value("--reason")?,
            }
        }
        "supersede" => {
            positionals(name, &rest, 1)?;
            let by = flags
                .value("--by")?
                .ok_or_else(|| "supersede needs --by <id>".to_owned())?;
            Command::Supersede {
                id: text(&rest[0], "the ID")?,
                by,
                reason: flags.value("--reason")?,
            }
        }
        "used" => {
            positionals(name, &rest, 1)?;
            Command::Used {
                id: text(&rest[0], "the ID")?,
                note: flags.value("--note")?,
            }
        }
        "wait" => {
            positionals(name, &rest, 1)?;
            let timeout = match flags.value("--timeout")? {
                Some(t) => Some(crate::wait::parse_timeout(&t)?),
                None => None,
            };
            Command::Wait {
                id: text(&rest[0], "the ID")?,
                timeout,
                json: flags.switch("--json"),
            }
        }
        other => return Err(format!("unknown command {other}")),
    };
    flags.done(name)?;
    Ok(command)
}

fn positionals(command: &str, rest: &[OsString], want: usize) -> Result<(), String> {
    match rest.len().cmp(&want) {
        std::cmp::Ordering::Equal => Ok(()),
        std::cmp::Ordering::Less => Err(format!("{command} needs {want} argument(s)")),
        std::cmp::Ordering::Greater => Err(format!(
            "{command} takes {want} argument(s), not {}",
            rest.len()
        )),
    }
}

fn text(arg: &OsStr, what: &str) -> Result<String, String> {
    arg.to_str()
        .map(str::to_owned)
        .ok_or_else(|| format!("{what} must be UTF-8 text"))
}

fn input(arg: &OsStr) -> Input {
    if arg == "-" {
        Input::Stdin
    } else {
        Input::File(PathBuf::from(arg))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(args: &[&str]) -> Result<Invocation, String> {
        parse(args.iter().copied())
    }

    fn cmd(args: &[&str]) -> Command {
        match run(args) {
            Ok(Invocation::Run { command, .. }) => command,
            other => panic!("{args:?}: {other:?}"),
        }
    }

    #[test]
    fn help_and_version_win_over_everything() {
        assert_eq!(run(&["--help"]), Ok(Invocation::Help));
        assert_eq!(run(&["list", "-h"]), Ok(Invocation::Help));
        assert_eq!(run(&["--version"]), Ok(Invocation::Version));
        assert_eq!(run(&["-V", "nonsense"]), Ok(Invocation::Version));
    }

    #[test]
    fn the_commands_and_their_arguments() {
        assert_eq!(
            cmd(&["list"]),
            Command::List {
                pending: false,
                archived: false,
                json: false
            }
        );
        assert_eq!(
            cmd(&["list", "--json", "--pending"]),
            Command::List {
                pending: true,
                archived: false,
                json: true
            }
        );
        assert_eq!(
            cmd(&["show", "DEC-000001", "--json"]),
            Command::Show {
                id: "DEC-000001".into(),
                json: true
            }
        );
        assert_eq!(cmd(&["validate"]), Command::Validate { files: vec![] });
        assert_eq!(
            cmd(&["validate", "a.yaml", "b.yaml"]),
            Command::Validate {
                files: vec!["a.yaml".into(), "b.yaml".into()]
            }
        );
        assert_eq!(
            cmd(&["new", "-"]),
            Command::New {
                draft: Input::Stdin
            }
        );
        assert_eq!(
            cmd(&["answer", "DEC-000002", "p.yaml"]),
            Command::Answer {
                id: "DEC-000002".into(),
                answer: Input::File("p.yaml".into())
            }
        );
        assert_eq!(
            cmd(&["withdraw", "DEC-000003", "--reason=moot"]),
            Command::Withdraw {
                id: "DEC-000003".into(),
                reason: Some("moot".into())
            }
        );
        assert_eq!(
            cmd(&["list", "--archived"]),
            Command::List {
                pending: false,
                archived: true,
                json: false
            }
        );
        assert_eq!(
            cmd(&["used", "DEC-000005", "--note", "done"]),
            Command::Used {
                id: "DEC-000005".into(),
                note: Some("done".into())
            }
        );
        assert_eq!(
            cmd(&["wait", "DEC-000006"]),
            Command::Wait {
                id: "DEC-000006".into(),
                timeout: None,
                json: false
            }
        );
        assert_eq!(
            cmd(&["wait", "DEC-000006", "--timeout=15m", "--json"]),
            Command::Wait {
                id: "DEC-000006".into(),
                timeout: Some(Duration::from_secs(900)),
                json: true
            }
        );
        assert_eq!(
            cmd(&["supersede", "DEC-000003", "--by", "DEC-000004"]),
            Command::Supersede {
                id: "DEC-000003".into(),
                by: "DEC-000004".into(),
                reason: None
            }
        );
    }

    #[test]
    fn dir_is_taken_anywhere() {
        for args in [
            &["--dir", "/x/decisions", "list"][..],
            &["list", "--dir", "/x/decisions"],
            &["list", "--dir=/x/decisions"],
        ] {
            assert_eq!(
                run(args),
                Ok(Invocation::Run {
                    dir: Some("/x/decisions".into()),
                    command: Command::List {
                        pending: false,
                        archived: false,
                        json: false
                    }
                }),
                "{args:?}"
            );
        }
    }

    #[test]
    fn usage_errors() {
        for args in [
            &[][..],
            &["respond"],
            &["list", "--frobnicate"],
            &["list", "extra"],
            &["list", "--reason", "x"],
            &["show"],
            &["show", "DEC-000001", "DEC-000002"],
            &["new"],
            &["answer", "DEC-000001"],
            &["supersede", "DEC-000001"],
            &["withdraw", "DEC-000001", "--by", "DEC-000002"],
            &["used"],
            &["used", "DEC-000001", "--reason", "x"],
            &["show", "DEC-000001", "--note", "x"],
            &["wait"],
            &["wait", "DEC-000001", "DEC-000002"],
            &["wait", "DEC-000001", "--timeout", "soon"],
            &["wait", "DEC-000001", "--timeout"],
            &["list", "--timeout", "5"],
            &["--dir"],
            &["--dir", "", "list"],
            &["--dir", "a", "--dir", "b", "list"],
            &["--help=x"],
            &["-x"],
        ] {
            assert!(run(args).is_err(), "{args:?} must be a usage error");
        }
    }
}

//! The command line scanned by hand (no CLI crate): options may stand anywhere.

use std::ffi::{OsStr, OsString};
use std::io::ErrorKind;
use std::path::PathBuf;

use crate::files::{self, Links};

/// `-` is standard input.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Input {
    Stdin,
    File(PathBuf),
}

impl Input {
    /// Its name in a message about what it holds.
    pub fn shown(&self) -> String {
        match self {
            Input::Stdin => "<stdin>".to_owned(),
            Input::File(p) => p.display().to_string(),
        }
    }

    /// At most `max` bytes. A link is followed: the user or Claude named it.
    pub fn read(&self, max: usize) -> Result<Vec<u8>, String> {
        let max = max as u64;
        let (shown, read) = match self {
            Input::Stdin => (
                "standard input".into(),
                files::read_rest(std::io::stdin().lock(), max),
            ),
            Input::File(path) => (
                path.display().to_string(),
                files::read(path, Links::Follow, max),
            ),
        };
        read.map_err(|e| match e.kind() {
            ErrorKind::FileTooLarge => {
                format!("{shown} is larger than {} KiB", max / 1024)
            }
            _ => format!("{shown} cannot be read: {e}"),
        })
    }
}

pub enum Scan {
    Help,
    Version,
    Args(Scanned),
}

pub struct Scanned {
    pub dir: Option<PathBuf>,
    /// The command and its arguments, in order.
    pub words: Vec<OsString>,
    pub flags: Flags,
}

/// `args` without the program name; `valued` take a value (`--dir` included), `switches` do not.
pub fn scan<I>(args: I, valued: &[&str], switches: &[&str]) -> Result<Scan, String>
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
        if text == "--" {
            words.extend(it.by_ref());
            break;
        }
        // `-` is standard input, and `-5 %` or `- a point` a text.
        let option =
            |t: &str| t.starts_with("--") || t[1..].starts_with(|c: char| c.is_ascii_alphabetic());
        if !text.starts_with('-') || !option(text) {
            words.push(arg);
            continue;
        }
        let (name, inline) = match text.split_once('=') {
            Some((n, v)) if n.starts_with("--") => (n.to_owned(), Some(OsString::from(v))),
            _ => (text.to_owned(), None),
        };
        match name.as_str() {
            "--help" | "-h" if inline.is_none() => return Ok(Scan::Help),
            "--version" | "-V" if inline.is_none() => return Ok(Scan::Version),
            n if valued.contains(&n) => {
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
            n if switches.contains(&n) && inline.is_none() => flags.push((name, None)),
            _ => {
                return Err(format!(
                    "unknown option {text} (a text that starts with - goes last, after --)"
                ))
            }
        }
    }
    Ok(Scan::Args(Scanned {
        dir,
        words,
        flags: Flags(flags),
    }))
}

/// Taken out by the command that accepts them; any left over is a usage error.
pub struct Flags(Vec<(String, Option<OsString>)>);

impl Flags {
    pub fn switch(&mut self, name: &str) -> bool {
        let before = self.0.len();
        self.0.retain(|(n, _)| n != name);
        before != self.0.len()
    }

    pub fn value(&mut self, name: &str) -> Result<Option<String>, String> {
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

    pub fn required(&mut self, name: &str, command: &str) -> Result<String, String> {
        self.value(name)?
            .ok_or_else(|| format!("{command} needs {name} <text>"))
    }

    pub fn done(self, command: &str) -> Result<(), String> {
        match self.0.first() {
            Some((n, _)) => Err(format!("{command} does not take {n}")),
            None => Ok(()),
        }
    }
}

pub fn positionals(command: &str, rest: &[OsString], want: usize) -> Result<(), String> {
    match rest.len().cmp(&want) {
        std::cmp::Ordering::Equal => Ok(()),
        std::cmp::Ordering::Less => Err(format!("{command} needs {want} argument(s)")),
        std::cmp::Ordering::Greater => Err(format!(
            "{command} takes {want} argument(s), not {}",
            rest.len()
        )),
    }
}

pub fn text(arg: &OsStr, what: &str) -> Result<String, String> {
    arg.to_str()
        .map(str::to_owned)
        .ok_or_else(|| format!("{what} must be UTF-8 text"))
}

pub fn input(arg: &OsStr) -> Input {
    if arg == "-" {
        Input::Stdin
    } else {
        Input::File(PathBuf::from(arg))
    }
}

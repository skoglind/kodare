//! `wait`: until the decision has an active answer, so an agent can wait for the user on purpose,
//! for example as a background task. Read-only. Looks at the folder's names, sizes and times, and
//! derives the decisions again only when those changed, or when a file has got too old to be one that is
//! still being written.

use std::path::Path;
use std::time::{Duration, Instant, SystemTime};

use kodare_core::decisions::status::{DecisionState, Inbox, Status};

use crate::folder::Ctx;
use crate::report::{self, TIMED_OUT};
use crate::show;

/// How often the folder is looked at.
pub const POLL: Duration = Duration::from_millis(500);
/// How long an invalid decision is waited on: Git may still be copying a file.
pub const INVALID_GRACE: Duration = Duration::from_secs(5);
/// How long an unreadable folder is waited on after a good first read.
pub const READ_GRACE: Duration = Duration::from_secs(5);
/// A week.
pub const TIMEOUT_MAX: Duration = Duration::from_secs(7 * 24 * 3600);

/// Whole seconds, or a number with `s`, `m` or `h`; `0` looks once.
pub fn parse_timeout(text: &str) -> Result<Duration, String> {
    let (digits, unit) = match text.char_indices().last() {
        Some((i, c @ ('s' | 'm' | 'h'))) => (&text[..i], c),
        _ => (text, 's'),
    };
    let bad = || {
        format!("--timeout {text}: give whole seconds, or a number with s, m or h (90, 15m, 2h)")
    };
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return Err(bad());
    }
    let n: u64 = digits.parse().map_err(|_| bad())?;
    let secs = match unit {
        'h' => n.checked_mul(3600),
        'm' => n.checked_mul(60),
        _ => Some(n),
    }
    .ok_or_else(bad)?;
    let d = Duration::from_secs(secs);
    if d > TIMEOUT_MAX {
        return Err(format!("--timeout {text}: at most a week (168h)"));
    }
    Ok(d)
}

/// What one look at the decision says.
#[derive(Debug, PartialEq, Eq)]
enum Seen {
    /// It has an active answer.
    Answered,
    Pending,
    Invalid,
    /// It cannot have an answer any more (closed while pending), or is gone: the refusal.
    Over(String),
}

fn seen(d: &DecisionState) -> Seen {
    if d.status != Status::Invalid && d.active_version.is_some() {
        return Seen::Answered;
    }
    match d.status {
        Status::Pending => Seen::Pending,
        Status::Invalid => Seen::Invalid,
        Status::Withdrawn => Seen::Over(format!(
            "{} was withdrawn without an answer; there is nothing to wait for",
            d.id
        )),
        Status::Superseded if d.superseded_by.is_empty() => Seen::Over(format!(
            "{} was superseded without an answer; there is nothing to wait for",
            d.id
        )),
        Status::Superseded => Seen::Over(format!(
            "{} was superseded by {} without an answer; wait for that decision instead",
            d.id,
            d.superseded_by.join(", ")
        )),
        Status::Answered => Seen::Answered,
    }
}

/// Or in the archive; `Over` when neither has it.
fn look(ctx: &Ctx, inbox: &Inbox, id: &str) -> Result<Seen, String> {
    if let Some(d) = inbox.decision(id).filter(|d| d.file.is_some()) {
        return Ok(seen(d));
    }
    if inbox.archived.iter().any(|a| a == id) {
        let all = ctx.derive_all()?;
        if let Some(d) = all.decision(id) {
            return Ok(seen(d));
        }
    }
    Ok(Seen::Over(ctx.no_decision(inbox, id)))
}

/// Name, size, change time and inode, sorted: a cheap sign that something changed. None when the
/// folder cannot be listed.
fn fingerprint(dir: &Path) -> Option<Vec<(std::ffi::OsString, u64, SystemTime, u64)>> {
    let mut out = Vec::new();
    for entry in std::fs::read_dir(dir).ok()? {
        let entry = entry.ok()?;
        let Ok(m) = entry.metadata() else { continue };
        out.push((
            entry.file_name(),
            m.len(),
            m.modified().unwrap_or(SystemTime::UNIX_EPOCH),
            kodare_core::platform::os::identity(&entry.path()).map_or(0, |(_, ino)| ino),
        ));
    }
    out.sort();
    Some(out)
}

pub fn run(ctx: &Ctx, id: &str, timeout: Option<Duration>, json: bool) -> u8 {
    let start = Instant::now();
    let mut last = None;
    let mut first = true;
    let mut announced = false;
    let mut invalid_since: Option<Instant> = None;
    let mut unreadable_since: Option<Instant> = None;
    let mut recheck: Option<Instant> = None;
    loop {
        let print = fingerprint(ctx.decisions());
        // Also on every look while the decision is invalid or the folder unreadable.
        let changed = print.is_none()
            || print != last
            || invalid_since.is_some()
            || unreadable_since.is_some()
            || recheck.is_some_and(|at| at <= Instant::now());
        if first || changed {
            let found = ctx.derive().and_then(|inbox| {
                let after = inbox.recheck_after_ms.map(Duration::from_millis);
                recheck = after.map(|after| Instant::now() + after);
                look(ctx, &inbox, id)
            });
            match found {
                Err(why) => {
                    if first {
                        return report::refuse(&why);
                    }
                    let since = *unreadable_since.get_or_insert_with(Instant::now);
                    if since.elapsed() >= READ_GRACE {
                        return report::refuse(&why);
                    }
                }
                Ok(Seen::Answered) => return show::run(ctx, id, json),
                Ok(Seen::Over(why)) => return report::refuse(&why),
                Ok(Seen::Invalid) => {
                    unreadable_since = None;
                    let since = *invalid_since.get_or_insert_with(Instant::now);
                    if since.elapsed() >= INVALID_GRACE {
                        return report::refuse(&format!(
                            "{id} is invalid (run kodare-decision validate, or show {id} for why); there is no \
                             answer to wait for"
                        ));
                    }
                }
                Ok(Seen::Pending) => {
                    unreadable_since = None;
                    invalid_since = None;
                    if !announced && timeout != Some(Duration::ZERO) {
                        announced = true;
                        let until = match timeout {
                            Some(t) => format!(" (at most {} s)", t.as_secs()),
                            None => String::new(),
                        };
                        eprintln!(
                            "kodare-decision: waiting for the user to answer {id} in Kodare{until}"
                        );
                    }
                }
            }
            first = false;
            last = print;
        }
        let left = match timeout {
            Some(t) => match t.checked_sub(start.elapsed()) {
                Some(left) if !left.is_zero() => Some(left),
                _ => {
                    let state = if invalid_since.is_some() {
                        "invalid"
                    } else {
                        "not answered"
                    };
                    eprintln!(
                        "kodare-decision: {id} is still {state} after {} s",
                        t.as_secs()
                    );
                    return TIMED_OUT;
                }
            },
            None => None,
        };
        std::thread::sleep(left.map_or(POLL, |l| l.min(POLL)));
    }
}

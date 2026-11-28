//! `list [--pending] [--json]`: the folder's derived state (T-M6-02), the auto level first. Exit 1 when any file is
//! invalid (an orphan included) — also with `--pending`, which lists only the pending decisions.

use kodare_core::decisions::model::Priority;
use kodare_core::decisions::status::{
    DecisionState, FileStatus, Inbox, ProposalStatus, Status, Was,
};

use crate::folder::Ctx;
use crate::report::{self, is_bad, OK, PROBLEMS};

pub fn run(ctx: &Ctx, pending: bool, json: bool) -> u8 {
    let inbox = match ctx.derive() {
        Ok(i) => i,
        Err(why) => return report::refuse(&why),
    };
    let auto = ctx.auto();
    let bad = inbox.files.iter().any(is_bad);
    if json {
        let mut value = serde_json::to_value(&inbox).unwrap_or_default();
        if let Some(map) = value.as_object_mut() {
            if pending {
                map.remove("history");
            }
            map.insert(
                "decisionsFolder".into(),
                ctx.decisions().display().to_string().into(),
            );
            map.insert(
                "decisionsFolderFrom".into(),
                ctx.location.source.describe().into(),
            );
            map.insert("auto".into(), auto.json());
            map.insert("invalidFiles".into(), bad.into());
        }
        println!(
            "{}",
            serde_json::to_string_pretty(&value).unwrap_or_default()
        );
    } else {
        println!(
            "decisions: {} ({})",
            ctx.decisions().display(),
            ctx.location.source.describe()
        );
        println!("{}", auto.line());
        print!("{}", text(&inbox, pending));
    }
    if bad {
        PROBLEMS
    } else {
        OK
    }
}

/// The text after the auto line.
pub fn text(inbox: &Inbox, pending: bool) -> String {
    let mut out = String::new();
    let decisions: Vec<&DecisionState> = if pending {
        inbox.pending.iter().collect()
    } else {
        inbox.decisions().collect()
    };
    if decisions.is_empty() {
        out.push_str(if pending {
            "no pending decisions\n"
        } else {
            "no decisions\n"
        });
    }
    for d in decisions {
        out.push_str(&line(d));
        out.push('\n');
    }
    let bad: Vec<_> = inbox.files.iter().filter(|f| is_bad(f)).collect();
    let incomplete: Vec<_> = inbox
        .files
        .iter()
        .filter(|f| f.status == FileStatus::Incomplete)
        .collect();
    if !bad.is_empty() {
        out.push_str("invalid files (details: kodare-decision validate):\n");
        for f in bad {
            let first = report::file_lines(&f.name, f)
                .into_iter()
                .next()
                .unwrap_or_default();
            let more = f.problems.len() + f.reasons.len();
            let more = if more > 1 {
                format!("  (+{} more)", more - 1)
            } else {
                String::new()
            };
            out.push_str(&format!("  {first}{more}\n"));
        }
    }
    for f in incomplete {
        out.push_str(&format!(
            "  {}: incomplete (being written; list again)\n",
            f.name
        ));
    }
    out
}

fn status_word(s: Status) -> &'static str {
    match s {
        Status::Pending => "pending",
        Status::Answered => "answered",
        Status::Superseded => "superseded",
        Status::Withdrawn => "withdrawn",
        Status::Invalid => "invalid",
    }
}

/// `DEC-000012  pending     blocking  "Title"  blocks: T-12, T-13  2 required open`
pub fn line(d: &DecisionState) -> String {
    let priority = match d.priority {
        Some(Priority::Blocking) => "blocking",
        Some(Priority::Normal) => "normal",
        None => "-",
    };
    let title = d
        .title
        .as_deref()
        .map_or_else(|| "-".to_owned(), |t| format!("{t:?}"));
    let mut out = format!(
        "{}  {:<10}  {:<8}  {title}",
        d.id,
        status_word(d.status),
        priority
    );
    let mut add = |s: String| {
        out.push_str("  ");
        out.push_str(&s);
    };
    if !d.blocked_tasks.is_empty() {
        add(format!("blocks: {}", d.blocked_tasks.join(", ")));
    }
    match d.status {
        Status::Pending => {
            if let Some(n) = d.unanswered_required {
                add(format!("{n} required open"));
            }
            if d.requires_human {
                add("requires human".into());
            }
            if let Some(p) = &d.proposal {
                match p.state {
                    ProposalStatus::Open => add("Claude proposes an answer".into()),
                    ProposalStatus::Invalid => add("invalid proposal".into()),
                    _ => {}
                }
            }
            if d.edited_after_seen {
                add("edited after first seen".into());
            }
        }
        Status::Answered => {
            if let Some(v) = d.active_version {
                add(format!("answer v{v}"));
            }
        }
        Status::Superseded | Status::Withdrawn => {
            if !d.superseded_by.is_empty() {
                add(format!("by {}", d.superseded_by.join(", ")));
            }
            match (d.was, d.active_version) {
                (Some(Was::Answered), Some(v)) => add(format!("(was answered, v{v})")),
                (Some(Was::Answered), None) => add("(was answered)".into()),
                (Some(Was::Pending), _) => add("(was pending)".into()),
                (None, _) => {}
            }
        }
        Status::Invalid => {
            let reasons: Vec<String> = d
                .reasons
                .iter()
                .map(|r| format!("{} ({})", reason_code(r.code), r.files.join(", ")))
                .collect();
            if !reasons.is_empty() {
                add(format!("reason: {}", reasons.join("; ")));
            }
        }
    }
    out
}

pub fn reason_code(c: kodare_core::decisions::status::ReasonCode) -> &'static str {
    use kodare_core::decisions::status::ReasonCode as R;
    match c {
        R::DecisionFile => "decision_file",
        R::DuplicateId => "duplicate_id",
        R::NoDecision => "no_decision",
        R::InvalidAnswer => "invalid_answer",
        R::OrphanVersions => "orphan_versions",
        R::DecisionEdited => "decision_edited",
    }
}

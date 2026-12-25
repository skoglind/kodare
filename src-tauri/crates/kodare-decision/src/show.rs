//! `show`: one decision with its answers. `answered_by` is printed as the file states it, a claim;
//! the provenance is what this machine recorded.

use std::fmt::Write as _;

use kodare_core::activity::Provenance;
use kodare_core::decisions::model::{Decision, Priority, Question, QuestionAnswer, QuestionKind};
use kodare_core::decisions::status::{AnswerState, DecisionState, ProposalStatus, VersionStatus};

use crate::folder::Ctx;
use crate::list;
use crate::provenance::{self, Records};
use crate::report::{self, OK};

pub fn run(ctx: &Ctx, id: &str, json: bool) -> u8 {
    let inbox = match ctx.derive() {
        Ok(i) => i,
        Err(why) => return report::refuse(&why),
    };
    // Read from the archive, with the folder for its references.
    let inbox = if inbox.decision(id).is_none() && inbox.archived.iter().any(|a| a == id) {
        match ctx.derive_all() {
            Ok(i) => i,
            Err(why) => return report::refuse(&why),
        }
    } else {
        inbox
    };
    let Some(d) = inbox.decision(id) else {
        return report::refuse(&ctx.no_decision(&inbox, id));
    };
    let records = ctx.records(&ctx.project());
    if json {
        let mut decision = serde_json::to_value(d).unwrap_or_default();
        records.annotate(&mut decision, d);
        let value = serde_json::json!({
            "decisionsFolder": ctx.decisions().display().to_string(),
            "provenanceNote": records.note,
            "decision": decision,
        });
        // No raw control character reaches the terminal.
        println!("{}", report::json_text(&value));
    } else {
        print!("{}", report::printable(&text(d, &records)));
    }
    OK
}

fn indent(text: &str, by: &str) -> String {
    let mut out = String::new();
    for l in text.trim_end_matches('\n').split('\n') {
        if l.is_empty() {
            out.push('\n');
        } else {
            let _ = writeln!(out, "{by}{l}");
        }
    }
    out
}

pub fn text(d: &DecisionState, records: &Records) -> String {
    let mut o = String::new();
    let _ = writeln!(o, "{}", list::line(d, records));
    if let Some(file) = &d.file {
        let _ = writeln!(o, "file: {file}");
    }
    if d.archived {
        let _ = writeln!(
            o,
            "archived: in decisions/archive/ (read-only; to reconsider it, create a new decision with supersedes)"
        );
    }
    if d.edited_after_seen {
        let _ = writeln!(
            o,
            "warning: the decision file changed after Kodare first saw it ({})",
            d.first_seen.as_deref().unwrap_or("time unknown")
        );
    }
    for r in &d.reasons {
        let _ = writeln!(
            o,
            "invalid: {} ({})",
            list::reason_code(r.code),
            r.files.join(", ")
        );
    }
    for w in &d.warnings {
        let code = serde_json::to_value(w.code)
            .ok()
            .and_then(|v| v.as_str().map(str::to_owned))
            .unwrap_or_default();
        let _ = writeln!(o, "warning: {code}: {} does not exist", w.id);
    }
    if let Some(dec) = &d.decision {
        decision(&mut o, dec);
    }
    for (what, ids) in [
        ("superseded by", &d.superseded_by),
        ("referenced by", &d.referenced_by),
    ] {
        if !ids.is_empty() {
            let _ = writeln!(o, "{what}: {}", ids.join(", "));
        }
    }
    answers(&mut o, d, records);
    if let Some(p) = &d.proposal {
        let state = match p.state {
            ProposalStatus::Open => {
                "open — the agent proposes this; not an answer until Kodare writes the answer file"
            }
            ProposalStatus::Accepted => "accepted",
            ProposalStatus::NotUsed => "not used",
            ProposalStatus::Invalid => "invalid",
        };
        let _ = writeln!(o, "\nproposal ({}): {state}", p.file);
        if let Some(prop) = &p.proposal {
            let _ = writeln!(o, "  proposed_at: {}", prop.proposed_at);
            entries(&mut o, d.decision.as_ref(), &prop.answers);
            if let Some(r) = &prop.rationale {
                let _ = writeln!(o, "  rationale:");
                o.push_str(&indent(r, "    "));
            }
        }
        for problem in &p.problems {
            let _ = writeln!(o, "  {}", report::problem_line(&p.file, problem));
        }
    }
    if let Some(u) = &d.used {
        let state = match (u.current, u.answer_version, &u.used) {
            (true, Some(v), _) => format!("current (answer v{v})"),
            (false, Some(v), _) => format!(
                "names answer v{v}, which is no longer the active one: act on the active answer"
            ),
            (false, None, Some(_)) => "names no answer version of this decision".to_owned(),
            _ => "invalid".to_owned(),
        };
        let _ = writeln!(o, "\nused ({}): {state}", u.file);
        if let Some(m) = &u.used {
            let _ = writeln!(o, "  used_at: {}", m.used_at);
            if let Some(n) = &m.note {
                let _ = writeln!(o, "  note:");
                o.push_str(&indent(n, "    "));
            }
        }
        for problem in &u.problems {
            let _ = writeln!(o, "  {}", report::problem_line(&u.file, problem));
        }
    }
    if let Some(c) = &d.closure {
        let applied = if c.applied {
            "applied"
        } else {
            "invalid, no effect"
        };
        let _ = writeln!(o, "\nclosure ({}): {applied}", c.file);
        if let Some(cl) = &c.closure {
            let status = match cl.status {
                kodare_core::decisions::model::ClosureStatus::Withdrawn => "withdrawn",
                kodare_core::decisions::model::ClosureStatus::Superseded => "superseded",
            };
            let _ = writeln!(o, "  {status} at {}", cl.closed_at);
            if let Some(by) = &cl.superseded_by {
                let _ = writeln!(o, "  superseded_by: {by}");
            }
            if let Some(r) = &cl.reason {
                let _ = writeln!(o, "  reason:");
                o.push_str(&indent(r, "    "));
            }
        }
    }
    o
}

fn decision(o: &mut String, d: &Decision) {
    let priority = match d.priority {
        Priority::Blocking => "blocking",
        Priority::Normal => "normal",
    };
    let category = serde_json::to_value(d.category)
        .ok()
        .and_then(|v| v.as_str().map(str::to_owned))
        .unwrap_or_default();
    let _ = writeln!(o, "\ntitle: {}", d.title);
    let _ = writeln!(o, "category: {category}");
    let _ = writeln!(o, "priority: {priority}");
    if !d.blocking.is_empty() {
        let _ = writeln!(o, "blocking: {}", d.blocking.join(", "));
    }
    let _ = writeln!(o, "created_at: {}", d.created_at);
    if d.requires_human {
        let _ = writeln!(o, "requires_human: true");
    }
    for (what, ids) in [("supersedes", &d.supersedes), ("related", &d.related)] {
        if !ids.is_empty() {
            let _ = writeln!(o, "{what}: {}", ids.join(", "));
        }
    }
    let c = &d.context;
    let _ = writeln!(o, "\ncontext:");
    let _ = writeln!(o, "  description:");
    o.push_str(&indent(&c.description, "    "));
    let _ = writeln!(o, "  why_human_input:");
    o.push_str(&indent(&c.why_human_input, "    "));
    let _ = writeln!(o, "  impact:");
    o.push_str(&indent(&c.impact, "    "));
    if let Some(a) = &c.alternatives {
        let _ = writeln!(o, "  alternatives:");
        o.push_str(&indent(a, "    "));
    }
    if let Some(t) = &c.task_id {
        let _ = writeln!(o, "  task_id: {t}");
    }
    for f in &c.files {
        let line = f.line.map(|l| format!(":{l}")).unwrap_or_default();
        let note = f
            .note
            .as_deref()
            .map(|n| format!(" — {n}"))
            .unwrap_or_default();
        let _ = writeln!(o, "  file: {}{line}{note}", f.path);
    }
    let _ = writeln!(o, "\nquestions:");
    for (i, q) in d.questions.iter().enumerate() {
        question(o, d, i + 1, q);
    }
}

fn question(o: &mut String, d: &Decision, n: usize, q: &Question) {
    let mut traits = vec![q.kind.type_name().to_owned()];
    traits.push(if q.required { "required" } else { "optional" }.to_owned());
    match &q.kind {
        QuestionKind::Multiple {
            min_select,
            max_select,
            ..
        } => traits.push(format!("pick {min_select}..{max_select}")),
        QuestionKind::Text {
            multiline,
            max_length,
            ..
        } => {
            traits.push(if *multiline { "multiline" } else { "one line" }.to_owned());
            traits.push(format!("max {max_length} characters"));
        }
        _ => {}
    }
    if q.kind.allow_other() {
        traits.push("other allowed".into());
    }
    let _ = writeln!(o, "  {n}. {} [{}] ({})", q.header, q.id, traits.join(", "));
    o.push_str(&indent(&q.prompt, "     "));
    for opt in q.kind.options() {
        let _ = writeln!(o, "     - {}: {}", opt.id, opt.label);
        if let Some(desc) = &opt.description {
            o.push_str(&indent(desc, "         "));
        }
        if let Some(p) = &opt.preview {
            let kind = match p.kind {
                kodare_core::decisions::model::PreviewKind::Code => {
                    format!(
                        "code{}",
                        p.language
                            .as_deref()
                            .map(|l| format!(" ({l})"))
                            .unwrap_or_default()
                    )
                }
                kodare_core::decisions::model::PreviewKind::Markdown => "markdown".into(),
            };
            let _ = writeln!(o, "         preview, {kind}:");
            o.push_str(&indent(&p.content, "           "));
        }
    }
    if let QuestionKind::Text {
        placeholder: Some(p),
        ..
    } = &q.kind
    {
        let _ = writeln!(o, "     placeholder: {p}");
    }
    for r in d.recommendation.iter().filter(|r| r.question_id == q.id) {
        let what = match (&r.option_ids, &r.text) {
            (Some(ids), _) => ids.join(", "),
            (None, Some(t)) => format!("{t:?}"),
            (None, None) => String::new(),
        };
        let _ = writeln!(o, "     The agent's recommendation (not an answer): {what}");
        o.push_str(&indent(&r.rationale, "       "));
    }
}

/// With option labels when the decision is known.
fn entries(o: &mut String, d: Option<&Decision>, list: &[QuestionAnswer]) {
    for qa in list {
        let q = d.and_then(|d| d.question(&qa.question_id));
        let mut parts = Vec::new();
        if let Some(ids) = &qa.option_ids {
            let named: Vec<String> = ids
                .iter()
                .map(
                    |id| match q.and_then(|q| q.kind.options().iter().find(|opt| &opt.id == id)) {
                        Some(opt) => format!("{id} ({})", opt.label),
                        None => id.clone(),
                    },
                )
                .collect();
            parts.push(named.join(", "));
        }
        if let Some(t) = &qa.other_text {
            parts.push(format!("other: {t:?}"));
        }
        if let Some(t) = &qa.text {
            parts.push(format!("{t:?}"));
        }
        let _ = writeln!(o, "  {}: {}", qa.question_id, parts.join("; "));
        if let Some(c) = &qa.comment {
            let _ = writeln!(o, "    comment: {c:?}");
        }
    }
}

fn version_line(a: &AnswerState, provenance: Provenance) -> String {
    let state = match a.state {
        VersionStatus::Active => "active",
        VersionStatus::Replaced => "replaced",
        VersionStatus::Invalid => "invalid",
    };
    let by = a
        .answered_by
        .map(|b| format!(", answered_by: {}", b.as_str()))
        .unwrap_or_default();
    let at = a
        .answered_at
        .as_deref()
        .map(|t| format!(", at {t}"))
        .unwrap_or_default();
    format!(
        "version {} ({}): {state}{by}{at}; {}",
        a.version,
        a.file,
        provenance::text(provenance)
    )
}

fn answers(o: &mut String, d: &DecisionState, records: &Records) {
    if d.answers.is_empty() {
        return;
    }
    let mut ordered: Vec<&AnswerState> = d
        .answers
        .iter()
        .filter(|a| a.state == VersionStatus::Active)
        .collect();
    let mut rest: Vec<&AnswerState> = d
        .answers
        .iter()
        .filter(|a| a.state != VersionStatus::Active)
        .collect();
    rest.sort_by_key(|a| std::cmp::Reverse(a.version));
    ordered.extend(rest);
    let _ = writeln!(o, "\nanswers (follow the active version):");
    if let Some(l) = records.line() {
        let _ = writeln!(o, "{l}");
    }
    if records.active(d) == Some(Provenance::External) {
        let _ = writeln!(
            o,
            "the active answer is external: {}",
            provenance::EXTERNAL_WHY
        );
    }
    if records.active(d) == Some(Provenance::Chat) {
        let _ = writeln!(
            o,
            "the active answer is the user's, given in the chat: act on it as on one given in Kodare"
        );
    }
    for a in ordered {
        let _ = writeln!(o, "{}", version_line(a, records.of(a)));
        if let Some(ans) = &a.answer {
            entries(o, d.decision.as_ref(), &ans.answers);
            if let Some(n) = &ans.note {
                let _ = writeln!(o, "  note:");
                o.push_str(&indent(n, "    "));
            }
            if let Some(s) = &ans.x_said_in_chat {
                let _ = writeln!(o, "  said in the chat:");
                o.push_str(&indent(s, "    "));
            }
        }
        for p in &a.problems {
            let _ = writeln!(o, "  {}", report::problem_line(&a.file, p));
        }
        for r in &a.reasons {
            let (code, text) = report::reason(*r);
            let _ = writeln!(o, "  {}: {code}: {text}", a.file);
        }
    }
}

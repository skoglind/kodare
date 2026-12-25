//! The one validator of decision-protocol files: every problem is reported, with a stable [`Code`]
//! at its place ([`crate::records::check`]). The published JSON Schemas say the same, as far as a
//! schema can: change them with it.

use std::collections::HashSet;

use serde::Serialize;

use super::model::{
    is_decision_id, Answer, AnsweredBy, Category, Closure, ClosureStatus, Context, Decision,
    FileKind, FileLink, FileName, Preview, PreviewKind, Priority, Proposal, Question,
    QuestionAnswer, QuestionKind, QuestionOption, Recommendation, UsedMark,
};
use crate::records::check::{
    control_char, formatted, index, join, list, parse, shorten, Code, Cx, Format, Limit, Obj,
    Problem, TIME,
};
use crate::records::yaml::{Node, Pos, Value};

/// In characters.
pub const MAX_TITLE: usize = 200;
/// In characters.
pub const MAX_HEADER: usize = 16;
/// `label`, `prompt`, `placeholder`, `file.note`, in characters.
pub const MAX_SHORT: usize = 1000;
/// Every other text field, in UTF-8 bytes.
pub const MAX_TEXT_BYTES: usize = 16 * 1024;
/// `preview.content`, in UTF-8 bytes.
pub const MAX_PREVIEW_BYTES: usize = 32 * 1024;
pub const MAX_QUESTIONS: usize = 20;
pub const MAX_OPTIONS: usize = 20;
/// Entries in `blocking`, `related`, `supersedes`, `context.files`.
pub const MAX_LIST: usize = 50;
/// The largest `max_length` of a text question, in characters; also its default.
pub const MAX_TEXT_LENGTH: u32 = 16384;
/// `countdown_seconds` of an accepted proposal.
pub const COUNTDOWN_SECONDS: (i64, i64) = (3, 120);
pub const MAX_ANSWER_VERSION: i64 = 9999;

const TITLE: Limit = Limit::Chars(MAX_TITLE);
const HEADER: Limit = Limit::Chars(MAX_HEADER);
const SHORT: Limit = Limit::Chars(MAX_SHORT);
const TEXT: Limit = Limit::Bytes(MAX_TEXT_BYTES);
const PREVIEW: Limit = Limit::Bytes(MAX_PREVIEW_BYTES);
/// Of an answer or a recommendation.
const ANSWER_TEXT: Limit = Limit::Chars(MAX_TEXT_LENGTH as usize);

const DECISION_ID: Format = Format {
    ok: is_decision_id,
    code: Code::BadId,
    what: "a decision ID DEC-NNNNNN",
};
const IDENTIFIER: Format = Format {
    ok: is_identifier,
    code: Code::BadIdentifier,
    what: "an ID of a-z, 0-9 and _, starting with a letter, at most 64 characters",
};
const TASK_ID: Format = Format {
    ok: is_task_id,
    code: Code::BadTaskId,
    what: "a task ID of letters, digits, '.', '_' and '-', at most 64 characters",
};
const HASH: Format = Format {
    ok: is_hash,
    code: Code::BadHash,
    what: "a SHA-256 of 64 lowercase hex digits",
};
const PATH: Format = Format {
    ok: |s| is_project_path(s) && !control_char(s) && s.len() <= MAX_TEXT_BYTES,
    code: Code::BadPath,
    what: "a relative path below the project root without '.' or '..' components",
};
const LANGUAGE: Format = Format {
    ok: is_language,
    code: Code::BadLanguage,
    what: "a language name of a-z, 0-9, _, +, # and -, at most 32 characters",
};

fn is_identifier(s: &str) -> bool {
    let b = s.as_bytes();
    !b.is_empty()
        && b.len() <= 64
        && b[0].is_ascii_lowercase()
        && b.iter()
            .all(|&c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_')
}

fn is_task_id(s: &str) -> bool {
    let b = s.as_bytes();
    !b.is_empty()
        && b.len() <= 64
        && b[0].is_ascii_alphanumeric()
        && b.iter()
            .all(|&c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'-'))
}

fn is_hash(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

fn is_language(s: &str) -> bool {
    (1..=32).contains(&s.len())
        && s.bytes().all(|c| {
            c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, b'_' | b'+' | b'#' | b'-')
        })
}

/// A `context.files` path: relative, `/`-separated, no empty, `.` or `..` component, no NUL.
fn is_project_path(s: &str) -> bool {
    !s.is_empty()
        && !s.contains('\0')
        && s.split('/').all(|c| !c.is_empty() && c != "." && c != "..")
}

fn to_u32(n: i64) -> u32 {
    u32::try_from(n.max(0)).unwrap_or(u32::MAX)
}

/// Without duplicates.
fn id_list(
    cx: &mut Cx,
    node: &Node,
    path: &str,
    max: usize,
    f: Format,
    what: &str,
) -> Option<Vec<String>> {
    let items = list(cx, node, path, 0, max, what)?;
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for (i, item) in items.iter().enumerate() {
        let p = index(path, i);
        if let Some(s) = formatted(cx, item, &p, f) {
            if !seen.insert(s.clone()) {
                cx.at(
                    Code::Duplicate,
                    &p,
                    item,
                    format!("\"{}\" is listed twice", shorten(&s)),
                );
            }
            out.push(s);
        }
    }
    Some(out)
}

/// `ids`: path, node, id. Reports the second and later entry of each ID.
fn duplicate_ids(cx: &mut Cx, ids: &[(String, &Node, String)], what: &str) {
    let mut seen = HashSet::new();
    for (path, node, id) in ids {
        if !seen.insert(id.as_str()) {
            cx.at(
                Code::DuplicateId,
                path,
                node,
                format!("two {what} have the ID \"{id}\""),
            );
        }
    }
}

/// When it names a file of `want`; else a `bad_file_name` problem.
fn name_id(
    cx: &mut Cx,
    name: &str,
    want: fn(&FileKind) -> bool,
    what: &str,
) -> Option<(String, FileKind)> {
    match FileName::parse(name) {
        FileName::Protocol { id, kind } if want(&kind) => Some((id, kind)),
        _ => {
            cx.push(
                Code::BadFileName,
                "",
                None,
                format!("\"{}\" is not the name of {what}", shorten(name)),
            );
            None
        }
    }
}

/// `name`: the bare file name.
pub fn validate_decision(name: &str, bytes: &[u8]) -> Result<Decision, Vec<Problem>> {
    let root = parse(bytes)?;
    let mut cx = Cx::default();
    let stem = name_id(
        &mut cx,
        name,
        |k| *k == FileKind::Decision,
        "a decision file (DEC-NNNNNN.decision.yaml)",
    )
    .map(|(id, _)| id);
    let decision = decision(&mut cx, &root, stem.as_deref());
    cx.finish(decision)
}

const DECISION_FIELDS: &[&str] = &[
    "schema_version",
    "id",
    "created_at",
    "title",
    "category",
    "priority",
    "blocking",
    "context",
    "questions",
    "recommendation",
    "supersedes",
    "related",
    "requires_human",
];

fn decision(cx: &mut Cx, root: &Node, stem: Option<&str>) -> Option<Decision> {
    let (o, schema_version) = Obj::file(cx, root, DECISION_FIELDS).ok()?;
    let id = o.req_fmt(cx, "id", DECISION_ID);
    if let (Some(id), Some(stem), Some(node)) = (&id, stem, o.get("id")) {
        if id != stem && is_decision_id(id) {
            cx.at(
                Code::IdMismatch,
                "id",
                node,
                format!("the id {id} differs from the file name's {stem}"),
            );
        }
    }
    let created_at = o.req_fmt(cx, "created_at", TIME);
    let title = o.req_text(cx, "title", TITLE);
    let category = o.req_enum(cx, "category", &Category::ALL);
    let priority = o.req_enum(
        cx,
        "priority",
        &[
            ("blocking", Priority::Blocking),
            ("normal", Priority::Normal),
        ],
    );
    let blocking = o
        .req(cx, "blocking")
        .and_then(|n| id_list(cx, n, "blocking", MAX_LIST, TASK_ID, "tasks"));
    if let (Some(priority), Some(blocking)) = (priority, &blocking) {
        let node = o.get("priority").unwrap_or(root);
        match priority {
            Priority::Blocking if blocking.is_empty() => cx.at(
                Code::PriorityMismatch,
                "priority",
                node,
                "priority: blocking needs the waiting tasks in blocking",
            ),
            Priority::Normal if !blocking.is_empty() => cx.at(
                Code::PriorityMismatch,
                "priority",
                node,
                "priority: normal blocks no task; use blocking: [] or priority: blocking",
            ),
            _ => {}
        }
    }
    let context = o.req(cx, "context").and_then(|n| context(cx, n));
    let questions = o.req(cx, "questions").and_then(|n| questions(cx, n));
    let recommendation = match (o.get("recommendation"), &questions) {
        (None, _) => Some(Vec::new()),
        (Some(n), qs) => recommendations(cx, n, qs.as_deref()),
    };
    let refs = |cx: &mut Cx, key: &str| -> Option<Vec<String>> {
        let Some(node) = o.get(key) else {
            return Some(Vec::new());
        };
        let ids = id_list(cx, node, key, MAX_LIST, DECISION_ID, "decisions")?;
        if let (Some(own), Value::Seq(items)) = (&id, &node.value) {
            for (i, (other, item)) in ids.iter().zip(items).enumerate() {
                if other == own {
                    cx.at(
                        Code::SelfReference,
                        &index(key, i),
                        item,
                        format!("{key} names the decision itself"),
                    );
                }
            }
        }
        Some(ids)
    };
    let supersedes = refs(cx, "supersedes");
    let related = refs(cx, "related");
    let requires_human = o.opt_bool(cx, "requires_human");
    Some(Decision {
        schema_version: schema_version?,
        id: id?,
        created_at: created_at?,
        title: title?,
        category: category?,
        priority: priority?,
        blocking: blocking?,
        context: context?,
        questions: questions?,
        recommendation: recommendation?,
        supersedes: supersedes?,
        related: related?,
        requires_human: requires_human.unwrap_or(false),
    })
}

fn context(cx: &mut Cx, node: &Node) -> Option<Context> {
    let o = Obj::new(
        cx,
        node,
        "context",
        &[
            "description",
            "why_human_input",
            "impact",
            "task_id",
            "alternatives",
            "files",
        ],
    )?;
    let description = o.req_text(cx, "description", TEXT);
    let why_human_input = o.req_text(cx, "why_human_input", TEXT);
    let impact = o.req_text(cx, "impact", TEXT);
    let task_id = o.opt_fmt(cx, "task_id", TASK_ID);
    let alternatives = o.opt_text(cx, "alternatives", TEXT);
    let files = match o.get("files") {
        None => Some(Vec::new()),
        Some(n) => list(cx, n, "context.files", 0, MAX_LIST, "files").map(|items| {
            items
                .iter()
                .enumerate()
                .filter_map(|(i, item)| file_link(cx, item, &index("context.files", i)))
                .collect()
        }),
    };
    Some(Context {
        description: description?,
        why_human_input: why_human_input?,
        impact: impact?,
        task_id,
        alternatives,
        files: files?,
    })
}

fn file_link(cx: &mut Cx, node: &Node, path: &str) -> Option<FileLink> {
    let o = Obj::new(cx, node, path, &["path", "line", "note"])?;
    let p = o.req_fmt(cx, "path", PATH);
    let line = o.opt_int(cx, "line", 1, i64::from(u32::MAX)).map(to_u32);
    let note = o.opt_text(cx, "note", SHORT);
    Some(FileLink {
        path: p?,
        line,
        note,
    })
}

fn questions(cx: &mut Cx, node: &Node) -> Option<Vec<Question>> {
    let items = list(cx, node, "questions", 1, MAX_QUESTIONS, "questions")?;
    unique_items(cx, items, "questions", "questions", question)
}

/// Reports repeated `id`s as `what`; returns the items only when all of them parsed.
fn unique_items<T>(
    cx: &mut Cx,
    items: &[Node],
    base: &str,
    what: &str,
    parse: fn(&mut Cx, &Node, &str) -> Option<T>,
) -> Option<Vec<T>> {
    let mut ids = Vec::new();
    let mut out = Vec::new();
    let mut complete = true;
    for (i, item) in items.iter().enumerate() {
        let path = index(base, i);
        if let Some(
            n @ Node {
                value: Value::Str(id),
                ..
            },
        ) = field(item, "id")
        {
            ids.push((join(&path, "id"), n, id.clone()));
        }
        match parse(cx, item, &path) {
            Some(v) => out.push(v),
            None => complete = false,
        }
    }
    duplicate_ids(cx, &ids, what);
    complete.then_some(out)
}

const QUESTION_FIELDS: &[&str] = &[
    "id",
    "header",
    "prompt",
    "type",
    "required",
    "options",
    "allow_other",
    "min_select",
    "max_select",
    "multiline",
    "max_length",
    "placeholder",
];

#[derive(Clone, Copy, PartialEq, Eq)]
enum QType {
    Single,
    Multiple,
    YesNo,
    Text,
}

fn question(cx: &mut Cx, node: &Node, path: &str) -> Option<Question> {
    let o = Obj::new(cx, node, path, QUESTION_FIELDS)?;
    let id = o.req_fmt(cx, "id", IDENTIFIER);
    let header = o.req_text(cx, "header", HEADER);
    let prompt = o.req_text(cx, "prompt", SHORT);
    let required = o.opt_bool(cx, "required").unwrap_or(true);
    let qtype = o.req_enum(
        cx,
        "type",
        &[
            ("single", QType::Single),
            ("multiple", QType::Multiple),
            ("yes_no", QType::YesNo),
            ("text", QType::Text),
        ],
    );
    let kind = match qtype? {
        QType::Text => {
            for key in ["options", "allow_other", "min_select", "max_select"] {
                o.not_allowed(cx, key, "on a text question");
            }
            let multiline = o.opt_bool(cx, "multiline").unwrap_or(false);
            let max_length = o
                .opt_int(cx, "max_length", 1, i64::from(MAX_TEXT_LENGTH))
                .map_or(MAX_TEXT_LENGTH, to_u32);
            let placeholder = o.opt_text(cx, "placeholder", SHORT);
            QuestionKind::Text {
                multiline,
                max_length,
                placeholder,
            }
        }
        t => {
            for key in ["multiline", "max_length", "placeholder"] {
                o.not_allowed(cx, key, "on a choice question");
            }
            if t != QType::Multiple {
                for key in ["min_select", "max_select"] {
                    o.not_allowed(cx, key, "on a single or yes_no question");
                }
            }
            let allow_other = o.opt_bool(cx, "allow_other").unwrap_or(t != QType::YesNo);
            let options = if t == QType::YesNo {
                yes_no_options(cx, &o)?
            } else {
                let n = o.req(cx, "options")?;
                let items = list(cx, n, &o.path("options"), 2, MAX_OPTIONS, "options")?;
                options(cx, items, &o.path("options"))?
            };
            match t {
                QType::Single => QuestionKind::Single {
                    options,
                    allow_other,
                },
                QType::YesNo => QuestionKind::YesNo {
                    options,
                    allow_other,
                },
                _ => {
                    let count = options.len() as i64;
                    let min = o.opt_int(cx, "min_select", 0, i64::MAX);
                    let max = o.opt_int(cx, "max_select", 1, i64::MAX);
                    let (min_v, max_v) = (min.unwrap_or(1), max.unwrap_or(count));
                    if max_v > count {
                        let node = o.get("max_select").unwrap_or(node);
                        cx.at(
                            Code::SelectRange,
                            &o.path("max_select"),
                            node,
                            format!("max_select {max_v} is more than the {count} options"),
                        );
                    }
                    if min_v > max_v {
                        let node = o.get("min_select").unwrap_or(node);
                        cx.at(
                            Code::SelectRange,
                            &o.path("min_select"),
                            node,
                            format!("min_select {min_v} is more than max_select {max_v}"),
                        );
                    }
                    QuestionKind::Multiple {
                        options,
                        allow_other,
                        min_select: to_u32(min_v),
                        max_select: to_u32(max_v),
                    }
                }
            }
        }
    };
    Some(Question {
        id: id?,
        header: header?,
        prompt: prompt?,
        required,
        kind,
    })
}

fn yes_no_options(cx: &mut Cx, o: &Obj<'_>) -> Option<Vec<QuestionOption>> {
    let path = o.path("options");
    let Some(n) = o.get("options") else {
        return Some(
            [("yes", "Yes"), ("no", "No")]
                .into_iter()
                .map(|(id, label)| QuestionOption {
                    id: id.into(),
                    label: label.into(),
                    description: None,
                    preview: None,
                })
                .collect(),
        );
    };
    let items = list(cx, n, &path, 0, usize::MAX, "options")?;
    let options = options(cx, items, &path)?;
    let ids: Vec<&str> = options.iter().map(|o| o.id.as_str()).collect();
    if ids != ["yes", "no"] {
        cx.at(
            Code::YesNoOptions,
            &path,
            n,
            "a yes_no question's options are exactly \"yes\" and \"no\", in that order",
        );
    }
    Some(options)
}

fn options(cx: &mut Cx, items: &[Node], path: &str) -> Option<Vec<QuestionOption>> {
    unique_items(cx, items, path, "options", option)
}

fn option(cx: &mut Cx, node: &Node, path: &str) -> Option<QuestionOption> {
    let o = Obj::new(cx, node, path, &["id", "label", "description", "preview"])?;
    let id = o.req_fmt(cx, "id", IDENTIFIER);
    let label = o.req_text(cx, "label", SHORT);
    let description = o.opt_text(cx, "description", TEXT);
    let preview = match o.get("preview") {
        None => None,
        Some(n) => Some(preview(cx, n, &o.path("preview"))?),
    };
    Some(QuestionOption {
        id: id?,
        label: label?,
        description,
        preview,
    })
}

fn preview(cx: &mut Cx, node: &Node, path: &str) -> Option<Preview> {
    let o = Obj::new(cx, node, path, &["kind", "language", "content"])?;
    let kind = o.req_enum(
        cx,
        "kind",
        &[
            ("markdown", PreviewKind::Markdown),
            ("code", PreviewKind::Code),
        ],
    );
    if kind == Some(PreviewKind::Markdown) {
        o.not_allowed(cx, "language", "on a markdown preview");
    }
    let language = o.opt_fmt(cx, "language", LANGUAGE);
    let content = o.req_text(cx, "content", PREVIEW);
    Some(Preview {
        kind: kind?,
        language: language.filter(|_| kind == Some(PreviewKind::Code)),
        content: content?,
    })
}

fn recommendations(
    cx: &mut Cx,
    node: &Node,
    questions: Option<&[Question]>,
) -> Option<Vec<Recommendation>> {
    let items = list(
        cx,
        node,
        "recommendation",
        0,
        MAX_QUESTIONS,
        "recommendations",
    )?;
    let mut ids = Vec::new();
    let mut out = Vec::new();
    for (i, item) in items.iter().enumerate() {
        let path = index("recommendation", i);
        let Some(r) = recommendation(cx, item, &path) else {
            continue;
        };
        let qnode = field(item, "question_id").unwrap_or(item);
        ids.push((join(&path, "question_id"), qnode, r.question_id.clone()));
        if let Some(qs) = questions {
            check_recommendation(cx, &r, item, &path, qs);
        }
        out.push(r);
    }
    duplicate_ids(cx, &ids, "recommendations");
    (out.len() == items.len()).then_some(out)
}

fn field<'a>(node: &'a Node, key: &str) -> Option<&'a Node> {
    match &node.value {
        Value::Map(entries) => entries.iter().find(|e| e.key == key).map(|e| &e.value),
        _ => None,
    }
}

fn recommendation(cx: &mut Cx, node: &Node, path: &str) -> Option<Recommendation> {
    let o = Obj::new(
        cx,
        node,
        path,
        &["question_id", "option_ids", "text", "rationale"],
    )?;
    let question_id = o.req_fmt(cx, "question_id", IDENTIFIER);
    let option_ids = match o.get("option_ids") {
        None => None,
        Some(n) => Some(id_list(
            cx,
            n,
            &o.path("option_ids"),
            MAX_OPTIONS,
            IDENTIFIER,
            "options",
        )?),
    };
    let text = o.opt_text(cx, "text", ANSWER_TEXT);
    match (o.has("option_ids"), o.has("text")) {
        (true, true) => o.not_allowed(cx, "text", "together with option_ids"),
        (false, false) => o.missing(cx, "option_ids", " (or text, for a text question)"),
        _ => {}
    }
    let rationale = o.req_text(cx, "rationale", TEXT);
    Some(Recommendation {
        question_id: question_id?,
        option_ids,
        text,
        rationale: rationale?,
    })
}

fn check_recommendation(cx: &mut Cx, r: &Recommendation, node: &Node, path: &str, qs: &[Question]) {
    let qid_node = field(node, "question_id").unwrap_or(node);
    let Some(q) = qs.iter().find(|q| q.id == r.question_id) else {
        cx.at(
            Code::UnknownQuestion,
            &join(path, "question_id"),
            qid_node,
            format!("the decision has no question \"{}\"", r.question_id),
        );
        return;
    };
    let shape = |cx: &mut Cx, key: &str, msg: String| {
        let n = field(node, key).unwrap_or(node);
        cx.at(Code::RecommendationShape, &join(path, key), n, msg);
    };
    match &q.kind {
        QuestionKind::Text {
            max_length,
            multiline,
            ..
        } => {
            if r.option_ids.is_some() {
                shape(
                    cx,
                    "option_ids",
                    format!("\"{}\" is a text question: recommend a text", q.id),
                );
            }
            if let Some(t) = &r.text {
                check_text_answer(
                    cx,
                    t,
                    *max_length,
                    *multiline,
                    field(node, "text"),
                    &join(path, "text"),
                );
            }
        }
        kind => {
            if r.text.is_some() {
                shape(
                    cx,
                    "text",
                    format!("\"{}\" is a choice question: recommend option_ids", q.id),
                );
            }
            let Some(ids) = &r.option_ids else { return };
            unknown_options(
                cx,
                ids,
                kind,
                field(node, "option_ids"),
                &join(path, "option_ids"),
                &q.id,
            );
            let n = ids.len() as u32;
            match kind {
                QuestionKind::Multiple {
                    min_select,
                    max_select,
                    ..
                } if n < *min_select || n > *max_select => shape(
                    cx,
                    "option_ids",
                    format!(
                        "recommend {min_select}..{max_select} options for \"{}\"",
                        q.id
                    ),
                ),
                QuestionKind::Single { .. } | QuestionKind::YesNo { .. } if n != 1 => shape(
                    cx,
                    "option_ids",
                    format!("recommend exactly one option for \"{}\"", q.id),
                ),
                _ => {}
            }
        }
    }
}

fn unknown_options(
    cx: &mut Cx,
    ids: &[String],
    kind: &QuestionKind,
    node: Option<&Node>,
    path: &str,
    qid: &str,
) {
    for (i, id) in ids.iter().enumerate() {
        if !kind.options().iter().any(|o| &o.id == id) {
            let item = match node.map(|n| &n.value) {
                Some(Value::Seq(items)) => items.get(i),
                _ => None,
            };
            let pos = item.or(node).map(|n| n.pos);
            cx.push(
                Code::UnknownOption,
                &index(path, i),
                pos,
                format!("the question \"{qid}\" has no option \"{id}\""),
            );
        }
    }
}

fn check_text_answer(
    cx: &mut Cx,
    t: &str,
    max_length: u32,
    multiline: bool,
    node: Option<&Node>,
    path: &str,
) {
    let pos = node.map(|n| n.pos);
    if t.chars().count() > max_length as usize {
        cx.push(
            Code::OverMaxLength,
            path,
            pos,
            format!("the text is longer than the question's max_length {max_length}"),
        );
    }
    if !multiline && t.trim_end_matches('\n').contains('\n') {
        cx.push(
            Code::NotMultiline,
            path,
            pos,
            "the question takes one line; the text has line breaks",
        );
    }
}

const ANSWER_FIELDS: &[&str] = &[
    "schema_version",
    "decision_id",
    "decision_sha256",
    "answered_at",
    "answer_version",
    "replaces_sha256",
    "answered_by",
    "proposal_sha256",
    "countdown_seconds",
    "answers",
    "note",
];

/// Against `decision` and the SHA-256 of its file. The version's place in the chain is
/// [`answer_chain`]'s, the match with a proposal [`check_auto_answer`]'s.
pub fn validate_answer(
    name: &str,
    bytes: &[u8],
    decision: &Decision,
    decision_sha256: &str,
) -> Result<Answer, Vec<Problem>> {
    let root = parse(bytes)?;
    let mut cx = Cx::default();
    let named = name_id(
        &mut cx,
        name,
        |k| matches!(k, FileKind::Answer(_)),
        "an answer file (DEC-NNNNNN.answer.yaml or DEC-NNNNNN.answer.<n>.yaml)",
    );
    let answer = answer(&mut cx, &root, named, decision, decision_sha256);
    cx.finish(answer)
}

fn answer(
    cx: &mut Cx,
    root: &Node,
    named: Option<(String, FileKind)>,
    decision: &Decision,
    decision_sha256: &str,
) -> Option<Answer> {
    let (o, schema_version) = Obj::file(cx, root, ANSWER_FIELDS).ok()?;
    let (decision_id, sha) = header(
        cx,
        &o,
        named.as_ref().map(|(id, _)| id.as_str()),
        decision,
        decision_sha256,
    );
    let answered_at = o.req_fmt(cx, "answered_at", TIME);
    let version = o.req_int(cx, "answer_version", 1, MAX_ANSWER_VERSION);
    if let (Some(v), Some((_, FileKind::Answer(n))), Some(node)) =
        (version, &named, o.get("answer_version"))
    {
        if v != i64::from(*n) && (1..=MAX_ANSWER_VERSION).contains(&v) {
            cx.at(
                Code::VersionMismatch,
                "answer_version",
                node,
                format!("answer_version {v} differs from the file name's version {n}"),
            );
        }
    }
    let replaces_sha256 = o.opt_fmt(cx, "replaces_sha256", HASH);
    match version {
        Some(1) => o.not_allowed(cx, "replaces_sha256", "in version 1"),
        Some(v) if v >= 2 && !o.has("replaces_sha256") => o.missing(
            cx,
            "replaces_sha256",
            " (versions 2 and later name the version they replace)",
        ),
        _ => {}
    }
    let answered_by = o.req_enum(
        cx,
        "answered_by",
        &[
            ("user", AnsweredBy::User),
            ("claude_auto", AnsweredBy::ClaudeAuto),
        ],
    );
    let proposal_sha256 = o.opt_fmt(cx, "proposal_sha256", HASH);
    let (lo, hi) = COUNTDOWN_SECONDS;
    let countdown_seconds = o.opt_int(cx, "countdown_seconds", lo, hi).map(to_u32);
    match answered_by {
        Some(AnsweredBy::ClaudeAuto) => {
            if !o.has("proposal_sha256") {
                o.missing(
                    cx,
                    "proposal_sha256",
                    " (an automatic answer names its proposal)",
                );
            }
            if !o.has("countdown_seconds") {
                o.missing(
                    cx,
                    "countdown_seconds",
                    " (an automatic answer records its countdown)",
                );
            }
            if let (Some(v), Some(node)) = (version, o.get("answer_version")) {
                if v != 1 {
                    cx.at(
                        Code::AutoAnswerVersion,
                        "answer_version",
                        node,
                        "an automatic answer (claude_auto) is always version 1",
                    );
                }
            }
        }
        Some(AnsweredBy::User) => {
            o.not_allowed(cx, "countdown_seconds", "on an answer given by the user")
        }
        None => {}
    }
    let answers = o
        .req(cx, "answers")
        .and_then(|n| answer_entries(cx, n, decision));
    let note = o.opt_text(cx, "note", TEXT);
    // An `x_` field is never a problem: one that is no text is somebody else's.
    let x_said_in_chat = match o.get("x_said_in_chat").map(|n| &n.value) {
        Some(Value::Str(s)) => Some(s.clone()),
        _ => None,
    };
    Some(Answer {
        schema_version: schema_version?,
        decision_id: decision_id?,
        decision_sha256: sha?,
        answered_at: answered_at?,
        answer_version: to_u32(version?),
        replaces_sha256,
        answered_by: answered_by?,
        proposal_sha256,
        countdown_seconds,
        answers: answers?,
        note,
        x_said_in_chat,
    })
}

/// The input of `kodare-decision answer`, with the user's own words in `said`. Only its shape: the
/// answers are checked in the file written of them.
pub fn chat_input(bytes: &[u8]) -> Result<(Vec<QuestionAnswer>, String), Vec<Problem>> {
    let root = parse(bytes)?;
    let mut cx = Cx::default();
    let input = Obj::new(&mut cx, &root, "", &["answers", "said"]).and_then(|o| {
        let said = o.req_text(&mut cx, "said", TEXT);
        let entries = o
            .req(&mut cx, "answers")
            .and_then(|n| entry_list(&mut cx, n));
        Some((entries?.0, said?))
    });
    cx.finish(input)
}

/// `decision_id` and `decision_sha256`, against the file name, the decision's ID and its file's
/// hash.
fn header(
    cx: &mut Cx,
    o: &Obj<'_>,
    name_id: Option<&str>,
    decision: &Decision,
    decision_sha256: &str,
) -> (Option<String>, Option<String>) {
    let id = o.req_fmt(cx, "decision_id", DECISION_ID);
    if let (Some(id), Some(node)) = (&id, o.get("decision_id")) {
        let other = [name_id, Some(decision.id.as_str())]
            .into_iter()
            .flatten()
            .find(|other| other != id);
        if let Some(other) = other.filter(|_| is_decision_id(id)) {
            cx.at(
                Code::IdMismatch,
                "decision_id",
                node,
                format!("decision_id {id} differs from the decision {other}"),
            );
        }
    }
    let sha = o.req_fmt(cx, "decision_sha256", HASH);
    if let (Some(sha), Some(node)) = (&sha, o.get("decision_sha256")) {
        if sha != decision_sha256 && is_hash(sha) {
            cx.at(
                Code::DecisionMismatch,
                "decision_sha256",
                node,
                "the decision file has changed since this was written (its SHA-256 differs)",
            );
        }
    }
    (id, sha)
}

/// Of an answer or a proposal, against the decision.
fn answer_entries(cx: &mut Cx, node: &Node, decision: &Decision) -> Option<Vec<QuestionAnswer>> {
    let (out, nodes) = entry_list(cx, node)?;
    cx.problems.extend(check_entries(
        decision,
        &out,
        |i| Some(nodes[i]),
        Some(node.pos),
    ));
    Some(out)
}

/// Each with its node.
fn entry_list<'a>(cx: &mut Cx, node: &'a Node) -> Option<(Vec<QuestionAnswer>, Vec<&'a Node>)> {
    let items = list(cx, node, "answers", 0, MAX_QUESTIONS, "answers")?;
    let mut out = Vec::new();
    let mut nodes = Vec::new();
    for (i, item) in items.iter().enumerate() {
        if let Some(a) = answer_entry(cx, item, &index("answers", i)) {
            out.push(a);
            nodes.push(item);
        }
    }
    (out.len() == items.len()).then_some((out, nodes))
}

fn answer_entry(cx: &mut Cx, node: &Node, path: &str) -> Option<QuestionAnswer> {
    let o = Obj::new(
        cx,
        node,
        path,
        &["question_id", "option_ids", "other_text", "text", "comment"],
    )?;
    let question_id = o.req_fmt(cx, "question_id", IDENTIFIER);
    let option_ids = match o.get("option_ids") {
        None => None,
        Some(n) => Some(id_list(
            cx,
            n,
            &o.path("option_ids"),
            MAX_OPTIONS,
            IDENTIFIER,
            "options",
        )?),
    };
    let other_text = o.opt_text(cx, "other_text", TEXT);
    let text = o.opt_text(cx, "text", ANSWER_TEXT);
    let comment = o.opt_text(cx, "comment", TEXT);
    if !["option_ids", "other_text", "text", "comment"]
        .iter()
        .any(|k| o.has(k))
    {
        cx.at(
            Code::EmptyEntry,
            path,
            node,
            "an answer entry needs option_ids, other_text, text or comment",
        );
    }
    Some(QuestionAnswer {
        question_id: question_id?,
        option_ids,
        other_text,
        text,
        comment,
    })
}

/// The rules between `answers` and `decision`. Paths are `answers[i]…`; `node_of` gives an entry's
/// node for positions, `list_pos` the list's.
fn check_entries<'a>(
    decision: &Decision,
    answers: &[QuestionAnswer],
    node_of: impl Fn(usize) -> Option<&'a Node>,
    list_pos: Option<Pos>,
) -> Vec<Problem> {
    let mut cx = Cx::default();
    let mut seen = HashSet::new();
    for (i, a) in answers.iter().enumerate() {
        let path = index("answers", i);
        let node = node_of(i);
        let pos = node.map(|n| n.pos);
        let at = |key: &str| node.and_then(|n| field(n, key)).or(node);
        let Some(q) = decision.question(&a.question_id) else {
            cx.push(
                Code::UnknownQuestion,
                &join(&path, "question_id"),
                at("question_id").map(|n| n.pos),
                format!("the decision has no question \"{}\"", a.question_id),
            );
            continue;
        };
        if !seen.insert(q.id.as_str()) {
            cx.push(
                Code::DuplicateId,
                &join(&path, "question_id"),
                at("question_id").map(|n| n.pos),
                format!("the question \"{}\" is answered twice", q.id),
            );
            continue;
        }
        let shape = |cx: &mut Cx, key: &str, msg: String| {
            cx.push(
                Code::AnswerShape,
                &join(&path, key),
                at(key).map(|n| n.pos),
                msg,
            );
        };
        let answered = match &q.kind {
            QuestionKind::Text {
                max_length,
                multiline,
                ..
            } => {
                for (key, present) in [
                    ("option_ids", a.option_ids.is_some()),
                    ("other_text", a.other_text.is_some()),
                ] {
                    if present {
                        shape(
                            &mut cx,
                            key,
                            format!("\"{}\" is a text question: answer with text", q.id),
                        );
                    }
                }
                if let Some(t) = &a.text {
                    check_text_answer(
                        &mut cx,
                        t,
                        *max_length,
                        *multiline,
                        at("text"),
                        &join(&path, "text"),
                    );
                }
                a.text.is_some()
            }
            kind => {
                if a.text.is_some() {
                    shape(
                        &mut cx,
                        "text",
                        format!(
                            "\"{}\" is a choice question: answer with option_ids or other_text",
                            q.id
                        ),
                    );
                }
                if a.other_text.is_some() && !kind.allow_other() {
                    cx.push(
                        Code::OtherNotAllowed,
                        &join(&path, "other_text"),
                        at("other_text").map(|n| n.pos),
                        format!(
                            "the question \"{}\" does not allow an answer of your own",
                            q.id
                        ),
                    );
                }
                let ids = a.option_ids.as_deref().unwrap_or(&[]);
                unknown_options(
                    &mut cx,
                    ids,
                    kind,
                    at("option_ids"),
                    &join(&path, "option_ids"),
                    &q.id,
                );
                let n = ids.len() as u32;
                let other = a.other_text.is_some();
                match kind {
                    QuestionKind::Multiple {
                        min_select,
                        max_select,
                        ..
                    } => {
                        if n > *max_select {
                            shape(
                                &mut cx,
                                "option_ids",
                                format!(
                                    "at most {max_select} options may be chosen for \"{}\"",
                                    q.id
                                ),
                            );
                        }
                        (other || n >= *min_select)
                            && n <= *max_select
                            && (other || a.option_ids.is_some())
                    }
                    _ => {
                        if n > 1 {
                            shape(
                                &mut cx,
                                "option_ids",
                                format!("choose one option for \"{}\"", q.id),
                            );
                        } else if n == 1 && other {
                            shape(
                                &mut cx,
                                "other_text",
                                format!(
                                    "\"{}\" takes one option or an answer of your own, not both",
                                    q.id
                                ),
                            );
                        }
                        n <= 1 && (n == 1) != other
                    }
                }
            }
        };
        let only_comment = a.option_ids.is_none() && a.other_text.is_none() && a.text.is_none();
        if !answered && !only_comment {
            cx.push(
                Code::NotAnswered,
                &path,
                pos,
                format!("the entry does not answer \"{}\"", q.id),
            );
        } else if !answered && q.required {
            cx.push(
                Code::NotAnswered,
                &path,
                pos,
                format!(
                    "\"{}\" is required; a comment alone does not answer it",
                    q.id
                ),
            );
        }
    }
    for q in &decision.questions {
        if q.required && !answers.iter().any(|a| a.question_id == q.id) {
            cx.push(
                Code::NotAnswered,
                "answers",
                list_pos,
                format!("the required question \"{}\" is not answered", q.id),
            );
        }
    }
    cx.problems
}

/// A `claude_auto` answer must carry the proposal's hash and its answers unchanged. `proposal`: the
/// decision's valid one with its file's SHA-256. Empty for a user's answer.
pub fn check_auto_answer(answer: &Answer, proposal: Option<(&Proposal, &str)>) -> Vec<Problem> {
    if answer.answered_by != AnsweredBy::ClaudeAuto {
        return Vec::new();
    }
    let problem = |path: &str, message: &str| Problem {
        code: Code::ProposalMismatch,
        path: path.into(),
        message: message.into(),
        line: None,
        column: None,
    };
    match proposal {
        None => vec![problem(
            "proposal_sha256",
            "an automatic answer without a valid proposal file",
        )],
        Some((_, sha)) if answer.proposal_sha256.as_deref() != Some(sha) => vec![problem(
            "proposal_sha256",
            "proposal_sha256 is not the hash of the proposal file",
        )],
        Some((p, _)) if p.answers != answer.answers => vec![problem(
            "answers",
            "an automatic answer must carry the proposal's answers unchanged",
        )],
        Some(_) => Vec::new(),
    }
}

/// What every per-decision record file starts with.
struct Head {
    schema_version: Option<u32>,
    decision_id: Option<String>,
    sha: Option<String>,
}

/// A proposal, closure or used mark: file name, known fields and header; `own` reads the record's
/// own fields.
fn record<T>(
    (name, bytes): (&str, &[u8]),
    (decision, decision_sha256): (&Decision, &str),
    (want, what): (fn(&FileKind) -> bool, &str),
    own_fields: &[&str],
    own: impl FnOnce(&mut Cx, &Obj<'_>, Head) -> Option<T>,
) -> Result<T, Vec<Problem>> {
    let root = parse(bytes)?;
    let mut cx = Cx::default();
    let named = name_id(&mut cx, name, want, what);
    let mut known = vec!["schema_version", "decision_id", "decision_sha256"];
    known.extend_from_slice(own_fields);
    let out = (|| {
        let (o, schema_version) = Obj::file(&mut cx, &root, &known).ok()?;
        let (decision_id, sha) = header(
            &mut cx,
            &o,
            named.as_ref().map(|(id, _)| id.as_str()),
            decision,
            decision_sha256,
        );
        own(
            &mut cx,
            &o,
            Head {
                schema_version,
                decision_id,
                sha,
            },
        )
    })();
    cx.finish(out)
}

/// Its `answers` must make a valid version 1 answer.
pub fn validate_proposal(
    name: &str,
    bytes: &[u8],
    decision: &Decision,
    decision_sha256: &str,
) -> Result<Proposal, Vec<Problem>> {
    record(
        (name, bytes),
        (decision, decision_sha256),
        (
            |k| *k == FileKind::Proposed,
            "a proposal file (DEC-NNNNNN.proposed.yaml)",
        ),
        &["proposed_at", "answers", "rationale"],
        |cx, o, h| {
            let proposed_at = o.req_fmt(cx, "proposed_at", TIME);
            let answers = o
                .req(cx, "answers")
                .and_then(|n| answer_entries(cx, n, decision));
            let rationale = o.opt_text(cx, "rationale", TEXT);
            Some(Proposal {
                schema_version: h.schema_version?,
                decision_id: h.decision_id?,
                decision_sha256: h.sha?,
                proposed_at: proposed_at?,
                answers: answers?,
                rationale,
            })
        },
    )
}

/// A closure without a decision is an orphan, and `superseded_by` naming a missing decision a
/// warning: both the folder's, not checked here.
pub fn validate_closure(
    name: &str,
    bytes: &[u8],
    decision: &Decision,
    decision_sha256: &str,
) -> Result<Closure, Vec<Problem>> {
    record(
        (name, bytes),
        (decision, decision_sha256),
        (
            |k| *k == FileKind::Closed,
            "a closure file (DEC-NNNNNN.closed.yaml)",
        ),
        &["closed_at", "status", "superseded_by", "reason"],
        |cx, o, h| {
            let closed_at = o.req_fmt(cx, "closed_at", TIME);
            let status = o.req_enum(
                cx,
                "status",
                &[
                    ("withdrawn", ClosureStatus::Withdrawn),
                    ("superseded", ClosureStatus::Superseded),
                ],
            );
            let superseded_by = o.opt_fmt(cx, "superseded_by", DECISION_ID);
            match status {
                Some(ClosureStatus::Superseded) if !o.has("superseded_by") => o.missing(
                    cx,
                    "superseded_by",
                    " (a superseded decision names the decision that replaces it)",
                ),
                Some(ClosureStatus::Withdrawn) => {
                    o.not_allowed(cx, "superseded_by", "on a withdrawal")
                }
                _ => {}
            }
            if let (Some(by), Some(id), Some(node)) =
                (&superseded_by, &h.decision_id, o.get("superseded_by"))
            {
                if by == id {
                    cx.at(
                        Code::SelfReference,
                        "superseded_by",
                        node,
                        "a decision cannot be superseded by itself",
                    );
                }
            }
            let reason = o.opt_text(cx, "reason", TEXT);
            Some(Closure {
                schema_version: h.schema_version?,
                decision_id: h.decision_id?,
                decision_sha256: h.sha?,
                closed_at: closed_at?,
                status: status?,
                superseded_by,
                reason,
            })
        },
    )
}

/// Which answer version it names is derived with the folder, not checked here.
pub fn validate_used(
    name: &str,
    bytes: &[u8],
    decision: &Decision,
    decision_sha256: &str,
) -> Result<UsedMark, Vec<Problem>> {
    record(
        (name, bytes),
        (decision, decision_sha256),
        (
            |k| *k == FileKind::Used,
            "a used mark (DEC-NNNNNN.used.yaml)",
        ),
        &["answer_sha256", "used_at", "note"],
        |cx, o, h| {
            let answer_sha256 = o.req_fmt(cx, "answer_sha256", HASH);
            let used_at = o.req_fmt(cx, "used_at", TIME);
            let note = o.opt_text(cx, "note", TEXT);
            Some(UsedMark {
                schema_version: h.schema_version?,
                decision_id: h.decision_id?,
                decision_sha256: h.sha?,
                answer_sha256: answer_sha256?,
                used_at: used_at?,
                note,
            })
        },
    )
}

/// For [`answer_chain`].
#[derive(Debug, Clone, Copy)]
pub struct ChainEntry<'a> {
    /// In the file name.
    pub version: u32,
    /// Of the file's bytes.
    pub sha256: &'a str,
    /// None: the file is invalid on its own.
    pub answer: Option<&'a Answer>,
}

/// Its place in the chain.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case", tag = "state", content = "reason")]
pub enum VersionState {
    /// The highest version in the chain: the answer that counts.
    Active,
    /// In the chain, below the active version.
    Replaced,
    /// Invalid on its own (`None`), or `gap`, `chain_broken`, `replaces_mismatch`.
    Invalid(Option<Code>),
}

/// In the order of `entries`. A version is in the chain when it is valid, the one before it is in
/// the chain and `replaces_sha256` is that one's hash. Without a valid version 1 none is active.
pub fn answer_chain(entries: &[ChainEntry<'_>]) -> Vec<VersionState> {
    let by_version = |v: u32| entries.iter().find(|e| e.version == v);
    let mut in_chain: Vec<u32> = Vec::new();
    let mut states = vec![VersionState::Invalid(None); entries.len()];
    let mut order: Vec<usize> = (0..entries.len()).collect();
    order.sort_by_key(|&i| entries[i].version);
    for i in order {
        let e = &entries[i];
        let Some(answer) = e.answer else {
            continue;
        };
        states[i] = if e.version == 1 {
            in_chain.push(1);
            VersionState::Active
        } else {
            match by_version(e.version - 1) {
                None => VersionState::Invalid(Some(Code::Gap)),
                Some(_) if !in_chain.contains(&(e.version - 1)) => {
                    VersionState::Invalid(Some(Code::ChainBroken))
                }
                Some(prev) if answer.replaces_sha256.as_deref() != Some(prev.sha256) => {
                    VersionState::Invalid(Some(Code::ReplacesMismatch))
                }
                Some(_) => {
                    in_chain.push(e.version);
                    VersionState::Active
                }
            }
        };
    }
    let active = in_chain.iter().max().copied();
    for (i, e) in entries.iter().enumerate() {
        if states[i] == VersionState::Active && Some(e.version) != active {
            states[i] = VersionState::Replaced;
        }
    }
    states
}

//! T-M11-03 — ADF to safe Markdown (AC-M11-07).

use kodare_lib::adf::{escape, to_markdown, MAX_OUTPUT};
use serde_json::{json, Value};

fn doc(content: Value) -> Value {
    json!({ "type": "doc", "version": 1, "content": content })
}
fn text(t: &str) -> Value {
    json!({ "type": "text", "text": t })
}
fn para(content: Value) -> Value {
    json!({ "type": "paragraph", "content": content })
}

#[test]
fn every_supported_node() {
    let md = to_markdown(&doc(json!([
        { "type": "heading", "attrs": { "level": 2 }, "content": [text("Title")] },
        para(json!([
            { "type": "text", "text": "bold", "marks": [{ "type": "strong" }] }, text(" and "),
            { "type": "text", "text": "it", "marks": [{ "type": "em" }] }, text(" "),
            { "type": "text", "text": "x`y", "marks": [{ "type": "code" }] }, text(" "),
            { "type": "text", "text": "site", "marks": [{ "type": "link", "attrs": { "href": "https://example.com/a" } }] },
            { "type": "hardBreak" },
            { "type": "mention", "attrs": { "text": "@Ada" } }, text(" "),
            { "type": "emoji", "attrs": { "shortName": ":smile:", "text": "😄" } }
        ])),
        { "type": "bulletList", "content": [
            { "type": "listItem", "content": [para(json!([text("one")])),
                { "type": "orderedList", "content": [{ "type": "listItem", "content": [para(json!([text("inner")]))] }] }] },
            { "type": "listItem", "content": [para(json!([text("two")]))] }
        ] },
        { "type": "codeBlock", "attrs": { "language": "rust" }, "content": [text("let x = \"<b>\";\n```")] },
        { "type": "blockquote", "content": [para(json!([text("quoted")]))] },
        { "type": "panel", "attrs": { "panelType": "warning" }, "content": [para(json!([text("careful")]))] },
        { "type": "rule" },
        { "type": "table", "content": [
            { "type": "tableRow", "content": [
                { "type": "tableHeader", "content": [para(json!([text("A")]))] },
                { "type": "tableHeader", "content": [para(json!([text("B|C")]))] } ] },
            { "type": "tableRow", "content": [
                { "type": "tableCell", "content": [para(json!([text("1")]))] },
                { "type": "tableCell", "content": [para(json!([text("2")]))] } ] }
        ] }
    ])));
    for want in [
        "## Title",
        "**bold** and *it* `` x`y `` [site](<https://example.com/a>)\\\n",
        "@Ada",
        "😄",
        "- one",
        "  1. inner",
        "- two",
        "````rust\nlet x = \"<b>\";\n```\n````",
        "> quoted",
        "> **Warning:**",
        "> careful",
        "---",
        "| A | B\\|C |\n| --- | --- |\n| 1 | 2 |",
    ] {
        assert!(md.contains(want), "missing {want:?} in:\n{md}");
    }
}

#[test]
fn text_is_escaped_links_are_filtered_media_and_unknown_nodes_are_placeholders() {
    let md = to_markdown(&doc(json!([
        para(json!([
            text("<script>alert(1)</script> *not bold* [x](y) # not a heading"),
            { "type": "text", "text": "click", "marks": [{ "type": "link", "attrs": { "href": "javascript:alert(1)" } }] },
            { "type": "text", "text": "data", "marks": [{ "type": "link", "attrs": { "href": "data:text/html,x" } }] }
        ])),
        { "type": "mediaSingle", "content": [{ "type": "media", "attrs": { "url": "https://evil.example/pixel.png" } }] },
        { "type": "fancyWidget", "content": [] }
    ])));
    assert!(
        md.contains("&lt;script&gt;alert\\(1\\)&lt;/script&gt;"),
        "{md}"
    );
    assert!(
        md.contains("\\*not bold\\*")
            && md.contains("\\[x\\]\\(y\\)")
            && md.contains("\\# not a heading")
    );
    assert!(
        !md.contains("javascript") && !md.contains("data:text"),
        "{md}"
    );
    assert!(md.contains("click") && md.contains("data"));
    assert!(!md.contains("evil.example"), "{md}");
    assert!(md.contains("image or attachment, not loaded"));
    assert!(md.contains("unsupported content\\: fancyWidget"), "{md}");
}

#[test]
fn not_a_document_deep_nesting_and_huge_input_are_bounded() {
    assert!(to_markdown(&json!("just a string")).contains("not in a format"));
    let mut deep = para(json!([text("bottom")]));
    for _ in 0..100 {
        deep = json!({ "type": "blockquote", "content": [deep] });
    }
    let md = to_markdown(&doc(json!([deep])));
    assert!(md.contains("nested too deeply"));
    let big: Vec<Value> = (0..20_000)
        .map(|_| para(json!([text(&"x".repeat(100))])))
        .collect();
    let md = to_markdown(&doc(json!(big)));
    assert!(md.len() <= MAX_OUTPUT + 100);
    assert!(md.ends_with("*[The description is longer than Kodare shows.]*"));
}

#[test]
fn random_documents_never_panic() {
    // A small deterministic fuzz: random trees of known and unknown node types with odd attributes.
    let kinds = [
        "doc",
        "paragraph",
        "text",
        "heading",
        "bulletList",
        "listItem",
        "codeBlock",
        "table",
        "tableRow",
        "tableCell",
        "mention",
        "emoji",
        "panel",
        "blockquote",
        "media",
        "taskList",
        "taskItem",
        "decisionList",
        "decisionItem",
        "expand",
        "nestedExpand",
        "layoutSection",
        "layoutColumn",
        "date",
        "orderedList",
        "x",
        "",
    ];
    let mut seed: u64 = 42;
    let mut next = move || {
        seed = seed
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (seed >> 33) as usize
    };
    fn build(next: &mut dyn FnMut() -> usize, kinds: &[&str], depth: usize) -> Value {
        let kind = kinds[next() % kinds.len()];
        let n = if depth > 6 { 0 } else { next() % 4 };
        let content: Vec<Value> = (0..n).map(|_| build(next, kinds, depth + 1)).collect();
        json!({ "type": kind, "text": "t<>`*", "attrs": { "level": next() % 9, "href": "javascript:x",
            "language": "a\nb", "text": "@x" }, "marks": [{ "type": "link", "attrs": { "href": 5 } }],
            "content": content })
    }
    for _ in 0..500 {
        let content: Vec<Value> = (0..3).map(|_| build(&mut next, &kinds, 0)).collect();
        let md = to_markdown(&doc(json!(content)));
        assert!(!md.contains("javascript:"));
    }
    assert_eq!(escape("a<b"), "a&lt;b");
}

#[test]
fn hidden_characters_are_made_visible_and_mermaid_is_plain_code() {
    // F-M11-S-04, -05.
    let md = to_markdown(&doc(json!([
        para(json!([text("a\u{202E}b\u{200B}c")])),
        { "type": "codeBlock", "attrs": { "language": "Mermaid" }, "content": [text("graph TD; A-->B")] }
    ])));
    assert!(md.contains("a\u{fffd}b\u{fffd}c"), "{md}");
    assert!(md.contains("```\ngraph TD; A-->B\n```"), "{md}");
}

// --- T-INV-41 (WA-41): checklists, decisions, expand, layouts, dates, list starts, pipes in table code ---

#[test]
fn checklists_become_task_list_items_with_nesting() {
    let md = to_markdown(&doc(json!([
        { "type": "taskList", "attrs": { "localId": "l" }, "content": [
            { "type": "taskItem", "attrs": { "state": "DONE" }, "content": [text("written *tests*")] },
            { "type": "taskItem", "attrs": { "state": "TODO" }, "content": [text("[x] not a box")] },
            { "type": "taskList", "content": [
                { "type": "taskItem", "attrs": { "state": "TODO" }, "content": [text("nested")] } ] },
            { "type": "taskItem", "attrs": { "state": "TODO" } }
        ] }
    ])));
    assert_eq!(
        md,
        "- [x] written \\*tests\\*\n- [ ] \\[x\\] not a box\n  - [ ] nested\n- [ ]"
    );
}

#[test]
fn decisions_are_a_marked_list() {
    let md = to_markdown(&doc(json!([
        { "type": "decisionList", "content": [
            { "type": "decisionItem", "attrs": { "state": "DECIDED" }, "content": [text("Use Rust")] },
            { "type": "decisionItem", "attrs": { "state": "UNDECIDED" }, "content": [text("Name")] }
        ] }
    ])));
    assert_eq!(md, "- **Decided:** Use Rust\n- **Undecided:** Name");
}

#[test]
fn expand_sections_show_their_title_and_quoted_blocks() {
    let md = to_markdown(&doc(json!([
        { "type": "expand", "attrs": { "title": "Steps <1>" }, "content": [
            para(json!([text("first")])),
            { "type": "nestedExpand", "attrs": { "title": "" }, "content": [para(json!([text("inner")]))] }
        ] }
    ])));
    assert!(md.starts_with("> **Steps &lt;1&gt;**\n>\n> first"), "{md}");
    assert!(md.contains("> > **Details**"), "{md}");
    assert!(md.contains("> > inner"), "{md}");
}

#[test]
fn layout_columns_follow_each_other() {
    let md = to_markdown(&doc(json!([
        { "type": "layoutSection", "content": [
            { "type": "layoutColumn", "attrs": { "width": 50 }, "content": [para(json!([text("left")]))] },
            { "type": "layoutColumn", "attrs": { "width": 50 }, "content": [para(json!([text("right")]))] }
        ] }
    ])));
    assert_eq!(md, "left\n\nright");
}

#[test]
fn dates_are_iso_dates_and_bad_ones_a_placeholder() {
    let md = to_markdown(&doc(json!([para(json!([
        { "type": "date", "attrs": { "timestamp": "1764460800000" } }, text(" "),
        { "type": "date", "attrs": { "timestamp": 0 } }, text(" "),
        { "type": "date", "attrs": { "timestamp": "soon" } }
    ]))])));
    assert_eq!(md, "2025\\-11\\-30 1970\\-01\\-01 *\\[date\\]*");
}

#[test]
fn an_ordered_list_keeps_its_start_number() {
    let md = to_markdown(&doc(json!([
        { "type": "orderedList", "attrs": { "order": 9 }, "content": [
            { "type": "listItem", "content": [para(json!([text("nine")]))] },
            { "type": "listItem", "content": [para(json!([text("ten")]))] }
        ] }
    ])));
    assert_eq!(md, "9. nine\n10. ten");
}

#[test]
fn a_pipe_in_code_inside_a_table_cell_does_not_split_it() {
    let md = to_markdown(&doc(json!([
        { "type": "table", "content": [
            { "type": "tableRow", "content": [
                { "type": "tableCell", "content": [para(json!([
                    { "type": "text", "text": "a|b", "marks": [{ "type": "code" }] }, text(" c|d")
                ]))] } ] }
        ] }
    ])));
    assert!(md.contains("| ` a\\|b ` c\\|d |"), "{md}");
    // Outside a table, code keeps its pipe as it is.
    let md = to_markdown(&doc(json!([para(json!([
        { "type": "text", "text": "a|b", "marks": [{ "type": "code" }] }
    ]))])));
    assert_eq!(md, "` a|b `");
}

// --- TASK-000060 (F-M11-Q-06): a table cell is one line; a cut inside a code block closes its fence ---

fn one_cell_table(cell: Value) -> String {
    to_markdown(&doc(json!([
        { "type": "table", "content": [
            { "type": "tableRow", "content": [{ "type": "tableCell", "content": cell }] }
        ] }
    ])))
}

#[test]
fn a_hard_break_in_a_table_cell_is_a_space_not_a_backslash() {
    let md = one_cell_table(json!([para(json!([
        text("one"), { "type": "hardBreak" }, text("two")
    ]))]));
    assert_eq!(md, "|  |\n| --- |\n| one two |");
    // A backslash of the text before the break stays (escaped); only the break's own goes.
    let md = one_cell_table(json!([para(json!([
        text("a\\"), { "type": "hardBreak" }, text("b")
    ]))]));
    assert!(md.ends_with("| a\\\\ b |"), "{md}");
    // Outside a table the hard break stays one.
    let md = to_markdown(&doc(json!([para(json!([
        text("one"), { "type": "hardBreak" }, text("two")
    ]))])));
    assert_eq!(md, "one\\\ntwo");
}

#[test]
fn a_code_block_in_a_table_cell_is_a_code_span_on_the_row() {
    let md = one_cell_table(json!([
        para(json!([text("before")])),
        { "type": "codeBlock", "attrs": { "language": "rust" }, "content": [
            text("fn a() {\n    x|y\r\n}\rend``")
        ] },
        para(json!([{ "type": "text", "text": "c\rd", "marks": [{ "type": "code" }] }]))
    ]));
    assert_eq!(md.lines().count(), 3, "{md}");
    assert!(
        md.ends_with("| before ``` fn a() {     x\\|y } end`` ``` ` c d ` |"),
        "{md}"
    );
    assert!(!md.contains("rust"), "{md}");
}

#[test]
fn a_cut_inside_a_code_block_closes_the_fence_before_the_note() {
    let code = "let x = 1;\n".repeat(MAX_OUTPUT / 10);
    let md = to_markdown(&doc(json!([
        para(json!([text("Intro")])),
        { "type": "codeBlock", "content": [text(&code)] }
    ])));
    assert!(md.len() <= MAX_OUTPUT + 100);
    assert!(
        md.ends_with("\n```\n\n*[The description is longer than Kodare shows.]*"),
        "{}",
        &md[md.len() - 200..]
    );
    // A cut after a closed code block adds no fence.
    let mut content = vec![json!({ "type": "codeBlock", "content": [text("short")] })];
    content.extend((0..20_000).map(|_| para(json!([text(&"x".repeat(100))]))));
    let md = to_markdown(&doc(json!(content)));
    assert!(md.starts_with("```\nshort\n```\n"));
    assert!(md.ends_with("x\n\n*[The description is longer than Kodare shows.]*"));
}

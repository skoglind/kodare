use kodare_lib::adf::{to_markdown, MAX_OUTPUT};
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
    let kinds: Vec<&str> = "doc paragraph text heading bulletList orderedList listItem codeBlock table tableRow \
        tableCell mention emoji panel blockquote media taskList taskItem decisionList decisionItem expand nestedExpand \
        layoutSection layoutColumn date x"
        .split(' ')
        .collect();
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
            "language": "a\nb", "text": "@x" }, "marks": [{ "type": "link", "attrs": { "href": "javascript:x" } }],
            "content": content })
    }
    for _ in 0..500 {
        let content: Vec<Value> = (0..3).map(|_| build(&mut next, &kinds, 0)).collect();
        let md = to_markdown(&doc(json!(content)));
        assert!(!md.contains("javascript:"));
    }
}

#[test]
fn hidden_characters_are_made_visible_and_mermaid_is_plain_code() {
    let md = to_markdown(&doc(json!([
        para(json!([text("a\u{202E}b\u{200B}c")])),
        { "type": "codeBlock", "attrs": { "language": "Mermaid" }, "content": [text("graph TD; A-->B")] }
    ])));
    assert!(md.contains("a\u{fffd}b\u{fffd}c"), "{md}");
    assert!(md.contains("```\ngraph TD; A-->B\n```"), "{md}");
}

#[test]
fn a_wide_table_is_cut_before_it_is_padded() {
    let wide: Vec<Value> = (0..3000)
        .map(|_| json!({ "type": "tableCell", "content": [para(json!([text("x")]))] }))
        .collect();
    let mut rows = vec![json!({ "type": "tableRow", "content": wide })];
    for _ in 0..3000 {
        rows.push(json!({ "type": "tableRow", "content": [
            { "type": "tableCell", "content": [para(json!([text("y")]))] }
        ] }));
    }
    let md = to_markdown(&doc(json!([{ "type": "table", "content": rows }])));
    let first = md.lines().next().unwrap();
    assert!(
        first.matches('|').count() <= 101,
        "{} columns",
        first.matches('|').count()
    );
    assert!(md.lines().count() <= 1010, "{} lines", md.lines().count());
    assert!(md.contains("longer than Kodare shows"));
}

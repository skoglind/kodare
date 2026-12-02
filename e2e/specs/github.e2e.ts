// The GitHub widget and a pull request's document end to end (T-INV-47, WA-39; T-CHG-13, D-098): through a fake `gh`
// first on the app's PATH (D-264), so no request reaches GitHub and the user's own `gh` login is never used. Beta
// becomes a Git repository whose remote is on github.com; the widget lists what the fake answers for that repository
// only (H9); a pull request opens as a document with its review thread; a reply is previewed, then published with
// exactly one `gh` run; Resolve asks first, then resolves the thread with one run.
//
// The fake (`e2e/.tmp/bin/gh`, a shell wrapper around a Node script) records every argument vector in
// `e2e/.tmp/fake-gh/calls.jsonl` and keeps the thread's replies and resolved state in `state.json`, so the document
// read after a write shows it. Anything it does not know fails with exit code 1.
//
// The app starts with alpha and beta (wdio.conf.ts); E2E_BIN is first on its PATH.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deepText } from "../helpers";
import { E2E_BIN, E2E_PROJECTS, E2E_TMP } from "../paths";

const BETA = E2E_PROJECTS[1]!;
const B = "[aria-label='beta']";
const REPO = "kodare-e2e/demo";
const FAKE = join(E2E_TMP, "fake-gh");
const CALLS = join(FAKE, "calls.jsonl");
const THREAD = "PRRT_e2eThread1";
const PR_TAB = `${B} [role='tab'][data-doc-id='/view/github:${REPO}#7']`;

function git(...args: string[]) {
  const res = spawnSync(
    "git",
    [
      "-c",
      "user.name=E2E",
      "-c",
      "user.email=e2e@example.com",
      "-c",
      "init.defaultBranch=main",
      ...args,
    ],
    { cwd: BETA, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } },
  );
  if (res.status !== 0) throw new Error(`git ${args.join(" ")}: ${res.stderr}`);
}

/** Every `gh` run so far: its arguments. */
function calls(): string[][] {
  if (!existsSync(CALLS)) return [];
  return readFileSync(CALLS, "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as string[]);
}

/** The value of `-f name=…` / `-F name=…` in one run's arguments, else null. */
function field(args: string[], name: string): string | null {
  for (let i = 0; i < args.length - 1; i++)
    if ((args[i] === "-f" || args[i] === "-F") && args[i + 1]!.startsWith(`${name}=`))
      return args[i + 1]!.slice(name.length + 1);
  return null;
}

/** The runs whose GraphQL query holds `text` (a mutation's name). */
const graphql = (text: string) =>
  calls().filter((a) => a[1] === "graphql" && (field(a, "query") ?? "").includes(text));
const searches = () => calls().filter((a) => a.includes("search/issues"));

/**
 * The fake `gh`: CommonJS, run by this Node (an absolute path: the app's PATH need not have `node`). It answers the
 * REST searches, the repository's notifications, the pull request's GraphQL read and its files, and the reply and
 * (un)resolve mutations Kodare sends.
 */
function fakeGh(): string {
  return `"use strict";
const fs = require("node:fs");
const path = require("node:path");
const DIR = ${JSON.stringify(FAKE)};
const REPO = ${JSON.stringify(REPO)};
const THREAD = ${JSON.stringify(THREAD)};
const args = process.argv.slice(2);
fs.appendFileSync(path.join(DIR, "calls.jsonl"), JSON.stringify(args) + "\\n");
const stateFile = path.join(DIR, "state.json");
const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
const save = () => fs.writeFileSync(stateFile, JSON.stringify(state));
const field = (name) => {
  for (let i = 0; i < args.length - 1; i++)
    if ((args[i] === "-f" || args[i] === "-F") && args[i + 1].startsWith(name + "=")) return args[i + 1].slice(name.length + 1);
  return null;
};
const out = (v) => { process.stdout.write(JSON.stringify(v)); process.exit(0); };
const fail = (m) => { process.stderr.write("fake gh: " + m + "\\n"); process.exit(1); };
const ago = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
const page = (nodes) => ({ totalCount: nodes.length, pageInfo: { hasNextPage: false }, nodes });
const item = (number, title, pr) => ({
  number, title, draft: false, updated_at: ago(30),
  html_url: "https://github.com/" + REPO + (pr ? "/pull/" : "/issues/") + number,
  repository_url: "https://api.github.com/repos/" + REPO,
  user: { login: "octo-author" },
  ...(pr ? { pull_request: { url: "https://api.github.com/repos/" + REPO + "/pulls/" + number } } : {}),
});
if (args[0] !== "api") fail("only api is faked: " + args.join(" "));
if (args[1] === "graphql") {
  const q = field("query") || "";
  if (q.includes("addPullRequestReviewThreadReply")) {
    if (field("id") !== THREAD) fail("unknown thread");
    state.replies.push({ body: field("body"), at: new Date().toISOString() });
    save();
    out({ data: { addPullRequestReviewThreadReply: { comment: { id: "PRRC_e2eReply" + state.replies.length } } } });
  }
  if (q.includes("unresolveReviewThread")) { state.resolved = false; save(); out({ data: { unresolveReviewThread: { thread: { isResolved: false } } } }); }
  if (q.includes("resolveReviewThread")) { state.resolved = true; save(); out({ data: { resolveReviewThread: { thread: { isResolved: true } } } }); }
  if (q.includes("pullRequest(number")) {
    if (field("owner") + "/" + field("name") !== REPO || field("number") !== "7") fail("no such pull request");
    const oid = "a1b2c3d4".repeat(5);
    const comments = [
      { author: { login: "octo-reviewer" }, body: "Please handle the empty input.", createdAt: ago(90),
        url: "https://github.com/" + REPO + "/pull/7#discussion_r1",
        diffHunk: "@@ -10,3 +10,4 @@\\n fn parse(input: &str) {\\n+    if input.is_empty() { return; }\\n }" },
      ...state.replies.map((r, i) => ({ author: { login: "e2e-user" }, body: r.body, createdAt: r.at,
        url: "https://github.com/" + REPO + "/pull/7#discussion_r" + (i + 2), diffHunk: "" })),
    ];
    out({ data: { repository: { pullRequest: {
      id: "PR_e2ePull7", number: 7, title: "Fix the parser", body: "Handles the empty input.",
      url: "https://github.com/" + REPO + "/pull/7", state: "OPEN", isDraft: false, author: { login: "octo-author" },
      headRefName: "fix-parser", baseRefName: "main", headRefOid: oid, reviewDecision: "REVIEW_REQUIRED",
      mergeable: "MERGEABLE", changedFiles: 1, additions: 1, deletions: 0,
      lastCommit: { nodes: [{ commit: { statusCheckRollup: null } }] },
      commits: page([{ commit: { oid, messageHeadline: "Fix the parser", committedDate: ago(120),
        author: { name: "Octo", user: { login: "octo-author" } } } }]),
      reviews: page([]),
      comments: page([]),
      reviewThreads: page([{ id: THREAD, isResolved: state.resolved, isOutdated: false, path: "src/parser.rs",
        line: 11, originalLine: 11, comments: page(comments) }]),
    } } } });
  }
  fail("unexpected GraphQL query");
}
const endpoint = args.find((a, i) => i > 0 && !a.startsWith("-") && !["--method", "-f", "-F"].includes(args[i - 1]));
if (endpoint === "search/issues") {
  const q = field("q") || "";
  if (!q.includes("repo:" + REPO)) fail("a search outside the project's repository: " + q);
  if (q.includes("review-requested:@me")) out({ total_count: 1, items: [item(7, "Fix the parser", true)] });
  if (q.includes("mentions:@me")) out({ total_count: 1, items: [item(3, "Crash on start", false)] });
  out({ total_count: 0, items: [] });
}
if (endpoint === "repos/" + REPO + "/notifications?per_page=50") out([]);
if (endpoint === "repos/" + REPO + "/pulls/7/files?per_page=100")
  out([{ filename: "src/parser.rs", status: "modified", additions: 1, deletions: 0,
    patch: "@@ -10,3 +10,4 @@\\n fn parse(input: &str) {\\n+    if input.is_empty() { return; }\\n }" }]);
fail("unexpected request: " + args.join(" "));
`;
}

describe("GitHub widget and pull request (T-INV-47, WA-39)", () => {
  before(async () => {
    // The fake first, then the remote: without the fake no `gh` run may happen at all.
    mkdirSync(FAKE, { recursive: true });
    writeFileSync(join(FAKE, "state.json"), JSON.stringify({ resolved: false, replies: [] }));
    writeFileSync(join(FAKE, "gh.cjs"), fakeGh());
    writeFileSync(
      join(E2E_BIN, "gh"),
      `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(join(FAKE, "gh.cjs"))} "$@"\n`,
    );
    chmodSync(join(E2E_BIN, "gh"), 0o755);
    writeFileSync(join(BETA, "notes.md"), "# Notes\n");
    git("init", "-q");
    git("add", "-A");
    git("commit", "-q", "-m", "First notes");
    git("remote", "add", "origin", `https://github.com/${REPO}.git`);
    await $(`.tab__label[title='${BETA}']`).click();
    await $(B).$("button=Workspace").click();
  });

  it("the widget lists the review request and the mention of the project's repository, from gh", async () => {
    const widget = $(`${B} section.widget[aria-labelledby$='-github-title']`);
    // Rows are found by their tooltips (their titles are clipped spans, which WebDriver's text may leave out).
    await expect(
      widget
        .$("section[aria-label='Review requests']")
        .$(`button[title='${REPO}#7: Fix the parser']`),
    ).toBeExisting({ wait: 15_000 });
    await expect(widget.$(".github__repos")).toHaveAttribute("title", REPO);
    await expect(
      widget
        .$("section[aria-label='Mentions']")
        .$(`button[title='${REPO}#3: Crash on start (opens on github.com)']`),
    ).toBeExisting();
    // Three searches and the notifications, each scoped to the project's own repository (H9, D-145).
    const asked = searches();
    expect(asked.length).toBeGreaterThanOrEqual(3);
    for (const a of asked) expect(field(a, "q")).toContain(`repo:${REPO}`);
    expect(calls().some((a) => a.includes(`repos/${REPO}/notifications?per_page=50`))).toBe(true);
  });

  it("a pull request opens as a document with its review thread and changed file", async () => {
    await $(
      `${B} section.widget[aria-labelledby$='-github-title'] button[title='${REPO}#7: Fix the parser']`,
    ).click();
    await expect($(PR_TAB)).toHaveAttribute("aria-selected", "true", { wait: 5_000 });
    await expect($(`${B} .pr__title`)).toHaveText(expect.stringContaining("Fix the parser"), {
      wait: 10_000,
    });
    // The header's meta line names the branch (other `.pr__meta` spans are the files' and commits').
    await browser.waitUntil(
      async () =>
        (await $$(`${B} p.pr__meta`).map((m) => m.getText())).some((t) => t.includes("fix-parser")),
      { timeout: 5_000, timeoutMsg: "the pull request's meta line does not name fix-parser" },
    );
    const thread = $(`${B} .pr__thread`);
    await expect(thread).toHaveText(expect.stringContaining("src/parser.rs:11"));
    expect(await deepText(`${B} .pr__thread`)).toContain("Please handle the empty input.");
    // Read through GraphQL, then the files (a second read).
    expect(graphql("pullRequest(number").length).toBeGreaterThan(0);
    expect(calls().some((a) => a.includes(`repos/${REPO}/pulls/7/files?per_page=100`))).toBe(true);
  });

  it("a reply is previewed first, then published with exactly one gh run", async () => {
    const thread = $(`${B} .pr__thread`);
    const text = thread.$("textarea[aria-label='Reply to the thread on src/parser.rs']");
    await text.setValue("Done in the next commit.");
    await thread.$("button=Preview").click();
    await expect(
      thread.$("[aria-label='Preview: Reply to the thread on src/parser.rs']"),
    ).toBeDisplayed({ wait: 5_000 });
    // Nothing is sent before Publish.
    expect(graphql("addPullRequestReviewThreadReply")).toHaveLength(0);

    await thread.$("button=Publish to github.com").click();
    await expect(thread.$("p.reply__status--done=Reply: done.")).toBeExisting({ wait: 10_000 });
    const sent = graphql("addPullRequestReviewThreadReply");
    expect(sent).toHaveLength(1);
    expect(field(sent[0]!, "id")).toBe(THREAD);
    expect(field(sent[0]!, "body")).toBe("Done in the next commit.");
    // The document is read again and shows the reply; the text box is empty.
    await browser.waitUntil(
      async () => (await deepText(`${B} .pr__thread`)).includes("Done in the next commit."),
      { timeout: 10_000, timeoutMsg: "the reply is not shown after the document was read again" },
    );
    await expect(text).toHaveValue("");
  });

  it("Resolve asks first, then resolves the thread with one gh run", async () => {
    const thread = $(`${B} .pr__thread`);
    await thread.$("button=Resolve…").click();
    const confirm = thread.$("button=Resolve on github.com");
    await expect(confirm).toBeDisplayed({ wait: 5_000 });
    expect(graphql("resolveReviewThread")).toHaveLength(0);
    await confirm.click();
    await expect(thread.$("p.reply__status--done=Resolve: done.")).toBeExisting({
      wait: 10_000,
    });
    const sent = graphql("resolveReviewThread");
    expect(sent).toHaveLength(1);
    expect(field(sent[0]!, "id")).toBe(THREAD);
    expect(field(sent[0]!, "query")).not.toContain("unresolveReviewThread");
    // Read again: the thread is marked resolved and offers Unresolve.
    await expect($(`${B} .pr__thread--resolved`)).toBeExisting({ wait: 10_000 });
    await expect($(`${B} .pr__thread`).$("button=Unresolve…")).toBeExisting();
    // Each write was sent once in all.
    expect(graphql("addPullRequestReviewThreadReply")).toHaveLength(1);
  });
});

// The Jira widget and an issue's document end to end, and the token canary sweep (T-INV-47, WA-39, SEC-14; AC-M11-03,
// -05, -08, -09; D-264, D-265). No request reaches Atlassian: the settings name `https://jira.e2e.invalid` (never
// resolves) and the E2E build (Cargo feature `test-support`, D-263), started with `KODARE_E2E_JIRA_BASE`, sends every
// Jira request to the fake this spec runs on 127.0.0.1 instead; its token store is one in memory, so the token in use
// is the canary given as `KODARE_JIRA_TOKEN` (wdio.conf.ts gives both to this spec only).
//
// The fake answers only requests with the canary's Basic credentials. The spec lists the issues (the built JQL), opens
// one, previews and publishes a comment (one POST), moves an issue through the status menu (one POST), switches the
// project to its own JQL (`jira.jql`, D-259), and at the end sweeps everything Kodare wrote or said during the run —
// every file under e2e/.tmp (HOME, the XDG folders, the runtime folder, the projects with `.kodare/` and the AI
// workspace, the app's stdout and stderr), the page, the IPC answers of the Jira and settings commands, the
// diagnostics report and the environment of the app's child processes — for the token and its Basic form.
//
// The app starts with alpha and beta (wdio.conf.ts).
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { deepText, showLeftTab } from "../helpers";
import {
  E2E_APP_OUTPUT,
  E2E_APPLICATION,
  E2E_JIRA_EMAIL,
  E2E_JIRA_PORT,
  E2E_JIRA_SITE,
  E2E_JIRA_TOKEN,
  E2E_PROJECTS,
  E2E_TMP,
} from "../paths";

const BETA = E2E_PROJECTS[1]!;
const B = "[aria-label='beta']";
const WIDGET = `${B} section.widget[aria-labelledby$='-jira-title']`;
const OWN_JQL = "project = E2E AND labels = kodare";
/** The token as it travels: HTTP Basic `email:token`. */
const BASIC = Buffer.from(`${E2E_JIRA_EMAIL}:${E2E_JIRA_TOKEN}`).toString("base64");
/** Screenshots of the Jira settings steps (for the UI review) go to $E2E_SHOTS when it is set. */
const SHOTS = process.env.E2E_SHOTS;

async function shot(name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await browser.saveScreenshot(join(SHOTS, `jira-${name}.png`));
}

// ---- The fake Jira -------------------------------------------------------------------------------------------------

interface FakeComment {
  id: string;
  author: string;
  accountId: string;
  text: string;
  created: string;
}

interface FakeIssue {
  key: string;
  summary: string;
  status: string;
  category: string;
  /** Assigned to the user: the built JQL (`assignee = currentUser()`) lists it. */
  mine: boolean;
  labels: string[];
  description: string;
  comments: FakeComment[];
}

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const issues: FakeIssue[] = [
  {
    key: "E2E-1",
    summary: "Fix the login form",
    status: "In Progress",
    category: "indeterminate",
    mine: true,
    labels: ["kodare"],
    description: "The form forgets the e-mail address.",
    comments: [
      {
        id: "10001",
        author: "Ada Reviewer",
        accountId: "ada-account",
        text: "Looks good so far.",
        created: ago(60),
      },
    ],
  },
  {
    key: "E2E-2",
    summary: "Write the release notes",
    status: "To Do",
    category: "new",
    mine: true,
    labels: [],
    description: "",
    comments: [],
  },
  {
    key: "E2E-3",
    summary: "Triage the backlog",
    status: "To Do",
    category: "new",
    mine: false,
    labels: ["kodare"],
    description: "",
    comments: [],
  },
];

/** What the fake saw (never a header: it holds no copy of the credentials it checked). */
const seen = {
  jql: [] as string[],
  comments: [] as { key: string; text: string }[],
  transitions: [] as { key: string; id: string }[],
  unauthorized: 0,
  unknown: [] as string[],
};

const adf = (text: string) => ({
  type: "doc",
  version: 1,
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

/** The plain text of an Atlassian Document (paragraphs joined by new lines). */
function adfText(doc: unknown): string {
  const out: string[] = [];
  const walk = (v: unknown) => {
    if (!v || typeof v !== "object") return;
    const node = v as { type?: string; text?: string; content?: unknown[] };
    if (node.type === "text" && typeof node.text === "string") out.push(node.text);
    if (node.type === "hardBreak") out.push("\n");
    for (const c of node.content ?? []) walk(c);
    if (node.type === "paragraph") out.push("\n");
  };
  walk(doc);
  return out.join("").trim();
}

function fields(i: FakeIssue) {
  return {
    summary: i.summary,
    status: { name: i.status, statusCategory: { key: i.category } },
    issuetype: { name: "Task" },
    priority: { name: "Medium" },
    updated: ago(5),
    created: ago(600),
    description: i.description ? adf(i.description) : null,
    assignee: i.mine ? { displayName: "E2E User" } : null,
    reporter: { displayName: "Ada Reviewer" },
    labels: i.labels,
  };
}

function send(res: ServerResponse, status: number, body?: unknown) {
  const text = body === undefined ? "" : JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(text),
  });
  res.end(text);
}

function handle(req: IncomingMessage, body: string, res: ServerResponse) {
  if (req.headers.authorization !== `Basic ${BASIC}`) {
    seen.unauthorized++;
    return send(res, 401, { errorMessages: ["Client must be authenticated"] });
  }
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const path = url.pathname;
  const method = req.method ?? "GET";
  if (method === "GET" && path === "/rest/api/3/myself")
    return send(res, 200, { accountId: "e2e-account", displayName: "E2E User" });
  if (method === "POST" && path === "/rest/api/3/search/jql") {
    const jql = String((JSON.parse(body) as { jql?: string }).jql ?? "");
    seen.jql.push(jql);
    const listed = issues.filter((i) =>
      jql.includes("assignee = currentUser()")
        ? i.mine && i.category !== "done"
        : jql.startsWith(OWN_JQL) && i.labels.includes("kodare") && i.category !== "done",
    );
    return send(res, 200, {
      issues: listed.map((i) => ({ key: i.key, fields: fields(i) })),
      isLast: true,
    });
  }
  const m = /^\/rest\/api\/3\/issue\/([A-Z0-9]+-[0-9]+)(\/comment|\/transitions)?$/.exec(path);
  const issue = m ? issues.find((i) => i.key === m[1]) : undefined;
  if (!m || !issue) {
    seen.unknown.push(`${method} ${path}`);
    return send(res, 404, { errorMessages: ["Issue does not exist"] });
  }
  const part = m[2] ?? "";
  if (method === "GET" && part === "")
    return send(res, 200, { key: issue.key, fields: fields(issue) });
  if (method === "GET" && part === "/comment") {
    const newest = [...issue.comments].reverse();
    return send(res, 200, {
      startAt: 0,
      maxResults: 100,
      total: newest.length,
      comments: newest.map((c) => ({
        id: c.id,
        author: { displayName: c.author, accountId: c.accountId },
        body: adf(c.text),
        created: c.created,
      })),
    });
  }
  if (method === "POST" && part === "/comment") {
    const text = adfText((JSON.parse(body) as { body?: unknown }).body);
    seen.comments.push({ key: issue.key, text });
    issue.comments.push({
      id: String(10_100 + seen.comments.length),
      author: "E2E User",
      accountId: "e2e-account",
      text,
      created: new Date().toISOString(),
    });
    return send(res, 201, { id: String(10_100 + seen.comments.length) });
  }
  if (method === "GET" && part === "/transitions")
    return send(res, 200, {
      transitions: [
        { id: "31", name: "Finish", to: { name: "Done", statusCategory: { key: "done" } } },
        {
          id: "41",
          name: "Needs info",
          to: { name: "Blocked", statusCategory: { key: "indeterminate" } },
          fields: { customfield_10050: { required: true, name: "Reason" } },
        },
      ],
    });
  if (method === "POST" && part === "/transitions") {
    const id = String((JSON.parse(body) as { transition?: { id?: string } }).transition?.id ?? "");
    seen.transitions.push({ key: issue.key, id });
    if (id !== "31") return send(res, 400, { errorMessages: ["Reason is required."] });
    issue.status = "Done";
    issue.category = "done";
    return send(res, 204);
  }
  seen.unknown.push(`${method} ${path}`);
  return send(res, 404, { errorMessages: ["not in the fake"] });
}

let server: Server | undefined;

function startFake(): Promise<void> {
  return new Promise((resolve, reject) => {
    const s = createServer((req, res) => {
      let body = "";
      req.setEncoding("utf8");
      req.on("data", (chunk: string) => (body += chunk));
      req.on("end", () => {
        try {
          handle(req, body, res);
        } catch (e) {
          seen.unknown.push(`${req.method} ${req.url}: ${String(e)}`);
          send(res, 500, { errorMessages: ["the fake failed"] });
        }
      });
    });
    s.once("error", reject);
    s.listen(E2E_JIRA_PORT, "127.0.0.1", () => {
      server = s;
      resolve();
    });
  });
}

// ---- Helpers -------------------------------------------------------------------------------------------------------

/** Writes `file` as JSON through a rename, so the app's watcher never reads half of it. */
function writeJson(file: string, value: unknown) {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(`${file}.e2e-tmp`, JSON.stringify(value, null, 2));
  renameSync(`${file}.e2e-tmp`, file);
}

const readJson = (file: string): Record<string, unknown> =>
  existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>) : {};

const row = (key: string, summary: string) => $(`${WIDGET} button[title='${key}: ${summary}']`);

/** Every regular file below `dir` (symbolic links not followed; files gone meanwhile skipped). */
function filesBelow(dir: string): string[] {
  const out: string[] = [];
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of names) {
    const path = join(dir, name);
    try {
      const st = lstatSync(path);
      if (st.isDirectory()) out.push(...filesBelow(path));
      else if (st.isFile()) out.push(path);
    } catch {
      // Gone meanwhile.
    }
  }
  return out;
}

/** The forms the token could be written in: as given, and inside the Basic credentials. */
const CANARIES = [E2E_JIRA_TOKEN, BASIC];
const leaks = (text: string) => CANARIES.filter((c) => text.includes(c));

/** The app's process ids and every process below them (by their parents in /proc). */
function appTree(): { app: number[]; below: number[] } {
  const parent = new Map<number, number>();
  const app: number[] = [];
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    const pid = Number(entry);
    try {
      const status = readFileSync(`/proc/${pid}/status`, "utf8");
      parent.set(pid, Number(/^PPid:\s*(\d+)$/m.exec(status)?.[1] ?? 0));
      if (readlinkSync(`/proc/${pid}/exe`) === E2E_APPLICATION) app.push(pid);
    } catch {
      // Gone meanwhile, or another user's process.
    }
  }
  const below = [...parent.keys()].filter((pid) => {
    for (let p = parent.get(pid); p && p > 1; p = parent.get(p)) if (app.includes(p)) return true;
    return false;
  });
  return { app, below };
}

// ---- The spec ------------------------------------------------------------------------------------------------------

describe("Jira widget, issue document and token canary (T-INV-47, WA-39, SEC-14)", () => {
  before(async () => {
    await startFake();
    // The site and e-mail in the global settings (the environment's token goes to the global file's site only, D-111).
    const file = join(E2E_TMP, "config/kodare/settings.json");
    writeJson(file, { ...readJson(file), jira: { url: E2E_JIRA_SITE, email: E2E_JIRA_EMAIL } });
    await $(`.tab__label[title='${BETA}']`).click();
    await showLeftTab(B, "Jira");
  });

  after(async () => {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  });

  it("lists the user's issues from the fake Jira with the environment's token (AC-M11-05)", async () => {
    await expect(row("E2E-1", "Fix the login form")).toBeExisting({ wait: 15_000 });
    await expect(row("E2E-2", "Write the release notes")).toBeExisting();
    // Not assigned to the user: not in the built query's answer.
    await expect(row("E2E-3", "Triage the backlog")).not.toBeExisting();
    await expect(
      $(`${WIDGET} button[aria-label='Change status of E2E-1 (now In Progress)']`),
    ).toBeExisting();
    const jql = seen.jql[seen.jql.length - 1]!;
    expect(jql).toContain("assignee = currentUser()");
    expect(jql).toContain('statusCategory in ("To Do", "In Progress")');
    expect(jql).toMatch(/ORDER BY updated DESC$/);
    expect(seen.unauthorized).toBe(0);
    expect(seen.unknown).toEqual([]);
  });

  it("an issue opens as a document; a comment is previewed, then published with one request (AC-M11-08)", async () => {
    await row("E2E-1", "Fix the login form").click();
    await expect($(`${B} [role='tab'][data-doc-id='/view/jira:E2E-1']`)).toHaveAttribute(
      "aria-selected",
      "true",
      { wait: 5_000 },
    );
    await expect($(`${B} .jira-issue__title`)).toHaveText(
      expect.stringContaining("E2E-1: Fix the login form"),
      { wait: 10_000 },
    );
    await browser.waitUntil(
      async () => {
        const text = await deepText(`${B} .jira-issue`);
        return (
          text.includes("The form forgets the e-mail address.") &&
          text.includes("Looks good so far.")
        );
      },
      { timeout: 10_000, timeoutMsg: "the description or the comment is not shown" },
    );

    const box = $(`${B} .jira-issue textarea[aria-label='Comment on E2E-1']`);
    await box.setValue("Fixed in the E2E run.");
    await $(`${B} .jira-issue .reply`).$("button=Preview").click();
    await expect($(`${B} [aria-label='Preview: Comment on E2E-1']`)).toBeDisplayed({
      wait: 5_000,
    });
    // Nothing is sent before Publish.
    expect(seen.comments).toEqual([]);
    const publish = $(`${B} .jira-issue .reply .reply__send`);
    await expect(publish).toHaveText(`Publish to 127.0.0.1:${E2E_JIRA_PORT}`);
    await publish.click();
    // (A text selector takes no descendant combinator: the status is found inside the issue.)
    await expect(
      $(`${B} .jira-issue`).$("p.reply__status--done=Comment published on E2E-1."),
    ).toBeExisting({ wait: 10_000 });
    expect(seen.comments).toEqual([{ key: "E2E-1", text: "Fixed in the E2E run." }]);
    // Read again: the new comment is shown, the box is empty.
    await browser.waitUntil(
      async () => (await deepText(`${B} .jira-issue`)).includes("Fixed in the E2E run."),
      {
        timeout: 10_000,
        timeoutMsg: "the published comment is not shown after the issue was read again",
      },
    );
    await expect(box).toHaveValue("");
  });

  it("the status menu moves an issue with one request, and the list is read again (AC-M11-09)", async () => {
    await $(`${WIDGET} button[aria-label='Change status of E2E-1 (now In Progress)']`).click();
    const finish = $("[role='menuitem']*=Finish");
    await expect(finish).toBeDisplayed({ wait: 10_000 });
    await finish.click();
    await browser.waitUntil(
      async () =>
        (await $$(".notice__text").map((n) => n.getText())).includes("E2E-1 moved to Done."),
      { timeout: 10_000, timeoutMsg: "no notice that E2E-1 moved" },
    );
    expect(seen.transitions).toEqual([{ key: "E2E-1", id: "31" }]);
    // Done is not in the built query's categories: the list read again leaves E2E-1 out.
    await expect(row("E2E-1", "Fix the login form")).not.toBeExisting({ wait: 10_000 });
    await expect(row("E2E-2", "Write the release notes")).toBeExisting();
  });

  it("the project's own JQL (jira.jql, D-259) replaces the built query", async () => {
    const file = join(BETA, ".kodare/settings.json");
    writeJson(file, { ...readJson(file), jira: { jql: OWN_JQL } });
    await expect(row("E2E-3", "Triage the backlog")).toBeExisting({ wait: 15_000 });
    await expect(row("E2E-2", "Write the release notes")).not.toBeExisting();
    // Ordered newest first, as the built query is (it orders nothing itself).
    expect(seen.jql[seen.jql.length - 1]).toBe(`${OWN_JQL} ORDER BY updated DESC`);
    expect(seen.unauthorized).toBe(0);
    expect(seen.unknown).toEqual([]);
  });

  it("Settings › Jira is the set-up in steps, each done one a line; Test connection names the account (TASK-000113)", async () => {
    await $(`${B} [role='tablist'][aria-label='Right panel']`).$("button=Settings").click();
    const step = (name: string) => $(`${B} .settings section[aria-label='${name}']`);
    const text = (name: string) =>
      browser.execute(
        (sel: string) => document.querySelector(sel)?.textContent ?? "",
        `${B} .settings section[aria-label='${name}']`,
      );
    await expect(step("Step 1: Site and e-mail")).toBeExisting({ wait: 10_000 });
    await browser.waitUntil(
      async () => (await text("Step 2: API token")).includes("KODARE_JIRA_TOKEN"),
      { timeout: 10_000, timeoutMsg: "the token step does not name the environment's token" },
    );
    expect(await text("Step 1: Site and e-mail")).toContain(`jira.e2e.invalid · ${E2E_JIRA_EMAIL}`);
    expect(await text("Step 4: What to show")).toContain(`Own search: ${OWN_JQL}`);
    // Set up: no step is open, so the set-up has no field.
    await expect($(`${B} .jira-steps input`)).not.toBeExisting();
    await step("Step 1: Site and e-mail").scrollIntoView();
    await step("Step 3: Test connection").$("button=Test connection").click();
    await browser.waitUntil(
      async () => (await text("Step 3: Test connection")).includes("Connected as E2E User."),
      { timeout: 10_000, timeoutMsg: "the connection test did not name the account" },
    );
    await shot("settings-steps-done");
    // Change opens the token step alone: an empty password field (the token is never read back).
    await $(`${B} button[aria-label='Change: API token']`).click();
    await expect(step("Step 2: API token").$("input[type='password']")).toHaveValue("");
    await expect($(`${B} button[aria-label='Change: What to show']`)).toBeDisabled();
    await shot("settings-token-step");
    await step("Step 2: API token").$("button=Cancel").click();
    await expect($(`${B} .jira-steps input`)).not.toBeExisting();
    expect(seen.unauthorized).toBe(0);
  });

  it("the token never reaches a file, the app's output, the page, an IPC answer or a child (SEC-14, AC-M11-03)", async () => {
    // The IPC answers of the Jira and settings commands and the diagnostics report, as the page receives them.
    const id = await browser.execute(
      (path: string) =>
        window.__TAURI_INTERNALS__
          .invoke("project_open", { path })
          .then((r) => (r as { id: string }).id),
      BETA,
    );
    const answers = await browser.execute(async (projectId: string) => {
      const call = (cmd: string, args: Record<string, unknown>) =>
        window.__TAURI_INTERNALS__.invoke(cmd, args).then(
          (r) => JSON.stringify(r),
          (e: unknown) => `error: ${JSON.stringify(e)}`,
        );
      return {
        status: await call("jira_token_status", { projectId }),
        test: await call("jira_test", { projectId }),
        search: await call("jira_search", { projectId }),
        issue: await call("jira_issue", { key: "E2E-1", projectId }),
        comments: await call("jira_comments", { key: "E2E-1", startAt: 0, projectId }),
        transitions: await call("jira_transitions", { key: "E2E-2", projectId }),
        settings: await call("settings_load", { id: projectId }),
        diagnostics: await call("diagnostics_report", { version: "e2e" }),
      };
    }, id);
    // The token in use is the environment's (the run's store, in memory, is empty), and it works.
    expect(JSON.parse(answers.status)).toEqual({ kind: "env" });
    expect(answers.test).toContain("E2E User");
    expect(answers.search).toContain("E2E-3");
    expect(answers.issue).toContain("Fix the login form");
    expect(answers.settings).toContain("jira.e2e.invalid");
    for (const [name, text] of Object.entries(answers))
      expect({ answer: name, leaks: leaks(text) }).toEqual({ answer: name, leaks: [] });

    // The page: its markup, every shadow root (the Markdown previews) and the values of its fields.
    const page = await browser.execute(() => {
      const parts = [document.documentElement.outerHTML];
      const walk = (node: Document | ShadowRoot) => {
        for (const e of Array.from(node.querySelectorAll("*"))) {
          if (e.shadowRoot) {
            parts.push(e.shadowRoot.innerHTML);
            walk(e.shadowRoot);
          }
          if (e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement)
            parts.push(e.value);
        }
      };
      walk(document);
      return parts.join("\n");
    });
    expect(leaks(page)).toEqual([]);

    // Every file of the run: config, data, cache, state, runtime folder, HOME, the projects (`.kodare/`, the AI
    // workspace), the app's stdout and stderr.
    const files = filesBelow(E2E_TMP);
    const hits = files.filter((f) => {
      try {
        return leaks(readFileSync(f).toString("latin1")).length > 0;
      } catch {
        return false; // gone meanwhile
      }
    });
    expect(hits).toEqual([]);
    // The sweep did read the files that matter: the settings with the site, the app's output, beta's activity log
    // with the comment and the status change, beta's worklog in its AI workspace.
    const settings = join(E2E_TMP, "config/kodare/settings.json");
    expect(files).toContain(settings);
    expect(readFileSync(settings, "utf8")).toContain("jira.e2e.invalid");
    expect(files).toContain(E2E_APP_OUTPUT);
    const activity = join(BETA, ".kodare/activity.jsonl");
    expect(files).toContain(activity);
    expect(readFileSync(activity, "utf8")).toContain("E2E-1");
    expect(files.some((f) => f.startsWith(join(BETA, "workspace")))).toBe(true);

    // No child of Kodare (terminal shells, WebKit's processes) inherited the token (F-M11-S-01).
    const { app, below } = appTree();
    expect(app.length).toBeGreaterThan(0);
    let read = 0;
    for (const pid of below) {
      let environ: string;
      try {
        environ = readFileSync(`/proc/${pid}/environ`, "latin1");
      } catch {
        continue; // gone, or in WebKit's sandbox (another user namespace)
      }
      read++;
      expect({ pid, leaks: leaks(environ) }).toEqual({ pid, leaks: [] });
    }
    expect(read).toBeGreaterThan(0);
  });
});

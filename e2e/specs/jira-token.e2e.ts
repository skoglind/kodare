// No request reaches Atlassian: the settings name a site that never resolves, and the
// `test-support` build sends its Jira requests to the fake this spec runs, which answers only the
// canary token's credentials. At the end everything Kodare wrote or said is searched for the token:
// files, output, the page, IPC answers, the diagnostics report and the children's environment.
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { ago, startFakeJira, status, type FakeIssue } from "../fakeJira";
import { appPids, showLeftTab } from "../helpers";
import {
  AIWS_DIR,
  E2E_APP_OUTPUT,
  E2E_JIRA_EMAIL,
  E2E_JIRA_PORT,
  E2E_JIRA_SITE,
  E2E_JIRA_TOKEN,
  E2E_PROJECTS,
  E2E_TMP,
} from "../paths";

const BETA = E2E_PROJECTS[1]!;
const B = "[aria-label='beta']";
const WIDGET = `${B} [role='tabpanel'][id$='-jira']`;
const OWN_JQL = "project = E2E AND labels = kodare";
/** As it travels: HTTP Basic `email:token`. */
const BASIC = Buffer.from(`${E2E_JIRA_EMAIL}:${E2E_JIRA_TOKEN}`).toString("base64");

const ME = "E2E User";
const issue = (key: string, summary: string, more: Partial<FakeIssue> = {}): FakeIssue => ({
  key,
  summary,
  type: "Task",
  status: "To Do",
  category: "new",
  priority: "Medium",
  labels: [],
  description: [],
  comments: [],
  assignee: ME,
  reporter: "Ada Reviewer",
  ...more,
});

let jira: Awaited<ReturnType<typeof startFakeJira>>;
const startJira = () =>
  startFakeJira({
    port: E2E_JIRA_PORT,
    email: E2E_JIRA_EMAIL,
    token: E2E_JIRA_TOKEN,
    me: ME,
    issues: [
      issue("E2E-1", "Fix the login form", {
        status: "In Progress",
        category: "indeterminate",
        labels: ["kodare"],
        description: ["The form forgets the e-mail address."],
        comments: [{ author: "Ada Reviewer", text: "Looks good so far.", created: ago(60) }],
      }),
      issue("E2E-2", "Write the release notes"),
      issue("E2E-3", "Triage the backlog", { labels: ["kodare"], assignee: undefined }),
    ],
    lists: (jql, i) =>
      i.category !== "done" &&
      (jql.includes("assignee = currentUser()")
        ? i.assignee === ME
        : jql.startsWith(OWN_JQL) && i.labels.includes("kodare")),
    transitions: [{ id: "31", name: "Finish", to: status("Done", "done") }],
  });

/** Through a rename, so the app's watcher never reads half of it. */
function writeJson(file: string, value: unknown) {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(`${file}.e2e-tmp`, JSON.stringify(value, null, 2));
  renameSync(`${file}.e2e-tmp`, file);
}

const readJson = (file: string): Record<string, unknown> =>
  existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>) : {};

/** Its tooltip begins with the key and the summary. */
const row = (key: string, summary: string) => $(`${WIDGET} button[title^='${key} · ${summary}']`);

/** Symbolic links are not followed. */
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

/** As given, and inside the Basic credentials. */
const CANARIES = [E2E_JIRA_TOKEN, BASIC];
const leaks = (text: string) => CANARIES.filter((c) => text.includes(c));

/** The page's markup, every shadow root and the values of its fields. */
const pageText = () =>
  browser.execute(() => {
    const parts = [document.documentElement.outerHTML];
    const walk = (node: Document | ShadowRoot) => {
      for (const e of Array.from(node.querySelectorAll("*"))) {
        if (e.shadowRoot) {
          parts.push(e.shadowRoot.innerHTML);
          walk(e.shadowRoot);
        }
        if (e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement) parts.push(e.value);
      }
    };
    walk(document);
    return parts.join("\n");
  });

/** By their parents in /proc. */
function appTree(): { app: number[]; below: number[] } {
  const parent = new Map<number, number>();
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    const pid = Number(entry);
    try {
      const status = readFileSync(`/proc/${pid}/status`, "utf8");
      parent.set(pid, Number(/^PPid:\s*(\d+)$/m.exec(status)?.[1] ?? 0));
    } catch {
      // Gone meanwhile, or another user's process.
    }
  }
  const app = appPids();
  const below = [...parent.keys()].filter((pid) => {
    for (let p = parent.get(pid); p && p > 1; p = parent.get(p)) if (app.includes(p)) return true;
    return false;
  });
  return { app, below };
}

describe("the Jira token", () => {
  before(async () => {
    jira = await startJira();
    // The environment's token goes to the global file's site only.
    const file = join(E2E_TMP, "config/kodare/settings.json");
    writeJson(file, { ...readJson(file), jira: { url: E2E_JIRA_SITE, email: E2E_JIRA_EMAIL } });
    await $(`.tab__label[title='${BETA}']`).click();
    await showLeftTab(B, "Jira");
    await row("E2E-1", "Fix the login form").waitForExist({ timeout: 15_000 });
  });

  after(() => jira.stop());

  const search = (jql: string) => {
    const file = join(BETA, ".kodare/settings.json");
    writeJson(file, { ...readJson(file), jira: { jql } });
  };

  it("a refusal and a failure of Jira are said in the list, without the token", async () => {
    const said = async (text: string) => {
      // The issues read before stay, with what went wrong.
      await expect($(WIDGET)).toHaveText(expect.stringContaining(text), { wait: 15_000 });
      expect(leaks(await pageText())).toEqual([]);
    };
    jira.failWith(401);
    search(`${OWN_JQL} AND status = "To Do"`);
    await said("E-mail or token refused");
    jira.failWith(500);
    search(`${OWN_JQL} AND status = Done`);
    await said("Jira server error (500)");
    jira.failWith(null);
    search(OWN_JQL);
    await expect(row("E2E-3", "Triage the backlog")).toBeExisting({ wait: 15_000 });
  });

  it("the token never reaches a file, the app's output, the page, an IPC answer or a child", async () => {
    // As the page receives them.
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
    // The run's own store, in memory, is empty.
    expect(JSON.parse(answers.status)).toEqual({ kind: "env" });
    expect(answers.test).toContain("E2E User");
    expect(answers.search).toContain("E2E-3");
    expect(answers.issue).toContain("Fix the login form");
    expect(answers.settings).toContain("jira.e2e.invalid");
    for (const [name, text] of Object.entries(answers))
      expect({ answer: name, leaks: leaks(text) }).toEqual({ answer: name, leaks: [] });

    expect(leaks(await pageText())).toEqual([]);

    const files = filesBelow(E2E_TMP);
    const hits = files.filter((f) => {
      try {
        return leaks(readFileSync(f).toString("latin1")).length > 0;
      } catch {
        return false; // gone meanwhile
      }
    });
    expect(hits).toEqual([]);
    // The sweep did read the files that matter.
    const settings = join(E2E_TMP, "config/kodare/settings.json");
    expect(files).toContain(settings);
    expect(readFileSync(settings, "utf8")).toContain("jira.e2e.invalid");
    expect(files).toContain(E2E_APP_OUTPUT);
    expect(files.some((f) => f.startsWith(join(BETA, AIWS_DIR)))).toBe(true);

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

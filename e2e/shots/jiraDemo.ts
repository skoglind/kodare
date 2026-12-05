// The Jira demo data of the screenshot run (TASK-000133): made-up issues of a made-up project ("AUR"), served to the
// real Jira tab and issue document by a local fake, the way jira.e2e.ts does it (T-INV-47, D-264). It works only with
// the E2E build (Cargo feature `test-support`): started with `KODARE_E2E_JIRA_BASE`, that build sends every Jira
// request here instead of the configured site, and its token store is one in memory. A release build has no such
// switch, so build/site-screenshots.sh takes this picture only from a local test-support build (`--app`).
//
// The UI is the real one; the issues, people and comments are demo data. Read-only: the fake answers the requests the
// tab and the document make (who am I, the search, an issue, its comments and transitions), nothing else.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

/** Where the fake listens (the E2E suite's Jira port: one run at a time). */
export const JIRA_DEMO_PORT = 4471;
export const JIRA_DEMO_BASE = `http://127.0.0.1:${JIRA_DEMO_PORT}`;
/** The site the settings name. `.invalid` never resolves (RFC 2606): without the switch no request leaves the machine. */
export const JIRA_DEMO_SITE = "https://aurora.jira.invalid";
export const JIRA_DEMO_EMAIL = "dev@example.com";
/** Not a real token: the fake only checks that the app sends this one. */
export const JIRA_DEMO_TOKEN = ["demo", "token", "for", "screenshots"].join("-");

interface DemoComment {
  author: string;
  text: string;
  minutesAgo: number;
}

interface DemoIssue {
  key: string;
  summary: string;
  type: string;
  status: string;
  category: "new" | "indeterminate" | "done";
  priority: string;
  labels: string[];
  description: string[];
  comments: DemoComment[];
  parent?: string;
}

const ME = "Aurora Dev";

const ISSUES: DemoIssue[] = [
  {
    key: "AUR-12",
    summary: "Forecast requests fail during the morning peak",
    type: "Bug",
    status: "In Progress",
    category: "indeterminate",
    priority: "High",
    labels: ["api", "reliability"],
    description: [
      "Between 06:00 and 07:00 about one forecast request in fifty fails with 503 Service Unavailable.",
      "Aurora then falls back to the cache, which can be up to 30 minutes old.",
      "Expected: one retry before the fallback; the cache's age shown when it answers.",
    ],
    comments: [
      {
        author: "Maja Lind",
        text: "Seen from Kiruna too: three failures this week, all before 07:00.",
        minutesAgo: 1_560,
      },
      {
        author: ME,
        text: "A single retry fixes it in my tests. The change is in src/forecast.rs; a test comes next.",
        minutesAgo: 95,
      },
    ],
    parent: "AUR-3",
  },
  {
    key: "AUR-15",
    summary: "Add a --units flag (metric, imperial, locale)",
    type: "Story",
    status: "To Do",
    category: "new",
    priority: "Medium",
    labels: ["cli"],
    description: ["Users abroad want Fahrenheit and miles per hour."],
    comments: [],
  },
  {
    key: "AUR-9",
    summary: "Station report for November",
    type: "Task",
    status: "In Progress",
    category: "indeterminate",
    priority: "Medium",
    labels: ["docs"],
    description: ["A one-page PDF from the observations."],
    comments: [],
  },
  {
    key: "AUR-17",
    summary: "Show the age of a cached forecast when offline",
    type: "Story",
    status: "In Review",
    category: "indeterminate",
    priority: "Medium",
    labels: ["cli"],
    description: ["Print how old the cached forecast is when the network is down."],
    comments: [],
  },
  {
    key: "AUR-18",
    summary: "Package Aurora as an RPM",
    type: "Task",
    status: "To Do",
    category: "new",
    priority: "Low",
    labels: ["packaging"],
    description: ["A spec file for Fedora."],
    comments: [],
  },
];

const EPIC = { key: "AUR-3", summary: "Reliable forecasts offline", status: "In Progress" };

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const adf = (paragraphs: string[]) => ({
  type: "doc",
  version: 1,
  content: paragraphs.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
});

const status = (name: string, key: string) => ({ name, statusCategory: { key } });

function fields(i: DemoIssue, n: number) {
  return {
    summary: i.summary,
    status: status(i.status, i.category),
    issuetype: { name: i.type },
    priority: { name: i.priority },
    updated: ago(20 + n * 47),
    created: ago(4_000 + n * 600),
    description: adf(i.description),
    assignee: { displayName: ME },
    reporter: { displayName: "Maja Lind" },
    labels: i.labels,
    parent: i.parent
      ? {
          key: EPIC.key,
          fields: { summary: EPIC.summary, status: status(EPIC.status, "indeterminate") },
        }
      : null,
    subtasks: [],
    issuelinks: [],
  };
}

function send(res: ServerResponse, code: number, body?: unknown) {
  const text = body === undefined ? "" : JSON.stringify(body);
  res.writeHead(code, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(text),
  });
  res.end(text);
}

const BASIC = `Basic ${Buffer.from(`${JIRA_DEMO_EMAIL}:${JIRA_DEMO_TOKEN}`).toString("base64")}`;

function handle(req: IncomingMessage, res: ServerResponse) {
  if (req.headers.authorization !== BASIC)
    return send(res, 401, { errorMessages: ["Client must be authenticated"] });
  const path = new URL(req.url ?? "/", JIRA_DEMO_BASE).pathname;
  const method = req.method ?? "GET";
  if (method === "GET" && path === "/rest/api/3/myself")
    return send(res, 200, { accountId: "demo-account", displayName: ME });
  if (method === "POST" && path === "/rest/api/3/search/jql")
    return send(res, 200, {
      issues: ISSUES.map((i, n) => ({ key: i.key, fields: fields(i, n) })),
      isLast: true,
    });
  const m = /^\/rest\/api\/3\/issue\/([A-Z0-9]+-[0-9]+)(\/comment|\/transitions)?$/.exec(path);
  const n = m ? ISSUES.findIndex((i) => i.key === m[1]) : -1;
  const issue = ISSUES[n];
  if (!m || !issue || method !== "GET")
    return send(res, 404, { errorMessages: ["Not in the demo data"] });
  if (!m[2]) return send(res, 200, { key: issue.key, fields: fields(issue, n) });
  if (m[2] === "/comment") {
    const newest = [...issue.comments].reverse();
    return send(res, 200, {
      startAt: 0,
      maxResults: 100,
      total: newest.length,
      comments: newest.map((c, k) => ({
        id: String(10_000 + k),
        author: { displayName: c.author, accountId: `demo-${k}` },
        body: adf([c.text]),
        created: ago(c.minutesAgo),
      })),
    });
  }
  return send(res, 200, {
    transitions: [
      { id: "21", name: "Review", to: status("In Review", "indeterminate") },
      { id: "31", name: "Done", to: status("Done", "done") },
    ],
  });
}

let server: Server | undefined;

/** Starts the fake on 127.0.0.1. */
export function startJiraDemo(): Promise<void> {
  return new Promise((resolve, reject) => {
    const s = createServer((req, res) => {
      req.resume();
      req.on("end", () => handle(req, res));
    });
    s.once("error", reject);
    s.listen(JIRA_DEMO_PORT, "127.0.0.1", () => {
      server = s;
      resolve();
    });
  });
}

/** Stops it (nothing when it does not run). */
export function stopJiraDemo(): Promise<void> {
  return new Promise((resolve) => {
    if (!server) return resolve();
    server.close(() => resolve());
    server.closeAllConnections();
    server = undefined;
  });
}

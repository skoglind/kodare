// A Jira Cloud on 127.0.0.1 that answers with the issues it is given. Only a build with the Cargo
// feature `test-support`, started with `KODARE_E2E_JIRA_BASE`, sends its Jira requests here.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

export interface FakeIssue {
  key: string;
  summary: string;
  type: string;
  status: string;
  category: "new" | "indeterminate" | "done";
  priority: string;
  labels: string[];
  /** One text per paragraph. */
  description: string[];
  comments: { author: string; text: string; created: string }[];
  assignee?: string;
  reporter: string;
  parent?: { key: string; summary: string; status: string };
}

interface Site {
  port: number;
  /** Any other credentials are refused, as Jira refuses them. */
  email: string;
  token: string;
  me: string;
  issues: FakeIssue[];
  lists(jql: string, issue: FakeIssue): boolean;
  /** As Jira lists them, with the fields each one demands. */
  transitions: { id: string; name: string; to: ReturnType<typeof status>; fields?: unknown }[];
}

export const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
export const status = (name: string, key: FakeIssue["category"]) => ({
  name,
  statusCategory: { key },
});

const adf = (paragraphs: string[]) => ({
  type: "doc",
  version: 1,
  content: paragraphs.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
});

const fields = (i: FakeIssue, n: number) => ({
  summary: i.summary,
  status: status(i.status, i.category),
  issuetype: { name: i.type },
  priority: { name: i.priority },
  updated: ago(20 + n * 47),
  created: ago(4_000 + n * 600),
  description: i.description.length > 0 ? adf(i.description) : null,
  assignee: i.assignee ? { displayName: i.assignee } : null,
  reporter: { displayName: i.reporter },
  labels: i.labels,
  parent: i.parent && {
    key: i.parent.key,
    fields: { summary: i.parent.summary, status: status(i.parent.status, "indeterminate") },
  },
  subtasks: [],
  issuelinks: [],
});

export async function startFakeJira(site: Site) {
  let failing: number | null = null;
  const basic = `Basic ${Buffer.from(`${site.email}:${site.token}`).toString("base64")}`;

  /** [status, body] */
  function answer(req: IncomingMessage, body: string): [number, unknown?] {
    if (req.headers.authorization !== basic)
      return [401, { errorMessages: ["Client must be authenticated"] }];
    if (failing !== null) return [failing, { errorMessages: ["Jira is told to fail"] }];
    const { pathname: path } = new URL(req.url ?? "/", "http://127.0.0.1");
    const wanted = `${req.method} ${path.replace(/^\/rest\/api\/3\//, "")}`;
    if (wanted === "GET myself") return [200, { accountId: "me", displayName: site.me }];
    if (wanted === "POST search/jql") {
      const jql = String((JSON.parse(body) as { jql?: string }).jql ?? "");
      const issues = site.issues
        .map((i, n) => ({ i, issue: { key: i.key, fields: fields(i, n) } }))
        .filter(({ i }) => site.lists(jql, i));
      return [200, { issues: issues.map(({ issue }) => issue), isLast: true }];
    }
    const m = /^(GET) issue\/([A-Z0-9]+-\d+)(?:\/(comment|transitions))?$/.exec(wanted);
    const n = site.issues.findIndex((i) => i.key === m?.[2]);
    const issue = site.issues[n];
    if (issue)
      switch (`${m![1]} ${m![3] ?? ""}`) {
        case "GET ":
          return [200, { key: issue.key, fields: fields(issue, n) }];
        case "GET comment": {
          const comments = issue.comments.map((c, k) => ({
            id: String(10_000 + k),
            author: { displayName: c.author, accountId: `account-${c.author}` },
            body: adf([c.text]),
            created: c.created,
          }));
          const total = comments.length;
          return [200, { startAt: 0, maxResults: 100, total, comments: comments.reverse() }];
        }
        case "GET transitions":
          return [200, { transitions: site.transitions }];
      }
    return [404, { errorMessages: ["Issue does not exist"] }];
  }

  const server = createServer((req, res: ServerResponse) => {
    const parts: Buffer[] = [];
    req.on("data", (part: Buffer) => parts.push(part));
    req.on("end", () => {
      let [code, body]: [number, unknown?] = [500, { errorMessages: ["the fake failed"] }];
      try {
        [code, body] = answer(req, Buffer.concat(parts).toString("utf8"));
      } catch {
        // Answered as a failure of the server.
      }
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(body === undefined ? "" : JSON.stringify(body));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject).listen(site.port, "127.0.0.1", resolve);
  });
  return {
    /** Every request after it, until null. */
    failWith(code: number | null) {
      failing = code;
    },
    async stop() {
      const closed = new Promise((resolve) => server.close(resolve));
      server.closeAllConnections();
      await closed;
    },
  };
}

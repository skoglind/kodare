// Made-up issues of a made-up project ("AUR") for the real Jira tab.
import { ago, startFakeJira, status, type FakeIssue } from "../fakeJira";

/** The E2E suite's Jira port: one run at a time. */
export const JIRA_DEMO_PORT = 4471;
export const JIRA_DEMO_BASE = `http://127.0.0.1:${JIRA_DEMO_PORT}`;
/** `.invalid` never resolves (RFC 2606): without the switch no request leaves the machine. */
export const JIRA_DEMO_SITE = "https://aurora.jira.invalid";
export const JIRA_DEMO_EMAIL = "dev@example.com";
/** Not a real token: the fake only checks that the app sends this one. */
export const JIRA_DEMO_TOKEN = ["demo", "token", "for", "screenshots"].join("-");

const ME = "Aurora Dev";

const ISSUES: FakeIssue[] = [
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
    assignee: ME,
    reporter: "Maja Lind",
    comments: [
      {
        author: "Maja Lind",
        text: "Seen from Kiruna too: three failures this week, all before 07:00.",
        created: ago(1_560),
      },
      {
        author: ME,
        text: "A single retry fixes it in my tests. The change is in src/forecast.rs; a test comes next.",
        created: ago(95),
      },
    ],
    parent: { key: "AUR-3", summary: "Reliable forecasts offline", status: "In Progress" },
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
    assignee: ME,
    reporter: "Maja Lind",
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
    assignee: ME,
    reporter: "Maja Lind",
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
    assignee: ME,
    reporter: "Maja Lind",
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
    assignee: ME,
    reporter: "Maja Lind",
    comments: [],
  },
];

export const startJiraDemo = () =>
  startFakeJira({
    port: JIRA_DEMO_PORT,
    email: JIRA_DEMO_EMAIL,
    token: JIRA_DEMO_TOKEN,
    me: ME,
    issues: ISSUES,
    lists: () => true,
    transitions: [
      { id: "21", name: "Review", to: status("In Review", "indeterminate") },
      { id: "31", name: "Done", to: status("Done", "done") },
    ],
  });

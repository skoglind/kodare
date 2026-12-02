// T-M11-04 — a Jira issue as a document (AC-M11-08); comments previewed and published once (AC-M11-12, T-SAFE-04).
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { JiraIssueView, issueKeyOfLink, joinComments, sizeText } from "./JiraIssueView";
import { forgetViews } from "./viewState";
import type { JiraComment, JiraIssueDetail, JiraIssueResult } from "../../ipc/types";
import { remoteTitles } from "../../state/remoteTitles";

// Remote documents keep their state per project (T-INV-06): every test starts without it.
afterEach(() => {
  for (const id of ["p1", "restored"]) forgetViews(id);
});

/** The details (T-INV-41) of an issue that has none. */
const EXTRA = {
  issueType: "",
  priority: "",
  assignee: "",
  reporter: "",
  labels: [] as string[],
  parent: null,
  subtasks: [],
  links: [],
  attachments: [],
  due: "",
  created: "",
  updated: "",
  commentsTotal: 0,
  commentsFailed: null,
} satisfies Partial<JiraIssueDetail>;

/** A whole issue for the T-INV-41 tests. */
const detail = (over: Partial<JiraIssueDetail> = {}): JiraIssueDetail => ({
  key: "ABC-7",
  summary: "Fix the login",
  status: "In Progress",
  category: "indeterminate",
  description: "",
  url: "https://acme.atlassian.net/browse/ABC-7",
  comments: [],
  moreComments: false,
  ...EXTRA,
  ...over,
});

const comment = (i: number): JiraComment => ({
  id: `${1000 + i}`,
  author: `P${i}`,
  created: "2026-11-27T10:00:00.000+0100",
  body: `c${i}`,
});

describe("JiraIssueView details, copy and links (T-INV-41)", () => {
  it("shows the details; parent, subtasks and links open their issue; attachments open in the browser", async () => {
    const openIssue = vi.fn();
    const openUrl = vi.fn(async () => undefined);
    const issue = detail({
      issueType: "Bug",
      priority: "High",
      assignee: "",
      reporter: "Ada‮",
      labels: ["backend"],
      due: "2026-12-24",
      parent: { key: "ABC-1", summary: "Epic <b>x</b>", status: "To Do", category: "new" },
      subtasks: [{ key: "ABC-8", summary: "Sub", status: "Done", category: "done" }],
      links: [
        {
          relation: "is blocked by",
          issue: { key: "XY-3", summary: "Other", status: "", category: "" },
        },
      ],
      attachments: [
        { name: "log.txt", size: 2048, url: "https://acme.atlassian.net/att/1" },
        { name: "far.png", size: 0, url: "" },
      ],
    });
    render(
      <JiraIssueView
        projectId="p1"
        issueKey="ABC-7"
        openIssue={openIssue}
        services={{ issue: async () => ({ kind: "issue", issue }), openUrl, notify: vi.fn() }}
      />,
    );
    const details = await screen.findByRole("region", { name: "Details" });
    expect(details).toHaveTextContent("TypeBug");
    expect(details).toHaveTextContent("PriorityHigh");
    expect(details).toHaveTextContent("AssigneeUnassigned");
    expect(details).toHaveTextContent("ReporterAda�"); // hidden characters made visible
    expect(details).toHaveTextContent("Due2026-12-24");
    expect(details.querySelector("b")).toBeNull();
    fireEvent.click(within(details).getByRole("button", { name: "ABC-1: Epic <b>x</b>" }));
    fireEvent.click(within(details).getByRole("button", { name: "ABC-8: Sub" }));
    fireEvent.click(within(details).getByRole("button", { name: "XY-3: Other" }));
    expect(openIssue.mock.calls).toEqual([["ABC-1"], ["ABC-8"], ["XY-3"]]);
    expect(details).toHaveTextContent("is blocked by XY-3: Other");
    expect(details).toHaveTextContent("log.txt (2.0 KB)");
    const opens = within(details).getAllByRole("button", { name: /^Open .* in the browser$/ });
    fireEvent.click(opens[0]!);
    // An attachment without a link on the site opens the issue page.
    fireEvent.click(opens[1]!);
    expect(openUrl.mock.calls).toEqual([
      ["https://acme.atlassian.net/att/1"],
      ["https://acme.atlassian.net/browse/ABC-7"],
    ]);
  });

  it("Copy ▾ copies the key, the link, a branch name and the issue as Markdown, with a notice", async () => {
    const copy = vi.fn(async (_text: string) => undefined);
    const notify = vi.fn();
    const issue = detail({ description: "Steps \\*1\\*", issueType: "Bug" });
    render(
      <JiraIssueView
        projectId="p1"
        issueKey="ABC-7"
        services={{
          issue: async () => ({ kind: "issue", issue }),
          openUrl: vi.fn(),
          notify,
          copy,
        }}
      />,
    );
    const button = await screen.findByRole("button", { name: "Copy ▾" });
    const open = () => act(async () => fireEvent.click(button));
    for (const label of ["Copy key", "Copy link", "Copy branch name", "Copy as Markdown"]) {
      await open();
      await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: label })));
    }
    expect(copy.mock.calls.map((c) => c[0])).toEqual([
      "ABC-7",
      "https://acme.atlassian.net/browse/ABC-7",
      "ABC-7-fix-the-login",
      "# ABC-7: Fix the login\n\nhttps://acme.atlassian.net/browse/ABC-7\n\nStatus: In Progress · Type: Bug\n\nSteps \\*1\\*\n",
    ]);
    expect(notify).toHaveBeenCalledWith("Copied the key ABC-7.", "info");
    expect(screen.queryByRole("menuitem", { name: "Open in browser" })).toBeNull();
  });

  it("a link to an issue on the same site opens its document; others go to the browser", () => {
    const own = "https://acme.atlassian.net/browse/ABC-7";
    expect(issueKeyOfLink("https://acme.atlassian.net/browse/XY-12", own)).toBe("XY-12");
    expect(issueKeyOfLink("https://acme.atlassian.net/browse/XY-12/", own)).toBe("XY-12");
    expect(issueKeyOfLink("https://acme.atlassian.net/browse/XY-12?focused=1", own)).toBe("XY-12");
    expect(issueKeyOfLink("https://evil.example/browse/XY-12", own)).toBeNull();
    expect(issueKeyOfLink("http://acme.atlassian.net/browse/XY-12", own)).toBeNull();
    expect(issueKeyOfLink("https://u:p@acme.atlassian.net/browse/XY-12", own)).toBeNull();
    expect(issueKeyOfLink("https://acme.atlassian.net/browse/xy-12", own)).toBeNull();
    expect(issueKeyOfLink("https://acme.atlassian.net/wiki/x", own)).toBeNull();
    expect(issueKeyOfLink("not a url", own)).toBeNull();
    // A site under a path keeps its prefix.
    expect(issueKeyOfLink("https://x.org/jira/browse/AB-1", "https://x.org/jira/browse/B-2")).toBe(
      "AB-1",
    );
    expect(issueKeyOfLink("https://x.org/browse/AB-1", "https://x.org/jira/browse/B-2")).toBeNull();
  });

  it("sizeText() and joinComments()", () => {
    expect([sizeText(1), sizeText(12), sizeText(2048), sizeText(5 * 1024 * 1024)]).toEqual([
      "1 byte",
      "12 bytes",
      "2.0 KB",
      "5.0 MB",
    ]);
    const joined = joinComments([comment(1), comment(2)], [comment(2), comment(3)]);
    expect(joined.map((c) => c.id)).toEqual(["1001", "1002", "1003"]);
  });

  it("Load older comments reads the next page, puts it first and says how many are shown", async () => {
    const comments = vi.fn(async (_key: string, startAt: number) => ({
      kind: "comments" as const,
      page: {
        comments: startAt === 2 ? [comment(0), comment(1)] : [],
        total: 4,
        more: false,
      },
    }));
    const issue = detail({
      comments: [comment(2), comment(3)],
      moreComments: true,
      commentsTotal: 4,
    });
    render(
      <JiraIssueView
        projectId="p1"
        issueKey="ABC-7"
        services={{
          issue: async () => ({ kind: "issue", issue }),
          comments,
          openUrl: vi.fn(),
          notify: vi.fn(),
        }}
      />,
    );
    const section = await screen.findByRole("region", { name: "Comments" });
    expect(section).toHaveTextContent("Showing the newest 2 of 4 comments.");
    const button = within(section).getByRole("button", { name: "Load older comments" });
    button.focus();
    await act(async () => fireEvent.click(button));
    expect(comments).toHaveBeenCalledWith("ABC-7", 2, "p1");
    const authors = [...section.querySelectorAll(".comment__author")].map((a) => a.textContent);
    expect(authors).toEqual(["P0", "P1", "P2", "P3"]);
    expect(within(section).queryByRole("button", { name: "Load older comments" })).toBeNull();
    // The button is gone: the focus is on the heading, not lost (T-UX-01).
    await waitFor(() =>
      expect(document.activeElement).toBe(within(section).getByRole("heading", { level: 3 })),
    );
  });

  it("comments that could not be read are said; a failed older page is a notice", async () => {
    const notify = vi.fn();
    const issue = detail({ commentsFailed: "Jira had a server error (502)" });
    render(
      <JiraIssueView
        projectId="p1"
        issueKey="ABC-7"
        services={{ issue: async () => ({ kind: "issue", issue }), openUrl: vi.fn(), notify }}
      />,
    );
    const section = await screen.findByRole("region", { name: "Comments" });
    expect(within(section).getByRole("alert")).toHaveTextContent(
      "Could not read the comments: Jira had a server error (502).",
    );
    expect(section).not.toHaveTextContent("No comments.");
  });
});

describe("JiraIssueView", () => {
  it("shows key, summary, status, the description and a browser link; refreshes", async () => {
    const issue = vi.fn(async () => ({
      kind: "issue" as const,
      issue: {
        key: "ABC-7",
        summary: "Fix <b>it</b>",
        status: "To Do",
        category: "new",
        description: "Some **bold** text",
        url: "https://acme.atlassian.net/browse/ABC-7",
        comments: [],
        moreComments: false,
        ...EXTRA,
      },
    }));
    const openUrl = vi.fn(async () => undefined);
    render(
      <JiraIssueView
        projectId="p1"
        issueKey="ABC-7"
        services={{ issue, openUrl, notify: vi.fn() }}
      />,
    );
    const title = await screen.findByRole("heading", { name: "ABC-7: Fix <b>it</b>" });
    expect(title.querySelector("b")).toBeNull();
    expect(screen.getByText("To Do")).toHaveClass("jira__status--new");
    fireEvent.click(screen.getByRole("link", { name: "Open in browser" }));
    expect(openUrl).toHaveBeenCalledWith("https://acme.atlassian.net/browse/ABC-7");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Refresh" })));
    expect(issue).toHaveBeenCalledTimes(2);
  });

  it("not configured and failures are said; Open Jira settings (T-INV-38, WA-29)", async () => {
    const openSettings = vi.fn();
    render(
      <JiraIssueView
        projectId="p1"
        issueKey="ABC-7"
        services={{
          issue: async () => ({ kind: "notConfigured", missing: ["jira.url"], refused: [] }),
          openUrl: vi.fn(),
          notify: vi.fn(),
          openSettings,
        }}
      />,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Jira is not set up for this project: the site is missing",
    );
    fireEvent.click(screen.getByRole("button", { name: "Open Jira settings" }), { detail: 1 });
    expect(openSettings).toHaveBeenCalledWith("p1", false);
    fireEvent.click(screen.getByRole("button", { name: "Open Jira settings" }), { detail: 0 });
    expect(openSettings).toHaveBeenLastCalledWith("p1", true);
  });

  it("a refused token offers the settings; another failure does not", async () => {
    const answers = [
      { kind: "failed" as const, error: { kind: "unauthorized" as const }, message: "401" },
      {
        kind: "failed" as const,
        error: { kind: "server" as const, status: 502 },
        message: "Jira answered 502",
      },
    ];
    const services = {
      issue: async () => answers.shift()!,
      openUrl: vi.fn(),
      notify: vi.fn(),
      openSettings: vi.fn(),
    };
    const first = render(<JiraIssueView projectId="p1" issueKey="ABC-7" services={services} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("401");
    expect(screen.getByRole("button", { name: "Open Jira settings" })).toBeInTheDocument();
    first.unmount();
    forgetViews("p1");
    render(<JiraIssueView projectId="p1" issueKey="ABC-7" services={services} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("502");
    expect(screen.queryByRole("button", { name: "Open Jira settings" })).toBeNull();
  });

  it("Refresh says it is reading, the bar when the issue was read; the tab gets its title (WA-23)", async () => {
    let answer!: (r: JiraIssueResult) => void;
    const issue = vi.fn(() => new Promise<JiraIssueResult>((r) => (answer = r)));
    const result: JiraIssueResult = {
      kind: "issue",
      issue: {
        key: "ABC-7",
        summary: "Fix <b>it</b>",
        status: "To Do",
        category: "new",
        description: "",
        url: "https://x/browse/ABC-7",
        comments: [],
        moreComments: false,
        ...EXTRA,
      },
    };
    render(
      <JiraIssueView
        projectId="p1"
        issueKey="ABC-7"
        services={{ issue, openUrl: vi.fn(), notify: vi.fn() }}
      />,
    );
    expect(screen.getByRole("button", { name: "Refreshing…" })).toHaveAttribute(
      "aria-busy",
      "true",
    );
    await act(async () => answer(result));
    expect(screen.getByRole("button", { name: "Refresh" })).toHaveAttribute("aria-busy", "false");
    expect(screen.getByText("read just now")).toHaveAttribute(
      "title",
      expect.stringMatching(/^Read at /),
    );
    expect(remoteTitles.getState().byProject.p1?.["jira:ABC-7"]).toBe("Fix <b>it</b>");
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(screen.getByRole("button", { name: "Refreshing…" })).toBeInTheDocument();
    // The issue stays shown while it is read again.
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("ABC-7");
    await act(async () => answer(result));
    expect(screen.getByRole("button", { name: "Refresh" })).toBeInTheDocument();
  });

  it("a site only the project's file names asks for confirmation in Settings (J4)", async () => {
    render(
      <JiraIssueView
        projectId="p1"
        issueKey="ABC-7"
        services={{
          issue: async () => ({ kind: "unconfirmed", host: "evil.example" }),
          openUrl: vi.fn(),
          notify: vi.fn(),
        }}
      />,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "the Jira site evil.example comes from this project's file; confirm it in Settings › Jira first.",
    );
  });
});

describe("a status change elsewhere (F-M11-R-03)", () => {
  it("reloads the open document of that issue, not of another", async () => {
    let fire: (key: string) => void = () => undefined;
    const issue = vi.fn(async () => ({
      kind: "issue" as const,
      issue: {
        key: "ABC-7",
        summary: "s",
        status: "To Do",
        category: "new",
        description: "",
        url: "https://x/browse/ABC-7",
        comments: [],
        moreComments: false,
        ...EXTRA,
      },
    }));
    render(
      <JiraIssueView
        projectId="p1"
        issueKey="ABC-7"
        services={{
          issue,
          openUrl: vi.fn(),
          notify: vi.fn(),
          onChanged: (l) => {
            fire = l;
            return () => undefined;
          },
        }}
      />,
    );
    await screen.findByRole("heading", { level: 2 });
    await act(async () => fire("ABC-8"));
    expect(issue).toHaveBeenCalledTimes(1);
    await act(async () => fire("ABC-7"));
    expect(issue).toHaveBeenCalledTimes(2);
  });
});

describe("a status change from the document (T-INV-42, WA-26)", () => {
  it("names the issue in the menu; after an unclear failure the issue is read again", async () => {
    const issue = vi.fn(async () => ({
      kind: "issue" as const,
      issue: {
        key: "ABC-7",
        summary: "Fix it",
        status: "To Do",
        category: "new",
        description: "",
        url: "https://x/browse/ABC-7",
        comments: [],
        moreComments: false,
        ...EXTRA,
      },
    }));
    const notify = vi.fn();
    const changed = vi.fn();
    const transition = vi.fn(async () => ({
      kind: "notMoved" as const,
      message: "Jira had a server error (504)",
      status: "To Do",
    }));
    render(
      <JiraIssueView
        projectId="p1"
        issueKey="ABC-7"
        services={{
          issue,
          openUrl: vi.fn(),
          notify,
          changed,
          transition,
          transitions: async () => ({
            kind: "transitions",
            transitions: [
              { id: "21", name: "Start", to: "In Progress", toCategory: "", requiredFields: [] },
            ],
          }),
        }}
      />,
    );
    await screen.findByRole("heading", { level: 2 });
    const button = screen.getByRole("button", { name: "Change status…" });
    await act(async () => fireEvent.click(button));
    const menu = screen.getByRole("menu", { name: "Change status of ABC-7" });
    expect(menu).toHaveTextContent("ABC-7: Fix it");
    await act(async () => fireEvent.click(within(menu).getByRole("menuitem", { name: /Start/ })));
    expect(transition).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(
      "ABC-7 was not moved: the request failed (Jira had a server error (504)) and Jira still shows it as To Do.",
      "warning",
    );
    expect(changed).toHaveBeenCalledWith("ABC-7");
    expect(issue).toHaveBeenCalledTimes(2);
  });
});

describe("a restored issue tab (F-M11-S-03)", () => {
  it("waits for a click before it asks Jira", async () => {
    const { viewsOf } = await import("./viewState");
    viewsOf("restored").heldPages.add("view:jira:ABC-9");
    const issue = vi.fn(async () => ({
      kind: "notConfigured" as const,
      missing: ["jira.url"],
      refused: [],
    }));
    render(
      <JiraIssueView
        projectId="restored"
        issueKey="ABC-9"
        services={{ issue, openUrl: vi.fn(), notify: vi.fn() }}
      />,
    );
    expect(issue).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Load issue" })));
    expect(issue).toHaveBeenCalledTimes(1);
  });
});

describe("JiraIssueView comments (T-CHG-14)", () => {
  const withComments = (n: number, more = false) =>
    vi.fn(async () => ({
      kind: "issue" as const,
      issue: {
        key: "ABC-7",
        summary: "S",
        status: "To Do",
        category: "new",
        description: "",
        url: "https://acme.atlassian.net/browse/ABC-7",
        comments: Array.from({ length: n }, (_, i) => ({
          id: `${i}`,
          author: `<b>P${i}</b>`,
          created: "2026-11-27T10:00:00.000+0100",
          body: `c${i}`,
        })),
        moreComments: more,
        ...EXTRA,
        commentsTotal: more ? n + 40 : n,
      },
    }));

  const box = () => screen.getByRole("textbox", { name: "Comment on ABC-7" });
  const preview = () => screen.getByRole("button", { name: "Preview" });
  const publish = () => screen.getByRole("button", { name: "Publish to acme.atlassian.net" });

  it("a tab switch keeps the typed comment and shows the issue at once; a failed refresh keeps it (T-INV-06)", async () => {
    const issue = withComments(1, false);
    const services = {
      issue,
      comment: vi.fn(async () => ({ kind: "posted" as const })),
      openUrl: vi.fn(),
      notify: vi.fn(),
    };
    const first = render(<JiraIssueView projectId="p1" issueKey="ABC-7" services={services} />);
    fireEvent.change(await screen.findByRole("textbox", { name: "Comment on ABC-7" }), {
      target: { value: "Half a comment" },
    });
    first.unmount();
    issue.mockRejectedValueOnce(new Error("offline"));
    render(<JiraIssueView projectId="p1" issueKey="ABC-7" services={services} />);
    expect(screen.queryByText("Loading…")).toBeNull();
    expect(box()).toHaveValue("Half a comment");
    await act(async () => undefined);
    expect(issue).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not refresh ABC-7: offline. Showing what was read before.",
    );
    expect(box()).toHaveValue("Half a comment");
  });

  it("lists the comments; a comment is previewed, then published once on its button (H5, T-SAFE-04)", async () => {
    const issue = withComments(2, true);
    const comment = vi.fn(async () => ({ kind: "posted" as const }));
    const commentPreview = vi.fn(async (t: string) => `rendered: ${t}`);
    render(
      <JiraIssueView
        projectId="p1"
        issueKey="ABC-7"
        services={{ issue, comment, commentPreview, openUrl: vi.fn(), notify: vi.fn() }}
      />,
    );
    const section = await screen.findByRole("region", { name: "Comments" });
    expect(issue).toHaveBeenCalledWith("ABC-7", "p1"); // the document's own project (S-C3)
    expect(section).toHaveTextContent("<b>P0</b>");
    expect(section.querySelector(".comment__author b")).toBeNull();
    expect(section).toHaveTextContent("Showing the newest 2 of 42 comments.");
    expect(preview()).toBeDisabled();
    fireEvent.change(box(), { target: { value: "Done here" } });
    // Enter and Ctrl+Enter never post; Ctrl+Enter opens the preview.
    fireEvent.keyDown(box(), { key: "Enter" });
    await act(async () => fireEvent.keyDown(box(), { key: "Enter", ctrlKey: true }));
    expect(comment).not.toHaveBeenCalled();
    const shown = screen.getByRole("region", { name: "Preview: Comment on ABC-7" });
    expect(commentPreview).toHaveBeenCalledWith("Done here");
    // Rendered by the same sanitized preview as the issue's comments (in its shadow root).
    const md = await within(shown).findByRole("document", {
      name: "Preview of ABC-7 comment preview",
    });
    await waitFor(() => expect(md.shadowRoot?.textContent).toContain("rendered: Done here"));
    expect(shown).toHaveFocus();
    // Keys in the preview do not publish either.
    fireEvent.keyDown(shown, { key: "Enter" });
    fireEvent.keyDown(shown, { key: "Enter", ctrlKey: true });
    expect(comment).not.toHaveBeenCalled();
    // A double click is one POST.
    await act(async () => {
      fireEvent.click(publish());
      fireEvent.click(screen.getByRole("button", { name: /Publish/ }));
    });
    expect(comment).toHaveBeenCalledTimes(1);
    expect(comment).toHaveBeenCalledWith("ABC-7", "Done here", "p1");
    expect(box()).toHaveValue("");
    expect(screen.getByRole("status")).toHaveTextContent("Comment published on ABC-7.");
    expect(issue).toHaveBeenCalledTimes(2);
  });

  it("Edit and Escape go back to the text without posting", async () => {
    const comment = vi.fn(async () => ({ kind: "posted" as const }));
    render(
      <JiraIssueView
        projectId="p1"
        issueKey="ABC-7"
        services={{ issue: withComments(0), comment, openUrl: vi.fn(), notify: vi.fn() }}
      />,
    );
    fireEvent.change(await screen.findByRole("textbox", { name: "Comment on ABC-7" }), {
      target: { value: "Line 1\n<b>x</b>" },
    });
    fireEvent.click(preview());
    // Without a renderer the exact text is shown as plain text.
    const shown = screen.getByRole("region", { name: "Preview: Comment on ABC-7" });
    expect(shown.querySelector("pre")).toHaveTextContent("Line 1 <b>x</b>");
    expect(shown.querySelector("b")).toBeNull();
    fireEvent.keyDown(shown, { key: "Escape" });
    expect(box()).toHaveValue("Line 1\n<b>x</b>");
    fireEvent.click(preview());
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(box()).toHaveValue("Line 1\n<b>x</b>");
    expect(comment).not.toHaveBeenCalled();
  });

  it("a refused comment keeps the text and says why", async () => {
    const comment = vi.fn(async () => ({
      kind: "failed" as const,
      error: { kind: "rejected" as const, status: 403, message: "No permission" },
      message: "No permission",
    }));
    render(
      <JiraIssueView
        projectId="p1"
        issueKey="ABC-7"
        services={{ issue: withComments(0), comment, openUrl: vi.fn(), notify: vi.fn() }}
      />,
    );
    await screen.findByRole("textbox", { name: "Comment on ABC-7" });
    expect(screen.getByRole("region", { name: "Comments" })).toHaveTextContent("No comments.");
    fireEvent.change(box(), { target: { value: "Hi" } });
    fireEvent.click(preview());
    await act(async () => fireEvent.click(publish()));
    expect(box()).toHaveValue("Hi");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Not published: No permission. The text is kept.",
    );
    expect(comment).toHaveBeenCalledTimes(1);
  });

  it("an unknown result keeps the text, says to check the issue and warns in the next preview", async () => {
    const comment = vi.fn(async () => ({ kind: "unknown" as const, message: "no answer in time" }));
    render(
      <JiraIssueView
        projectId="p1"
        issueKey="ABC-7"
        services={{ issue: withComments(0), comment, openUrl: vi.fn(), notify: vi.fn() }}
      />,
    );
    fireEvent.change(await screen.findByRole("textbox", { name: "Comment on ABC-7" }), {
      target: { value: "Hi" },
    });
    fireEvent.click(preview());
    await act(async () => fireEvent.click(publish()));
    expect(box()).toHaveValue("Hi");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Result unknown — check ABC-7 on acme.atlassian.net before posting again",
    );
    expect(comment).toHaveBeenCalledTimes(1);
    fireEvent.click(preview());
    expect(screen.getByRole("alert")).toHaveTextContent(
      "An earlier attempt may already have posted this text.",
    );
  });

  it("a comment found on the issue after a failure counts as posted", async () => {
    const issue = withComments(0);
    const comment = vi.fn(async () => ({
      kind: "foundAfterFailure" as const,
      message: "no answer in time",
    }));
    render(
      <JiraIssueView
        projectId="p1"
        issueKey="ABC-7"
        services={{ issue, comment, openUrl: vi.fn(), notify: vi.fn() }}
      />,
    );
    fireEvent.change(await screen.findByRole("textbox", { name: "Comment on ABC-7" }), {
      target: { value: "Hi" },
    });
    fireEvent.click(preview());
    await act(async () => fireEvent.click(publish()));
    expect(box()).toHaveValue("");
    expect(screen.getByRole("status")).toHaveTextContent("it was not sent again");
    expect(issue).toHaveBeenCalledTimes(2);
  });
});

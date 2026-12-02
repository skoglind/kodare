// T-CHG-13 — a pull request as a document (D-098): head, description, reviews, threads with file links or diff, reply
// and resolve on GitHub only after a preview / confirmation, one call each (T-SAFE-04); a failed reply keeps the text;
// truncated lists say "N of M" (S-F1).
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GithubWrite, PrCheck, PullRequest, PullRequestResult } from "../../ipc/types";
import {
  PullRequestView,
  checkClass,
  checkoutCommand,
  checksState,
  checksSummary,
  mergeableText,
  orderChecks,
  reviewDecisionText,
  stateClass,
  verdictClass,
  type PullRequestServices,
} from "./PullRequestView";
import { remoteTitles } from "../../state/remoteTitles";
import { forgetViews, viewsOf } from "./viewState";

// Mermaid is imported only when a diagram is drawn (SEC-02: never for pull-request text).
const { mermaidLoaded } = vi.hoisted(() => ({ mermaidLoaded: vi.fn() }));
vi.mock("mermaid", () => {
  mermaidLoaded();
  return { default: { initialize: vi.fn(), render: vi.fn() } };
});

const OID_A = "a".repeat(40);
const OID_B = "b".repeat(40);

const PR: PullRequest = {
  repo: "octo/hello",
  number: 7,
  title: "Fix <i>it</i>",
  body: "The **description**<script>alert(1)</script>",
  url: "https://github.com/octo/hello/pull/7",
  state: "OPEN",
  draft: false,
  author: "ann",
  headRef: "fix",
  baseRef: "main",
  cloneUrl: "https://github.com/octo/hello.git",
  sshUrl: "git@github.com:octo/hello.git",
  inProject: true,
  reviews: [
    {
      author: "bo",
      state: "CHANGES_REQUESTED",
      body: "Hm",
      submittedAt: "2026-11-27T10:00:00Z",
      url: null,
    },
  ],
  comments: [{ author: "cy", body: "Nice", createdAt: "2026-11-27T10:00:00Z", url: null }],
  threads: [
    {
      id: "PRRT_1",
      resolved: false,
      outdated: false,
      path: "src/a.rs",
      line: 12,
      diffHunk: "@@ -1,2 +1,2 @@\n-old\n+new",
      comments: [{ author: "bo", body: "Why?", createdAt: "2026-11-27T10:00:00Z", url: null }],
      totalComments: 1,
    },
  ],
  totalReviews: 1,
  totalComments: 1,
  totalThreads: 1,
  id: "PR_kwDO7",
  headOid: OID_B,
  reviewDecision: "REVIEW_REQUIRED",
  mergeable: "MERGEABLE",
  checks: {
    rollup: "FAILURE",
    checks: [
      { name: "lint", state: "passed", outcome: "SUCCESS", url: null },
      {
        name: "build",
        state: "failed",
        outcome: "TIMED_OUT",
        url: "https://github.com/octo/hello/actions/runs/1",
      },
      { name: "deploy", state: "running", outcome: "IN_PROGRESS", url: null },
    ],
    total: 3,
  },
  commits: [
    {
      oid: OID_A,
      headline: "First <b>step</b>",
      author: "ann",
      committedAt: "2026-11-27T09:00:00Z",
    },
    { oid: OID_B, headline: "Second", author: "ann", committedAt: "2026-11-27T10:00:00Z" },
  ],
  totalCommits: 2,
  files: [
    {
      path: "src/a.rs",
      previousPath: null,
      status: "modified",
      additions: 1,
      deletions: 1,
      patch: "@@ -1 +1 @@\n-old line\n+new line",
      patchCut: false,
    },
    {
      path: "gone.txt",
      previousPath: null,
      status: "removed",
      additions: 0,
      deletions: 3,
      patch: null,
      patchCut: false,
    },
  ],
  totalFiles: 2,
  additions: 1,
  deletions: 4,
  filesError: null,
};

function setup(result: PullRequestResult = { kind: "pullRequest", ...PR }, project = "p1") {
  const services: PullRequestServices = {
    pr: vi.fn(async () => result),
    reply: vi.fn(async (): Promise<GithubWrite> => ({ kind: "done" })),
    resolve: vi.fn(async (): Promise<GithubWrite> => ({ kind: "done" })),
    comment: vi.fn(async (): Promise<GithubWrite> => ({ kind: "done" })),
    openUrl: vi.fn(async () => undefined),
    copy: vi.fn(async () => undefined),
    notify: vi.fn(),
  };
  const openFile = vi.fn();
  const openCommit = vi.fn();
  render(
    <PullRequestView
      projectId={project}
      repo="octo/hello"
      number={7}
      services={services}
      openFile={openFile}
      openCommit={openCommit}
    />,
  );
  return { services, openFile, openCommit };
}

// Remote documents keep their state per project (T-INV-06): every test starts without it.
afterEach(() => {
  for (const id of ["p1", "restored", "restored-pr"]) forgetViews(id);
});

describe("PullRequestView", () => {
  it("shows the head, the sanitized description, reviews and the conversation; copies the checkout command", async () => {
    const { services } = setup();
    await act(async () => undefined);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Fix <i>it</i> #7");
    expect(document.querySelector(".pr__title i")).toBeNull();
    expect(screen.getByText(/wants to merge/)).toHaveTextContent(
      "ann wants to merge fix into main in octo/hello",
    );
    expect(document.querySelector("script")).toBeNull();
    expect(screen.getByRole("region", { name: "Reviews" })).toHaveTextContent("changes requested");
    // Markdown is rendered by the sanitized preview in a shadow root (D-043).
    expect(screen.getByRole("region", { name: "Conversation" })).toHaveTextContent("cy");
    // In the project the clone commands are not offered (WA-18); the checkout is copied, never run.
    expect(screen.queryByRole("button", { name: "Copy clone command" })).toBeNull();
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Copy checkout command" })),
    );
    expect(services.copy).toHaveBeenCalledWith("gh pr checkout 7");
    expect(services.notify).toHaveBeenCalledWith("Copied the checkout command.", "info");
    fireEvent.click(screen.getByRole("link", { name: "Open on GitHub" }));
    expect(services.openUrl).toHaveBeenCalledWith("https://github.com/octo/hello/pull/7");
  });

  it("a thread in the project opens its file at the line; the diff shows on request", async () => {
    const { openFile } = setup();
    await act(async () => undefined);
    const thread = within(screen.getByRole("region", { name: "Review comments" }));
    fireEvent.click(thread.getByRole("button", { name: "src/a.rs:12" }));
    expect(openFile).toHaveBeenCalledWith("src/a.rs", 12);
    expect(thread.queryByLabelText("Diff")).toBeNull();
    fireEvent.click(thread.getByRole("button", { name: "Show diff" }));
    expect(thread.getByLabelText("Diff").querySelector(".diff__line--add")).toHaveTextContent(
      "+new",
    );
  });

  it("outside the project the thread shows its diff and no file button", async () => {
    setup({ kind: "pullRequest", ...PR, inProject: false });
    await act(async () => undefined);
    const thread = within(screen.getByRole("region", { name: "Review comments" }));
    expect(thread.queryByRole("button", { name: "src/a.rs:12" })).toBeNull();
    expect(thread.getByLabelText("Diff")).toHaveTextContent("-old");
  });

  // --- T-INV-40 (WA-17, WA-18; DEC-000014 `pr_facts`, `pr_comment`) ---

  it("the head says whether it is ready: checks, review decision, mergeability; no merge or approve button", async () => {
    setup();
    await act(async () => undefined);
    const facts = document.querySelector(".pr__facts")!;
    const terms = [...facts.querySelectorAll("dt")].map((dt) => dt.textContent);
    expect(terms).toEqual(["Checks", "Review", "Merge"]);
    expect(facts).toHaveTextContent("failed 1 failed, 1 running, 1 passed");
    expect(facts).toHaveTextContent("review required");
    expect(facts).toHaveTextContent("no conflicts with main");
    expect(facts.querySelector(".pr__check")).toHaveClass("pr__check--failed");
    expect(screen.queryByRole("button", { name: /merge|approve/i })).toBeNull();
  });

  it("a merged pull request has no merge line", async () => {
    setup({ kind: "pullRequest", ...PR, state: "MERGED", reviewDecision: null, checks: null });
    await act(async () => undefined);
    const facts = document.querySelector(".pr__facts")!;
    expect([...facts.querySelectorAll("dt")].map((dt) => dt.textContent)).toEqual([
      "Checks",
      "Review",
    ]);
    expect(facts).toHaveTextContent("no checks");
    expect(facts).toHaveTextContent("no review required");
    expect(screen.queryByRole("region", { name: "Checks" })).toBeNull();
  });

  it("the checks are listed failed first; a check's details open on GitHub", async () => {
    const { services } = setup();
    await act(async () => undefined);
    const list = within(screen.getByRole("list", { name: "Checks of the head commit" }));
    expect(list.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "failedbuildDetails",
      "runningdeploy",
      "passedlint",
    ]);
    fireEvent.click(list.getByRole("button", { name: "Details" }));
    expect(services.openUrl).toHaveBeenCalledWith("https://github.com/octo/hello/actions/runs/1");
  });

  it("a changed file shows GitHub's patch on request and opens in the project; a removed one does not open", async () => {
    const { openFile } = setup();
    await act(async () => undefined);
    const files = within(screen.getByRole("list", { name: "Changed files" }));
    expect(document.querySelector(".commit-doc__files-head")).toHaveTextContent("2 files, +1 −4");
    const rows = files.getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).queryByLabelText("Diff")).toBeNull();
    const toggle = within(rows[0]!).getByRole("button", { name: /src\/a\.rs/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(
      within(rows[0]!).getByLabelText("Diff").querySelector(".diff__line--add"),
    ).toHaveTextContent("+new line");
    fireEvent.click(within(rows[0]!).getByRole("button", { name: "Open file" }));
    expect(openFile).toHaveBeenCalledWith("src/a.rs", null);
    expect(within(rows[1]!).queryByRole("button", { name: "Open file" })).toBeNull();
    fireEvent.click(within(rows[1]!).getByRole("button", { name: /gone\.txt/ }));
    expect(rows[1]).toHaveTextContent("GitHub gives no diff for this file");
    // Both open now: the one button hides them all.
    fireEvent.click(screen.getByRole("button", { name: "Hide all changes" }));
    expect(screen.queryByLabelText("Diff", { selector: ".commit-doc__change pre" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show all changes" }));
    expect(rows[0]!.querySelector(".commit-doc__change")).not.toBeNull();
  });

  it("changed files that could not be read say so; the rest of the document stays", async () => {
    setup({ kind: "pullRequest", ...PR, files: [], filesError: "HTTP 502" });
    await act(async () => undefined);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not read the changed files: HTTP 502",
    );
    expect(screen.getByRole("region", { name: "Conversation" })).toBeInTheDocument();
  });

  it("a commit opens its commit document in the project", async () => {
    const { openCommit } = setup();
    await act(async () => undefined);
    const commits = within(screen.getByRole("region", { name: "Commits" }));
    expect(commits.getByText("First <b>step</b>")).toBeInTheDocument();
    fireEvent.click(commits.getByRole("button", { name: "aaaaaaaa" }));
    expect(openCommit).toHaveBeenCalledWith(OID_A);
  });

  it("outside the project: no commit or file buttons, a checkout naming the repository, the clone commands", async () => {
    const { services } = setup({ kind: "pullRequest", ...PR, inProject: false });
    await act(async () => undefined);
    const commits = within(screen.getByRole("region", { name: "Commits" }));
    expect(commits.queryByRole("button", { name: "aaaaaaaa" })).toBeNull();
    const files = within(screen.getByRole("list", { name: "Changed files" }));
    expect(files.queryByRole("button", { name: "Open file" })).toBeNull();
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Copy checkout command" })),
    );
    expect(services.copy).toHaveBeenCalledWith("gh pr checkout 7 --repo octo/hello");
    fireEvent.click(screen.getByText("Clone the repository…"));
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Copy clone command" })),
    );
    expect(services.copy).toHaveBeenCalledWith("gh repo clone octo/hello");
  });

  it("a long commit list shows the first ten until asked", async () => {
    const commits = Array.from({ length: 12 }, (_, i) => ({
      oid: i.toString(16).padStart(40, "0"),
      headline: `c${i}`,
      author: "ann",
      committedAt: "t",
    }));
    setup({ kind: "pullRequest", ...PR, commits, totalCommits: 12 });
    await act(async () => undefined);
    const list = () => within(screen.getByRole("list", { name: "Commits of the pull request" }));
    expect(list().getAllByRole("listitem")).toHaveLength(10);
    fireEvent.click(screen.getByRole("button", { name: "Show all 12 commits" }));
    expect(list().getAllByRole("listitem")).toHaveLength(12);
  });

  const commentBox = () => screen.getByRole("textbox", { name: "Comment on the pull request" });

  it("a conversation comment is previewed, then published once with the pull request's id", async () => {
    const { services } = setup();
    await act(async () => undefined);
    fireEvent.change(commentBox(), { target: { value: "Looks **good**." } });
    const conversation = within(screen.getByRole("region", { name: "Conversation" }));
    fireEvent.click(conversation.getByRole("button", { name: "Preview" }));
    expect(services.comment).not.toHaveBeenCalled();
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Publish to github.com" })),
    );
    expect(services.comment).toHaveBeenCalledTimes(1);
    expect(services.comment).toHaveBeenCalledWith("PR_kwDO7", "Looks **good**.", {
      project: "p1",
      repo: "octo/hello",
      number: 7,
    });
    expect(commentBox()).toHaveValue("");
    expect(services.pr).toHaveBeenCalledTimes(2);
  });

  it("an unclear comment keeps its text and says to check the conversation; it is not sent again", async () => {
    const { services } = setup();
    await act(async () => undefined);
    (services.comment as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      kind: "unknown",
      message: "gh did not finish within 20 s",
    });
    fireEvent.change(commentBox(), { target: { value: "Yes" } });
    const conversation = within(screen.getByRole("region", { name: "Conversation" }));
    fireEvent.click(conversation.getByRole("button", { name: "Preview" }));
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Publish to github.com" })),
    );
    expect(commentBox()).toHaveValue("Yes");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Comment: result unknown — check the conversation on GitHub before trying again",
    );
    expect(services.comment).toHaveBeenCalledTimes(1);
    expect(services.pr).toHaveBeenCalledTimes(1);
  });

  it("without a usable pull request id there is no comment box", async () => {
    setup({ kind: "pullRequest", ...PR, id: "", comments: [] });
    await act(async () => undefined);
    expect(screen.queryByRole("textbox", { name: "Comment on the pull request" })).toBeNull();
    expect(screen.getByRole("region", { name: "Conversation" })).toHaveTextContent(
      "No comments yet.",
    );
  });

  const box = () => screen.getByRole("textbox", { name: "Reply to the thread on src/a.rs" });
  const publish = () => screen.getByRole("button", { name: "Publish to github.com" });
  // The conversation has a reply box of its own (T-INV-40): the thread's is the one in "Review comments".
  const threadPreview = () =>
    within(screen.getByRole("region", { name: "Review comments" })).getByRole("button", {
      name: "Preview",
    });

  it("a reply is previewed, then published once; a failed reply keeps the text", async () => {
    const { services } = setup();
    await act(async () => undefined);
    const preview = threadPreview();
    expect(preview).toBeDisabled();
    fireEvent.change(box(), { target: { value: "Because **so**." } });
    fireEvent.click(threadPreview());
    expect(services.reply).not.toHaveBeenCalled();
    // Rendered as the thread's comments are.
    const shown = screen.getByRole("region", { name: "Preview: Reply to the thread on src/a.rs" });
    const md = within(shown).getByRole("document", { name: "Preview of Reply preview" });
    await waitFor(() => expect(md.shadowRoot?.querySelector("strong")?.textContent).toBe("so"));
    await act(async () => {
      fireEvent.click(publish());
      fireEvent.click(screen.getByRole("button", { name: /Publish/ }));
    });
    expect(services.reply).toHaveBeenCalledTimes(1);
    // With the document's project and pull request, where the reply is recorded in the Activity (T-INV-54).
    expect(services.reply).toHaveBeenCalledWith("PRRT_1", "Because **so**.", {
      project: "p1",
      repo: "octo/hello",
      number: 7,
    });
    expect(box()).toHaveValue("");
    expect(services.pr).toHaveBeenCalledTimes(2);
    (services.reply as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      kind: "failed",
      message: "no access",
    });
    fireEvent.change(box(), { target: { value: "Again" } });
    fireEvent.click(threadPreview());
    await act(async () => fireEvent.click(publish()));
    expect(box()).toHaveValue("Again");
    expect(screen.getByRole("alert")).toHaveTextContent("Reply: not done — no access.");
  });

  it("after an unclear failure the result is unknown and the text stays", async () => {
    const { services } = setup();
    await act(async () => undefined);
    (services.reply as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      kind: "unknown",
      message: "gh did not finish within 20 s",
    });
    fireEvent.change(box(), { target: { value: "Yes" } });
    fireEvent.click(threadPreview());
    await act(async () => fireEvent.click(publish()));
    expect(box()).toHaveValue("Yes");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "result unknown — check the thread on GitHub before trying again",
    );
    expect(services.reply).toHaveBeenCalledTimes(1);
    expect(services.pr).toHaveBeenCalledTimes(1);
  });

  it("Resolve asks first and resolves once on the confirmation", async () => {
    const { services } = setup();
    await act(async () => undefined);
    fireEvent.click(screen.getByRole("button", { name: "Resolve…" }));
    expect(services.resolve).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(services.resolve).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Resolve…" }));
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Resolve on github.com" })),
    );
    expect(services.resolve).toHaveBeenCalledTimes(1);
    expect(services.resolve).toHaveBeenCalledWith("PRRT_1", true, {
      project: "p1",
      repo: "octo/hello",
      number: 7,
    });
  });

  it("Ctrl+Enter in the reply box opens the preview; no key posts", async () => {
    const { services } = setup();
    await act(async () => undefined);
    fireEvent.keyDown(box(), { key: "Enter", ctrlKey: true });
    expect(screen.queryByRole("region", { name: /Preview/ })).toBeNull(); // empty
    fireEvent.change(box(), { target: { value: "Yes" } });
    fireEvent.keyDown(box(), { key: "Enter" });
    await act(async () => fireEvent.keyDown(box(), { key: "Enter", ctrlKey: true }));
    const shown = screen.getByRole("region", { name: /Preview/ });
    fireEvent.keyDown(shown, { key: "Enter", ctrlKey: true });
    expect(services.reply).not.toHaveBeenCalled();
  });

  it("says how many there are when GitHub has more than the first 100 (S-F1)", async () => {
    setup({
      kind: "pullRequest",
      ...PR,
      totalReviews: 130,
      totalComments: 240,
      totalThreads: 101,
      threads: [{ ...PR.threads[0]!, totalComments: 150 }],
    });
    await act(async () => undefined);
    expect(screen.getByRole("region", { name: "Reviews" })).toHaveTextContent(
      "Showing the first 1 of 130 reviews; open on GitHub for the rest.",
    );
    expect(screen.getByRole("region", { name: "Conversation" })).toHaveTextContent(
      "Showing the first 1 of 240 comments",
    );
    const threads = screen.getByRole("region", { name: "Review comments" });
    expect(threads).toHaveTextContent("1 open / 1 of 101");
    expect(threads).toHaveTextContent("Showing the first 1 of 101 threads");
    expect(threads).toHaveTextContent("Showing the first 1 of 150 comments");
  });

  it("a `mermaid` fence in pull-request text shows as code and never loads Mermaid (SEC-02)", async () => {
    const fence = "```mermaid\ngraph TD;A-->B\n```";
    setup({
      kind: "pullRequest",
      ...PR,
      body: `Diagram:\n\n${fence}`,
      comments: [{ ...PR.comments[0]!, body: fence }],
      reviews: [{ ...PR.reviews[0]!, body: fence }],
      threads: [{ ...PR.threads[0]!, comments: [{ ...PR.threads[0]!.comments[0]!, body: fence }] }],
    });
    await act(async () => undefined);
    const roots = [...document.querySelectorAll("*")].flatMap((el) =>
      el.shadowRoot ? [el.shadowRoot] : [],
    );
    expect(roots.length).toBeGreaterThanOrEqual(3);
    for (const root of roots) {
      expect(root.querySelector(".md-mermaid")).toBeNull();
      expect(root.querySelector("pre.md-code")).toHaveTextContent("graph TD;A-->B");
    }
    await act(async () => undefined);
    expect(mermaidLoaded).not.toHaveBeenCalled();
  });

  it("says why there is nothing to show", async () => {
    setup({ kind: "notLoggedIn" });
    await act(async () => undefined);
    expect(screen.getByRole("alert")).toHaveTextContent("gh auth login");
  });

  it("a tab switch keeps the reply and shows the pull request at once; a failed refresh keeps it (T-INV-06)", async () => {
    const services: PullRequestServices = {
      pr: vi.fn(async (): Promise<PullRequestResult> => ({ kind: "pullRequest", ...PR })),
      reply: vi.fn(async (): Promise<GithubWrite> => ({ kind: "done" })),
      resolve: vi.fn(async (): Promise<GithubWrite> => ({ kind: "done" })),
      comment: vi.fn(async (): Promise<GithubWrite> => ({ kind: "done" })),
      openUrl: vi.fn(async () => undefined),
      copy: vi.fn(async () => undefined),
      notify: vi.fn(),
    };
    const view = () => (
      <PullRequestView
        projectId="p1"
        repo="octo/hello"
        number={7}
        services={services}
        openFile={vi.fn()}
      />
    );
    const first = render(view());
    await act(async () => undefined);
    fireEvent.change(box(), { target: { value: "Half a reply" } });
    // Documents mounts only the active tab: another tab unmounts this one, coming back mounts it again.
    first.unmount();
    (services.pr as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("offline"));
    render(view());
    expect(screen.queryByText("Loading…")).toBeNull();
    expect(box()).toHaveValue("Half a reply");
    await act(async () => undefined);
    expect(services.pr).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not refresh octo/hello#7: offline. Showing what was read before.",
    );
    expect(box()).toHaveValue("Half a reply");
  });

  // T-INV-38 (WA-23).
  it("the bar says when it was read; the tab gets its title; a closed one has its own badge", async () => {
    setup({ kind: "pullRequest", ...PR, state: "CLOSED" });
    expect(screen.getByRole("button", { name: "Refreshing…" })).toHaveAttribute(
      "aria-busy",
      "true",
    );
    await act(async () => undefined);
    expect(screen.getByRole("button", { name: "Refresh" })).toBeInTheDocument();
    expect(screen.getByText("read just now")).toBeInTheDocument();
    expect(remoteTitles.getState().byProject.p1?.["github:octo/hello#7"]).toBe("Fix <i>it</i>");
    expect(document.querySelector(".pr__state")).toHaveClass("pr__state--closed");
    expect(document.querySelector(".comment .pr__verdict")).toHaveClass(
      "pr__verdict--changes_requested",
    );
  });

  it("the facts' words and order (T-INV-40)", () => {
    const check = (name: string, state: PrCheck["state"]): PrCheck => ({
      name,
      state,
      outcome: "",
      url: null,
    });
    const order = orderChecks([
      check("b", "passed"),
      check("z", "failed"),
      check("a", "passed"),
      check("r", "running"),
    ]);
    expect(order.map((c) => c.name)).toEqual(["z", "r", "a", "b"]);
    expect(checksSummary(null)).toBe("no checks");
    expect(checksSummary({ rollup: "", checks: [check("a", "skipped")], total: 120 })).toBe(
      "1 skipped (of the first 1)",
    );
    expect(
      checksState({ rollup: "", checks: [check("a", "passed"), check("b", "running")], total: 2 }),
    ).toBe("running");
    expect(checkClass("evil class")).toBe("unknown");
    expect(reviewDecisionText("APPROVED")).toBe("approved");
    expect(reviewDecisionText("CHANGES_REQUESTED")).toBe("changes requested");
    expect(reviewDecisionText(null)).toBe("no review required");
    expect(mergeableText("CONFLICTING", "main")).toBe(
      "conflicts with main: they must be resolved first",
    );
    expect(mergeableText("UNKNOWN", "main")).toContain("not known yet");
    expect(checkoutCommand({ number: 7, repo: "o/r", inProject: true })).toBe("gh pr checkout 7");
    expect(checkoutCommand({ number: 7, repo: "o/r", inProject: false })).toBe(
      "gh pr checkout 7 --repo o/r",
    );
  });

  it("stateClass() and verdictClass(): known values only (a server value never adds a class)", () => {
    expect(stateClass("OPEN", false)).toBe("open");
    expect(stateClass("MERGED", false)).toBe("merged");
    expect(stateClass("CLOSED", false)).toBe("closed");
    expect(stateClass("OPEN", true)).toBe("draft");
    expect(stateClass("x y", false)).toBe("unknown");
    expect(verdictClass("APPROVED")).toBe("approved");
    expect(verdictClass("COMMENTED")).toBe("commented");
    expect(verdictClass("evil class")).toBe("unknown");
  });

  it("a tab restored at start waits for a click before asking GitHub", async () => {
    viewsOf("restored-pr").heldPages.add("view:github:octo/hello#7");
    const { services } = setup(undefined, "restored-pr");
    await act(async () => undefined);
    expect(services.pr).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Load pull request" }));
    await act(async () => undefined);
    expect(services.pr).toHaveBeenCalled();
  });
});

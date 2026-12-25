import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { GithubWrite, PullRequest, PullRequestResult } from "../../ipc/types";
import { PullRequestView } from "./PullRequestView";
import { forgetViews } from "../../state/viewState";

// Mermaid is imported only when a diagram is drawn (never for pull-request text).
const { mermaidLoaded } = vi.hoisted(() => ({ mermaidLoaded: vi.fn() }));
vi.mock("mermaid", () => {
  mermaidLoaded();
  return { default: { initialize: vi.fn(), render: vi.fn() } };
});

const PR: PullRequest = {
  repo: "octo/hello",
  number: 7,
  title: "Fix it",
  body: "The description",
  url: "https://github.com/octo/hello/pull/7",
  state: "OPEN",
  draft: false,
  author: "ann",
  headRef: "fix",
  baseRef: "main",
  cloneUrl: "https://github.com/octo/hello.git",
  sshUrl: "git@github.com:octo/hello.git",
  inProject: true,
  reviews: [],
  comments: [],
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
  totalReviews: 0,
  totalComments: 0,
  totalThreads: 1,
  id: "PR_kwDO7",
  reviewDecision: "REVIEW_REQUIRED",
  mergeable: "MERGEABLE",
  checks: null,
  commits: [],
  totalCommits: 0,
  files: [],
  totalFiles: 0,
  additions: 1,
  deletions: 4,
  filesError: null,
};

async function setup(over: Partial<PullRequest> = {}) {
  const done = async (): Promise<GithubWrite> => ({ kind: "done" });
  const services = {
    pr: vi.fn(async (): Promise<PullRequestResult> => ({ kind: "pullRequest", ...PR, ...over })),
    reply: vi.fn(done),
    resolve: vi.fn(done),
    comment: vi.fn(done),
    openUrl: vi.fn(),
    copy: vi.fn(),
    notify: vi.fn(),
  };
  const view = (
    <PullRequestView
      projectId="p1"
      repo="octo/hello"
      number={7}
      services={services}
      openFile={vi.fn()}
      openCommit={vi.fn()}
    />
  );
  render(view);
  await act(async () => undefined);
  return { services, view };
}

// Remote documents keep their state per project: every test starts without it.
afterEach(() => forgetViews("p1"));

const click = (name: string, where = screen as Pick<typeof screen, "getByRole">) =>
  act(async () => fireEvent.click(where.getByRole("button", { name })));
const PUBLISH = "Publish to github.com";
const replyBox = () => screen.getByRole("textbox", { name: "Reply to the thread on src/a.rs" });
const commentBox = () => screen.getByRole("textbox", { name: "Comment on the pull request" });
/** Each box has a Preview of its own. */
const preview = (region: "Review comments" | "Conversation") =>
  click("Preview", within(screen.getByRole("region", { name: region })));

it("a reply and a comment are published once each, to their own place, from the preview only", async () => {
  const { services } = await setup();
  fireEvent.change(replyBox(), { target: { value: "Because **so**." } });
  fireEvent.keyDown(replyBox(), { key: "Enter", ctrlKey: true });
  fireEvent.keyDown(screen.getByRole("region", { name: /^Preview/ }), {
    key: "Enter",
    ctrlKey: true,
  });
  expect(services.reply).not.toHaveBeenCalled();
  const publish = screen.getByRole("button", { name: PUBLISH });
  await act(async () => {
    fireEvent.click(publish);
    fireEvent.click(publish);
  });
  expect(services.reply).toHaveBeenCalledExactlyOnceWith("PRRT_1", "Because **so**.");
  expect(replyBox()).toHaveValue("");

  fireEvent.change(commentBox(), { target: { value: "Looks good." } });
  await preview("Conversation");
  expect(services.comment).not.toHaveBeenCalled();
  await click(PUBLISH);
  expect(services.comment).toHaveBeenCalledExactlyOnceWith("PR_kwDO7", "Looks good.");
});

it.each<[GithubWrite, string]>([
  [{ kind: "failed", message: "no access" }, "Reply: not done — no access."],
  [{ kind: "unknown", message: "no answer" }, "result unknown — check the thread on GitHub"],
])(
  "a reply that may not be there (%o) keeps its text and is not sent again",
  async (result, said) => {
    const { services } = await setup();
    services.reply.mockResolvedValueOnce(result);
    fireEvent.change(replyBox(), { target: { value: "Yes" } });
    await preview("Review comments");
    await click(PUBLISH);
    expect(replyBox()).toHaveValue("Yes");
    expect(screen.getByRole("alert")).toHaveTextContent(said);
    expect(services.reply).toHaveBeenCalledTimes(1);
  },
);

it("Resolve asks first", async () => {
  const { services } = await setup();
  await click("Resolve…");
  expect(services.resolve).not.toHaveBeenCalled();
  await click("Resolve on github.com");
  expect(services.resolve).toHaveBeenCalledExactlyOnceWith("PRRT_1", true);
});

it("a `mermaid` fence in pull-request text shows as code and never loads Mermaid", async () => {
  const fence = "```mermaid\ngraph TD;A-->B\n```";
  const said = { author: "bo", body: fence, createdAt: "2026-11-27T10:00:00Z", url: null };
  await setup({
    body: fence,
    comments: [said],
    reviews: [
      { author: "bo", state: "COMMENTED", body: fence, submittedAt: said.createdAt, url: null },
    ],
    threads: [{ ...PR.threads[0]!, comments: [said] }],
  });
  const roots = [...document.querySelectorAll("*")].flatMap((el) => el.shadowRoot ?? []);
  expect(roots).toHaveLength(4);
  for (const root of roots)
    expect(root.querySelector("pre.md-code")).toHaveTextContent("graph TD;A-->B");
  expect(mermaidLoaded).not.toHaveBeenCalled();
});

it("direction overrides from GitHub are shown as U+FFFD, wherever they stand", async () => {
  const odd = (what: string) => `${what}\u202Egnp.exe`;
  await setup({
    title: odd("title"),
    author: odd("author"),
    headRef: odd("branch"),
    checks: {
      checks: [{ name: odd("check"), state: "passed", outcome: "SUCCESS", url: null }],
      total: 1,
    },
    commits: [{ oid: "a".repeat(40), headline: odd("commit"), author: "ann" }],
    files: [
      {
        path: odd("file"),
        previousPath: null,
        status: "modified",
        additions: 1,
        deletions: 1,
        patch: odd("@@ -1 +1 @@\n+line"),
        patchCut: false,
      },
    ],
    threads: [{ ...PR.threads[0]!, path: odd("thread") }],
  });
  const files = within(screen.getByRole("list", { name: "Changed files" }));
  fireEvent.click(files.getAllByRole("button", { name: /^(?!Open)/ })[0]!);
  for (const what of ["title", "author", "branch", "check", "commit", "file", "line", "thread"])
    expect(document.body).toHaveTextContent(`${what}\uFFFDgnp.exe`);
  expect(document.body.innerHTML).not.toContain("\u202E");
});

it("a half-written reply is there after a tab switch, also when the refresh fails", async () => {
  const { services, view } = await setup();
  fireEvent.change(replyBox(), { target: { value: "Half a reply" } });
  cleanup();
  services.pr.mockRejectedValueOnce(new Error("offline"));
  render(view);
  await act(async () => undefined);
  expect(screen.getByRole("alert")).toHaveTextContent("Could not refresh: offline");
  expect(replyBox()).toHaveValue("Half a reply");
});

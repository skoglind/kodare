// T-CHG-13 — a pull request as a document (D-098): head, description, reviews, threads with file links or diff, reply
// and resolve on GitHub only after a preview / confirmation, one call each (T-SAFE-04); a failed reply keeps the text;
// truncated lists say "N of M" (S-F1).
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { GithubWrite, PullRequest, PullRequestResult } from "../../ipc/types";
import { PullRequestView, type PullRequestServices } from "./PullRequestView";
import { viewsOf } from "./viewState";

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
};

function setup(result: PullRequestResult = { kind: "pullRequest", ...PR }, project = "p1") {
  const services: PullRequestServices = {
    pr: vi.fn(async () => result),
    reply: vi.fn(async (): Promise<GithubWrite> => ({ kind: "done" })),
    resolve: vi.fn(async (): Promise<GithubWrite> => ({ kind: "done" })),
    openUrl: vi.fn(async () => undefined),
    copy: vi.fn(async () => undefined),
    notify: vi.fn(),
  };
  const openFile = vi.fn();
  render(
    <PullRequestView
      projectId={project}
      repo="octo/hello"
      number={7}
      services={services}
      openFile={openFile}
    />,
  );
  return { services, openFile };
}

describe("PullRequestView", () => {
  it("shows the head, the sanitized description, reviews and the conversation; copies clone commands", async () => {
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
    fireEvent.click(screen.getByRole("button", { name: "Copy clone command" }));
    expect(services.copy).toHaveBeenCalledWith("gh repo clone octo/hello");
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

  const box = () => screen.getByRole("textbox", { name: "Reply to the thread on src/a.rs" });
  const publish = () => screen.getByRole("button", { name: "Publish to github.com" });

  it("a reply is previewed, then published once; a failed reply keeps the text", async () => {
    const { services } = setup();
    await act(async () => undefined);
    const preview = screen.getByRole("button", { name: "Preview" });
    expect(preview).toBeDisabled();
    fireEvent.change(box(), { target: { value: "Because **so**." } });
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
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
    expect(services.reply).toHaveBeenCalledWith("PRRT_1", "Because **so**.");
    expect(box()).toHaveValue("");
    expect(services.pr).toHaveBeenCalledTimes(2);
    (services.reply as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      kind: "failed",
      message: "no access",
    });
    fireEvent.change(box(), { target: { value: "Again" } });
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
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
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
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
    expect(services.resolve).toHaveBeenCalledWith("PRRT_1", true);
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

  it("says why there is nothing to show", async () => {
    setup({ kind: "notLoggedIn" });
    await act(async () => undefined);
    expect(screen.getByRole("alert")).toHaveTextContent("gh auth login");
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

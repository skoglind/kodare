// T-M11-04 — a Jira issue as a document (AC-M11-08); comments previewed and published once (AC-M11-12, T-SAFE-04).
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { JiraIssueView } from "./JiraIssueView";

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

  it("not configured and failures are said", async () => {
    render(
      <JiraIssueView
        projectId="p1"
        issueKey="ABC-7"
        services={{
          issue: async () => ({ kind: "notConfigured", missing: ["jira.url"] }),
          openUrl: vi.fn(),
          notify: vi.fn(),
        }}
      />,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("Jira is not configured: jira.url");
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
      "the Jira site evil.example comes from this project's file; confirm it in the Settings tab first.",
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

describe("a restored issue tab (F-M11-S-03)", () => {
  it("waits for a click before it asks Jira", async () => {
    const { viewsOf } = await import("./viewState");
    viewsOf("restored").heldPages.add("view:jira:ABC-9");
    const issue = vi.fn(async () => ({ kind: "notConfigured" as const, missing: ["jira.url"] }));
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
          author: `<b>P${i}</b>`,
          created: "2026-11-27T10:00:00.000+0100",
          body: `c${i}`,
        })),
        moreComments: more,
      },
    }));

  const box = () => screen.getByRole("textbox", { name: "Comment on ABC-7" });
  const preview = () => screen.getByRole("button", { name: "Preview" });
  const publish = () => screen.getByRole("button", { name: "Publish to acme.atlassian.net" });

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
    expect(section).toHaveTextContent("Showing the newest 2 comments.");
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

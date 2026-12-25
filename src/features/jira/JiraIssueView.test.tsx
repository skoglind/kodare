import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { JiraComment, JiraCommentResult, JiraIssueDetail } from "../../ipc/types";
import { forgetViews } from "../../state/viewState";
import { issueKeyOfLink, JiraIssueView, type JiraIssueServices } from "./JiraIssueView";

// Remote documents keep their state per project: every test starts without it.
afterEach(() => forgetViews("p1"));

const DETAIL: JiraIssueDetail = {
  key: "ABC-7",
  summary: "Fix the login",
  status: "In Progress",
  category: "indeterminate",
  description: "",
  url: "https://acme.atlassian.net/browse/ABC-7",
  comments: [],
  moreComments: false,
  issueType: "",
  priority: "",
  assignee: "",
  reporter: "",
  labels: [],
  parent: null,
  subtasks: [],
  links: [],
  attachments: [],
  due: "",
  created: "",
  updated: "",
  commentsTotal: 0,
  commentsFailed: null,
};

async function show(
  over: Partial<JiraIssueServices> = {},
  issueOver: Partial<JiraIssueDetail> = {},
) {
  const issue = vi.fn(async () => ({
    kind: "issue" as const,
    issue: { ...DETAIL, ...issueOver },
  }));
  const comment = vi.fn(async (): Promise<JiraCommentResult> => ({ kind: "posted" }));
  const services = { issue, comment, openUrl: vi.fn(), notify: vi.fn(), ...over };
  const view = <JiraIssueView projectId="p1" issueKey="ABC-7" services={services} />;
  const shown = render(view);
  await act(async () => undefined);
  return { issue, comment, view, unmount: shown.unmount };
}

const box = () => screen.getByRole("textbox", { name: "Comment on ABC-7" });
const write = (value: string) => fireEvent.change(box(), { target: { value } });
const PUBLISH = "Publish to acme.atlassian.net";
const click = (name: string) =>
  act(async () => fireEvent.click(screen.getByRole("button", { name })));

it.each([
  ["https://acme.atlassian.net/browse/XY-12", "XY-12"],
  ["https://acme.atlassian.net/browse/XY-12/?focused=1", "XY-12"],
  ["https://evil.example/browse/XY-12", null],
  ["http://acme.atlassian.net/browse/XY-12", null],
  ["https://u:p@acme.atlassian.net/browse/XY-12", null],
  ["https://acme.atlassian.net/browse/xy-12", null],
  ["https://acme.atlassian.net/wiki/x", null],
  ["not a url", null],
])("only a link to an issue on the same site opens here: %s", (link, key) => {
  expect(issueKeyOfLink(link, DETAIL.url)).toBe(key);
});

it("older comments come first, without those already shown", async () => {
  const comment = (i: number): JiraComment => ({
    id: `${1000 + i}`,
    author: `P${i}`,
    created: "2026-11-27T10:00:00.000+0100",
    body: `c${i}`,
  });
  // One was written meanwhile: the page overlaps what is shown by one.
  const page = { comments: [comment(0), comment(1), comment(2)], total: 4, more: false };
  await show(
    { comments: async () => ({ kind: "comments", page }) },
    { comments: [comment(2), comment(3)], moreComments: true, commentsTotal: 4 },
  );
  await click("Load older comments");
  const authors = [...document.querySelectorAll(".comment__author")].map((a) => a.textContent);
  expect(authors).toEqual(["P0", "P1", "P2", "P3"]);
});

it("a half-written comment is there after a tab switch, also when the refresh fails", async () => {
  const { issue, view, unmount } = await show();
  write("Half a comment");
  unmount();
  issue.mockRejectedValueOnce(new Error("offline"));
  render(view);
  await act(async () => undefined);
  expect(screen.getByRole("alert")).toHaveTextContent("Could not refresh: offline");
  expect(box()).toHaveValue("Half a comment");
});

it("a comment is published once, from the preview's button only", async () => {
  const { comment } = await show();
  write("Done here");
  fireEvent.keyDown(box(), { key: "Enter" });
  await act(async () => fireEvent.keyDown(box(), { key: "Enter", ctrlKey: true }));
  const shown = screen.getByRole("region", { name: "Preview: Comment on ABC-7" });
  fireEvent.keyDown(shown, { key: "Enter", ctrlKey: true });
  expect(comment).not.toHaveBeenCalled();
  const publish = screen.getByRole("button", { name: PUBLISH });
  await act(async () => {
    fireEvent.click(publish);
    fireEvent.click(publish);
  });
  expect(comment).toHaveBeenCalledExactlyOnceWith("ABC-7", "Done here", "p1");
  expect(box()).toHaveValue("");
});

it.each<[JiraCommentResult, string, string]>([
  [
    {
      kind: "failed",
      error: { kind: "rejected", status: 403, message: "No permission" },
      message: "No permission",
    },
    "Hi",
    "Not published: No permission",
  ],
  [{ kind: "unknown", message: "no answer" }, "Hi", "Result unknown — check ABC-7"],
  [{ kind: "foundAfterFailure", message: "no answer" }, "", "Comment published"],
])(
  "a comment that may not be there (%o) is not sent again: the text stays unless it was found",
  async (result, left, said) => {
    const comment = vi.fn(async () => result);
    await show({ comment });
    write("Hi");
    await click("Preview");
    await click(PUBLISH);
    expect(box()).toHaveValue(left);
    expect(document.body).toHaveTextContent(said);
    expect(comment).toHaveBeenCalledTimes(1);
  },
);

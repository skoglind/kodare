// T-CHG-13, T-P10-04 — the GitHub widget (D-098; H9, D-145): the project's own repositories only, four lists (review
// requests and mentions first), "showing N of M", a pull request opens its document, an issue or other notification the
// browser.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type {
  EffectiveSettings,
  GithubInbox,
  GithubMarkRead,
  GithubNotification,
  PrItem,
} from "../../ipc/types";
import { createGlobalSettingsStore } from "../../state/settingsStore";
import { createProjectSettingsStore, setProjectSettings } from "../../state/projectSettingsStore";
import { createSource, type Source } from "../../state/sources";
import { WorkspacePanel } from "../WorkspacePanel";
import {
  clearSettingsSectionRequest,
  clearSettingsTabRequest,
  settingsTabRequest,
} from "../../ui/settings/fieldDrafts";
import {
  ageOf,
  GH_INSTALL_URL,
  githubWidget,
  itemKind,
  type GithubWidgetServices,
  reasonText,
  repoName,
  resetTime,
  subjectText,
} from "./GithubWidget";
import { clearSelection, mouseClick, selectText } from "../../test/selection";

async function show(
  answer: GithubInbox | (() => GithubInbox),
  github: { notifications: boolean; showOwner: boolean } | undefined = undefined,
  /** Each project's own source, as the app gives them (else the one source). */
  pick?: (projectId: string, ours: Source<GithubInbox>) => Source<GithubInbox> | null,
  /** More services (marking as read, T-INV-39). */
  more: Partial<GithubWidgetServices> = {},
) {
  const fetch = vi.fn(async () => (typeof answer === "function" ? answer() : answer));
  const source = createSource<GithubInbox>({ fetch, interval: null });
  const settings = createGlobalSettingsStore();
  settings.setState({
    settings: {
      workspace: { widgets: [{ id: "github", visible: true }] },
    } as unknown as EffectiveSettings,
  });
  // The project's own settings (D-103); another project's do not apply here.
  const projectSettings = createProjectSettingsStore();
  setProjectSettings(projectSettings, "p2", {
    github: { notifications: false, showOwner: false },
    version: null,
  });
  if (github) setProjectSettings(projectSettings, "p1", { github, version: "v" });
  const openView = vi.fn();
  const openUrl = vi.fn(async () => undefined);
  const notify = vi.fn();
  render(
    <WorkspacePanel
      projectId="p1"
      services={{
        widgets: [
          githubWidget(pick ? (id) => pick(id, source) : source, {
            openUrl,
            notify,
            projectSettings,
            ...more,
          }),
        ],
        settings,
        openFile: vi.fn(),
        openView,
      }}
      collapsed={[]}
      shown
      onCollapse={vi.fn()}
    />,
  );
  await act(async () => undefined);
  return {
    openView,
    openUrl,
    notify,
    fetch,
    source,
    section: screen.getByRole("region", { name: /GitHub/ }),
  };
}

const pr = (over: Partial<PrItem>): PrItem => ({
  repo: "octo/hello",
  number: 7,
  title: "Fix it",
  url: "https://github.com/octo/hello/pull/7",
  author: "ann",
  draft: false,
  updatedAt: "2026-11-27T10:00:00Z",
  pullRequest: true,
  unread: false,
  unreadThreads: [],
  ...over,
});

const inbox = (over: Partial<Extract<GithubInbox, { kind: "items" }>>): GithubInbox => ({
  kind: "items",
  repos: ["octo/hello"],
  reviewRequests: [],
  totalReviewRequests: 0,
  mentions: [],
  totalMentions: 0,
  mine: [],
  totalMine: 0,
  notifications: [],
  moreNotifications: false,
  ...over,
});

const headings = (section: HTMLElement) =>
  within(section)
    .getAllByRole("heading")
    .map((h) => h.textContent);

describe("GitHub widget", () => {
  it("without notifications or owners when the settings say so (D-102)", async () => {
    const { section } = await show(
      inbox({
        reviewRequests: [pr({ repo: "acme/kodare", number: 4, title: "Long" })],
        notifications: [
          {
            threadId: null,
            repo: "octo/hello",
            title: "Bug",
            subjectType: "Issue",
            reason: "mention",
            updatedAt: "t",
            prNumber: null,
            url: "https://github.com/octo/hello/issues/3",
          },
        ],
      }),
      { notifications: false, showOwner: false },
    );
    const requests = within(within(section).getByRole("region", { name: "Review requests" }));
    // Another repository than the project's only one keeps its name, without the owner.
    expect(requests.getByRole("listitem")).toHaveTextContent("PR Long kodare#4 · ann");
    expect(requests.getByRole("listitem")).not.toHaveTextContent("acme");
    expect(requests.getByRole("button")).toHaveAttribute("title", "acme/kodare#4: Long");
    expect(within(section).queryByRole("region", { name: "Notifications" })).toBeNull();
  });

  it("repoName() drops the owner only when asked", () => {
    expect(repoName("octo/hello", true)).toBe("octo/hello");
    expect(repoName("octo/hello", false)).toBe("hello");
    expect(repoName("plain", false)).toBe("plain");
  });

  it("lists review requests, mentions, own pull requests and notifications in that order; a pull request opens its document, an issue the browser", async () => {
    const { section, openView, openUrl } = await show(
      inbox({
        repos: ["octo/hello", "me/app"],
        reviewRequests: [pr({ title: "<b>Review</b> me" })],
        mentions: [
          pr({
            number: 9,
            title: "Crash",
            pullRequest: false,
            url: "https://github.com/octo/hello/issues/9",
          }),
        ],
        mine: [pr({ repo: "me/app", number: 3, title: "Mine", draft: true })],
        notifications: [
          {
            threadId: null,
            repo: "octo/hello",
            title: "Fix it",
            subjectType: "PullRequest",
            reason: "review_requested",
            updatedAt: "t",
            prNumber: 7,
            url: "https://github.com/octo/hello/pull/7",
          },
          {
            threadId: null,
            repo: "octo/hello",
            title: "Bug",
            subjectType: "Issue",
            reason: "mention",
            updatedAt: "t",
            prNumber: null,
            url: "https://github.com/octo/hello/issues/3",
          },
        ],
      }),
    );
    expect(section).toHaveTextContent("octo/hello, me/app");
    expect(headings(section)).toEqual([
      "Review requests 1",
      "Mentions 1",
      "Your pull requests 1",
      "Notifications 2",
    ]);
    const requests = within(within(section).getByRole("region", { name: "Review requests" }));
    expect(requests.getByRole("listitem")).toHaveTextContent(
      "PR <b>Review</b> me octo/hello#7 · ann",
    );
    expect(requests.getByRole("listitem").querySelector("b")).toBeNull();
    fireEvent.click(requests.getByRole("button"));
    expect(openView).toHaveBeenLastCalledWith("p1", "github:octo/hello#7");
    const mentions = within(within(section).getByRole("region", { name: "Mentions" }));
    expect(mentions.getByRole("listitem")).toHaveTextContent("issue Crash octo/hello#9");
    expect(mentions.getByRole("button")).toHaveAttribute(
      "title",
      "octo/hello#9: Crash (opens on github.com)",
    );
    fireEvent.click(mentions.getByRole("button"));
    expect(openUrl).toHaveBeenLastCalledWith("https://github.com/octo/hello/issues/9");
    const mine = within(within(section).getByRole("region", { name: "Your pull requests" }));
    expect(mine.getByRole("listitem")).toHaveTextContent("draft Mine me/app#3");
    const notes = within(within(section).getByRole("region", { name: "Notifications" }));
    const [prNote, issue] = notes.getAllByRole("button");
    expect(issue).toHaveTextContent("issue Bug octo/hello · mentioned");
    fireEvent.click(issue!);
    expect(openUrl).toHaveBeenLastCalledWith("https://github.com/octo/hello/issues/3");
    expect(prNote).toHaveTextContent("PR Fix it octo/hello#7 · review requested");
    fireEvent.click(prNote!);
    expect(openView).toHaveBeenLastCalledWith("p1", "github:octo/hello#7");
  });

  it("a row's text can be selected: a drag-selection in it does not open it (T-INV-13, WA-35)", async () => {
    const { section, openView } = await show(inbox({ reviewRequests: [pr({})] }));
    expect(section.querySelector(".widget__body")).toHaveClass("selectable");
    const row = within(section).getByRole("button", { name: /Fix it/ });
    expect(row).toHaveAttribute("data-selectable-row");
    selectText(row);
    mouseClick(row);
    expect(openView).not.toHaveBeenCalled();
    clearSelection();
    mouseClick(row);
    expect(openView).toHaveBeenLastCalledWith("p1", "github:octo/hello#7");
  });

  it('says "showing N of M" when GitHub has more than were fetched (REQ-GH-04)', async () => {
    const { section } = await show(
      inbox({
        reviewRequests: [pr({ number: 1 }), pr({ number: 2 })],
        totalReviewRequests: 120,
        mentions: [pr({ number: 3 })],
        totalMentions: 1,
        notifications: [
          {
            threadId: null,
            repo: "octo/hello",
            title: "n",
            subjectType: "PullRequest",
            reason: "comment",
            updatedAt: "t",
            prNumber: 4,
            url: null,
          },
        ],
        moreNotifications: true,
      }),
    );
    // The empty group is left out (WA-21).
    expect(headings(section)).toEqual([
      "Review requests showing 2 of 120",
      "Mentions 1",
      "Notifications showing the first 1",
    ]);
  });

  it("a project without a GitHub repository shows nothing global (H9)", async () => {
    const { section } = await show({ kind: "noRepository" });
    // One line (DEC-000051); the button below leads to the repositories to tick.
    expect(section).toHaveTextContent(
      "No GitHub repository: no Git remote of this project is on github.com.",
    );
    expect(within(section).getByRole("button", { name: "Open GitHub settings" })).toBeVisible();
    expect(within(section).queryByRole("list")).toBeNull();
  });

  it("each project reads its own source", async () => {
    const theirs = createSource<GithubInbox>({
      fetch: async () => inbox({ reviewRequests: [pr({ title: "Not ours" })] }),
      interval: null,
    });
    const asked: string[] = [];
    const { section } = await show({ kind: "noRepository" }, undefined, (id, ours) => {
      asked.push(id);
      return id === "p1" ? ours : theirs;
    });
    expect(asked).toContain("p1");
    expect(asked).not.toContain("p2");
    expect(section).not.toHaveTextContent("Not ours");
  });

  it("says how to get gh, or to log in", async () => {
    const { section, openUrl } = await show({ kind: "ghMissing" });
    expect(section).toHaveTextContent("gh auth login");
    expect(section).toHaveTextContent("not found");
    // Not one distribution's command (WA-19): the install page for every one.
    expect(section).not.toHaveTextContent("dnf");
    fireEvent.click(within(section).getByRole("button", { name: "cli.github.com" }));
    expect(openUrl).toHaveBeenLastCalledWith(GH_INSTALL_URL);
  });

  // T-INV-37, WA-19: each reason has its own sentence, none of them "no GitHub repository".
  it.each([
    [{ kind: "gitMissing" } as GithubInbox, "Git was not found on PATH"],
    [{ kind: "notRepository" } as GithubInbox, "not in a Git repository"],
    [
      { kind: "gitFailed", message: "Git 2.25.0 or newer is needed, found 2.20.0" } as GithubInbox,
      "could not read this project's Git remotes: Git 2.25.0 or newer is needed",
    ],
    [{ kind: "notLoggedIn" } as GithubInbox, "no longer accepts its login"],
    [{ kind: "rateLimited", resetAt: null } as GithubInbox, "wait a few minutes"],
    // TASK-000031: repositories are ticked in the settings, but none (or none still found under the project).
    [{ kind: "noneChosen" } as GithubInbox, "No repository ticked, or the ticked ones are gone."],
  ])("%o has its own sentence", async (answer, text) => {
    const { section } = await show(answer);
    expect(section).toHaveTextContent(text);
    expect(section).not.toHaveTextContent("No GitHub repository");
  });

  it("a rate limit says until when GitHub asks to wait (WA-19)", async () => {
    const resetAt = 1_764_000_060;
    const { section } = await show({ kind: "rateLimited", resetAt });
    expect(section).toHaveTextContent(`it asks to wait until ${resetTime(resetAt)}.`);
    expect(resetTime(resetAt)).toMatch(/\d/);
  });

  it("a pull request with a notification is listed and counted once, marked unread (WA-22)", async () => {
    const { section } = await show(
      inbox({
        reviewRequests: [pr({ number: 1, unread: true })],
        mine: [pr({ number: 2, title: "Mine", unread: true }), pr({ number: 3, title: "Quiet" })],
        notifications: [
          {
            threadId: null,
            repo: "octo/hello",
            title: "v1",
            subjectType: "Release",
            reason: "subscribed",
            updatedAt: "t",
            prNumber: null,
            url: "https://github.com/octo/hello",
          },
        ],
      }),
    );
    // One review request + the unread own pull request + one notification.
    expect(section.querySelector(".widget__count")).toHaveTextContent("3");
    const requests = within(within(section).getByRole("region", { name: "Review requests" }));
    expect(requests.getByRole("listitem")).toHaveTextContent(/^PR Fix it #1 · ann · .* · unread$/);
    const mine = within(within(section).getByRole("region", { name: "Your pull requests" }));
    const [unread, quiet] = mine.getAllByRole("listitem");
    expect(unread).toHaveTextContent(/^PR Mine #2 · ann · .* · unread$/);
    expect(quiet).not.toHaveTextContent("unread");
    const notes = within(within(section).getByRole("region", { name: "Notifications" }));
    // No age when GitHub's time does not parse, and no separator left for it.
    expect(notes.getByRole("listitem")).toHaveTextContent(/^release v1 subscribed$/);
  });

  it("without notifications shown, no unread marks and no count for them", async () => {
    const { section } = await show(
      inbox({ reviewRequests: [pr({ number: 1, unread: true })], mine: [pr({ unread: true })] }),
      { notifications: false, showOwner: true },
    );
    expect(section).not.toHaveTextContent("unread");
    expect(section.querySelector(".widget__count")).toHaveTextContent("1");
  });

  it("reasons are plain words (WA-22)", () => {
    expect(reasonText("review_requested", "PullRequest")).toBe("review requested");
    expect(reasonText("mention", "Issue")).toBe("mentioned");
    expect(reasonText("author", "PullRequest")).toBe("your pull request");
    expect(reasonText("author", "Issue")).toBe("your issue");
    expect(reasonText("ci_activity", "CheckSuite")).toBe("CI");
    expect(reasonText("comment", "PullRequest")).toBe("you commented");
    expect(reasonText("some_new_reason", "PullRequest")).toBe("some new reason");
    expect(subjectText("PullRequest")).toBeNull();
    expect(subjectText("Issue")).toBe("issue");
    expect(subjectText("CheckSuite")).toBe("CI run");
    expect(subjectText("SomeNewType")).toBe("some new type");
  });

  it("with nothing listed, one line says so instead of four empty groups (WA-21)", async () => {
    const { section } = await show(inbox({ repos: ["octo/hello", "me/app"] }));
    expect(section).toHaveTextContent("Nothing needs your attention in octo/hello, me/app.");
    expect(within(section).queryAllByRole("heading")).toHaveLength(0);
  });

  // T-INV-38 (WA-20): two-line rows with the kind, the title, the number, the author and the age.
  it("a row says its kind, number, author and age; the age's tooltip is the local time (WA-20)", async () => {
    const at = new Date(Date.now() - 3 * 3_600_000 - 60_000).toISOString();
    const { section } = await show(
      inbox({
        reviewRequests: [pr({ number: 12, title: "Speed up", author: "bo", updatedAt: at })],
      }),
    );
    const row = within(section).getByRole("listitem");
    // The project's only repository is not repeated on the row (WA-21); it is on the top line.
    expect(row).toHaveTextContent(/^PR Speed up #12 · bo · 3 h ago$/);
    expect(within(row).getByText("3 h ago")).toHaveAttribute(
      "title",
      new Date(Date.parse(at)).toLocaleString(),
    );
    expect(section.querySelector(".github__repos")).toHaveTextContent("octo/hello");
  });

  it("with several repositories (ticked across the project's folders), each row names its own (TASK-000031)", async () => {
    const { section } = await show(
      inbox({
        repos: ["octo/hello", "octo/lib"],
        reviewRequests: [pr({ number: 1 }), pr({ repo: "octo/lib", number: 2 })],
      }),
    );
    const rows = within(section).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("octo/hello#1");
    expect(rows[1]).toHaveTextContent("octo/lib#2");
    expect(section.querySelector(".github__repos")).toHaveTextContent("octo/hello, octo/lib");
  });

  it("itemKind() and ageOf()", () => {
    expect(itemKind({ pullRequest: true, draft: false })).toBe("PR");
    expect(itemKind({ pullRequest: true, draft: true })).toBe("draft");
    expect(itemKind({ pullRequest: false, draft: false })).toBe("issue");
    const now = Date.parse("2026-11-30T12:00:00Z");
    expect(ageOf("2026-11-30T11:58:00Z", now)).toBe("2 min ago");
    expect(ageOf("2026-11-28T12:00:00Z", now)).toBe("2 days ago");
    // A time in the future (clock skew) is "just now"; one that does not parse is none.
    expect(ageOf("2026-11-30T12:05:00Z", now)).toBe("just now");
    expect(ageOf("yesterday", now)).toBeNull();
  });

  it("each group is one tab stop: the arrows move between its rows, Right to Mark as read (T-INV-46, WA-36)", async () => {
    const { section } = await show(
      inbox({
        reviewRequests: [
          pr({
            number: 1,
            unread: true,
            unreadThreads: [{ threadId: "21", updatedAt: "2026-11-29T12:00:00Z" }],
          }),
          pr({ number: 2, title: "Two" }),
          // Opens nothing (no address): still reachable, marked as such.
          pr({ number: 3, title: "Three", pullRequest: false, url: "" }),
        ],
        mine: [pr({ number: 4, title: "Mine" })],
      }),
      undefined,
      undefined,
      { markRead: vi.fn(), markAllRead: vi.fn() },
    );
    const group = within(section).getByRole("region", { name: "Review requests" });
    const opens = [...group.querySelectorAll<HTMLElement>(".github__open")];
    const mark = within(group).getByRole("button", { name: "Mark octo/hello#1 as read" });
    expect(opens.map((b) => b.tabIndex)).toEqual([0, -1, -1]);
    expect(mark.tabIndex).toBe(-1);
    expect(opens[2]).toHaveAttribute("aria-disabled", "true");
    // Another group has its own tab stop.
    const mine = within(section).getByRole("region", { name: "Your pull requests" });
    expect(mine.querySelector(".github__open")).toHaveAttribute("tabindex", "0");
    opens[0]!.focus();
    fireEvent.keyDown(opens[0]!, { key: "ArrowRight" });
    expect(mark).toHaveFocus();
    fireEvent.keyDown(mark, { key: "ArrowDown" });
    expect(opens[1]).toHaveFocus();
    fireEvent.keyDown(opens[1]!, { key: "End" });
    expect(opens[2]).toHaveFocus();
    expect(opens.map((b) => b.tabIndex)).toEqual([-1, -1, 0]);
  });

  it('keeps "Notifications" for "Mark all as read" while only rows above are unread', async () => {
    const { section } = await show(
      inbox({
        reviewRequests: [
          pr({
            unread: true,
            unreadThreads: [{ threadId: "21", updatedAt: "2026-11-29T12:00:00Z" }],
          }),
        ],
      }),
      undefined,
      undefined,
      { markRead: vi.fn(), markAllRead: vi.fn() },
    );
    const notes = within(within(section).getByRole("region", { name: "Notifications" }));
    expect(notes.getByText("No other unread notifications.")).toBeInTheDocument();
    expect(notes.getByRole("button", { name: "Mark all as read" })).toBeInTheDocument();
  });

  // T-INV-38 (WA-29): the login command can be copied; a project without GitHub can go to the widget's settings.
  describe("states with a button", () => {
    it.each([[{ kind: "ghMissing" } as GithubInbox], [{ kind: "notLoggedIn" } as GithubInbox]])(
      "%o: Copy puts `gh auth login` on the clipboard and says so",
      async (answer) => {
        const copy = vi.fn(async () => undefined);
        const { section, notify } = await show(answer, undefined, undefined, { copy });
        fireEvent.click(within(section).getByRole("button", { name: "Copy gh auth login" }));
        await act(async () => undefined);
        expect(copy).toHaveBeenCalledExactlyOnceWith("gh auth login");
        expect(notify).toHaveBeenCalledWith("Copied “gh auth login”.", "info");
      },
    );

    it("a failed copy is a warning", async () => {
      const copy = vi.fn(async () => Promise.reject(new Error("no clipboard")));
      const { section, notify } = await show({ kind: "notLoggedIn" }, undefined, undefined, {
        copy,
      });
      fireEvent.click(within(section).getByRole("button", { name: "Copy gh auth login" }));
      await act(async () => undefined);
      expect(notify).toHaveBeenCalledWith("Could not copy: no clipboard", "warning");
    });

    it("without a clipboard, the command is shown without a button", async () => {
      const { section } = await show({ kind: "notLoggedIn" });
      expect(section).toHaveTextContent("gh auth login");
      expect(within(section).queryByRole("button", { name: /Copy/ })).toBeNull();
    });

    it.each([
      [{ kind: "noRepository" } as GithubInbox],
      [{ kind: "notRepository" } as GithubInbox],
      [{ kind: "noneChosen" } as GithubInbox],
    ])("%o: Open GitHub settings goes to the widget's section", async (answer) => {
      const { section, openView } = await show(answer);
      // From the keyboard (no pointer: detail 0) the focus moves there too.
      fireEvent.click(within(section).getByRole("button", { name: "Open GitHub settings" }), {
        detail: 0,
      });
      expect(openView).toHaveBeenCalledWith("p1", "settings");
      expect(settingsTabRequest.getState().section.p1).toEqual({
        tab: "project",
        id: "settings-widget-github",
        focus: true,
      });
      clearSettingsSectionRequest("p1");
      clearSettingsTabRequest("p1");
    });
  });

  // T-INV-39 (WA-16, DEC-000014 `gh_mark_read`): marking as read, on a click only, one request, never resent.
  describe("marking as read", () => {
    const note = (over: Partial<GithubNotification>): GithubNotification => ({
      threadId: "11",
      repo: "octo/hello",
      title: "v1",
      subjectType: "Release",
      reason: "subscribed",
      updatedAt: "2026-11-29T10:00:00Z",
      prNumber: null,
      url: "https://github.com/octo/hello",
      ...over,
    });
    const unreadPr = pr({
      number: 1,
      unread: true,
      unreadThreads: [{ threadId: "21", updatedAt: "2026-11-29T12:00:00Z" }],
    });
    const deferred = () => {
      let resolve!: (r: GithubMarkRead) => void;
      const promise = new Promise<GithubMarkRead>((r) => (resolve = r));
      return { promise, resolve };
    };
    const count = (section: HTMLElement) => section.querySelector(".widget__count")?.textContent;
    const region = (section: HTMLElement, name: string) =>
      within(within(section).getByRole("region", { name }));

    it("a notification goes at once, the count with it, and stays gone while GitHub still lists it", async () => {
      const pending = deferred();
      const markRead = vi.fn(() => pending.promise);
      let answer = inbox({ notifications: [note({}), note({ threadId: "12", title: "v2" })] });
      const { section, source, notify } = await show(() => answer, undefined, undefined, {
        markRead,
        markAllRead: vi.fn(),
      });
      expect(count(section)).toBe("2");
      fireEvent.click(
        region(section, "Notifications").getByRole("button", { name: 'Mark "v1" as read' }),
      );
      expect(markRead).toHaveBeenCalledExactlyOnceWith(["11"]);
      // Optimistic: gone before GitHub answers.
      expect(region(section, "Notifications").getAllByRole("listitem")).toHaveLength(1);
      expect(count(section)).toBe("1");
      await act(async () => pending.resolve({ kind: "done" }));
      expect(notify).not.toHaveBeenCalled();
      // A read that started before the mark still has it: still hidden.
      await act(async () => source.trigger());
      expect(section).not.toHaveTextContent("v1");
      // Newer activity on the same thread shows it again.
      answer = inbox({ notifications: [note({ updatedAt: "2026-11-30T08:00:00Z" })] });
      await act(async () => source.trigger());
      expect(region(section, "Notifications").getByRole("listitem")).toHaveTextContent("v1");
      expect(markRead).toHaveBeenCalledTimes(1);
    });

    it("a refusal brings the row back, says why, and is not sent again", async () => {
      const markRead = vi.fn(async (): Promise<GithubMarkRead> => ({
        kind: "failed",
        message: "gh: Not Found (HTTP 404)",
      }));
      const { section, notify, fetch } = await show(
        inbox({ notifications: [note({})] }),
        undefined,
        undefined,
        { markRead, markAllRead: vi.fn() },
      );
      fireEvent.click(
        region(section, "Notifications").getByRole("button", { name: 'Mark "v1" as read' }),
      );
      await act(async () => undefined);
      expect(region(section, "Notifications").getByRole("listitem")).toHaveTextContent("v1");
      expect(notify).toHaveBeenCalledExactlyOnceWith(
        'Could not mark the notification "v1" as read: gh: Not Found (HTTP 404)',
        "error",
      );
      expect(markRead).toHaveBeenCalledTimes(1);
      expect(fetch).toHaveBeenCalledTimes(1);
    });

    it("a failed call (IPC) is a refusal too", async () => {
      const markRead = vi.fn(() => Promise.reject({ kind: "Io", message: "broken" }));
      const { section, notify } = await show(
        inbox({ notifications: [note({})] }),
        undefined,
        undefined,
        { markRead, markAllRead: vi.fn() },
      );
      fireEvent.click(
        region(section, "Notifications").getByRole("button", { name: 'Mark "v1" as read' }),
      );
      await act(async () => undefined);
      expect(region(section, "Notifications").getByRole("listitem")).toHaveTextContent("v1");
      expect(notify).toHaveBeenCalledWith(expect.stringContaining("broken"), "error");
    });

    it("an item's unread mark is marked read through its thread", async () => {
      const markRead = vi.fn(async (): Promise<GithubMarkRead> => ({ kind: "done" }));
      const { section } = await show(inbox({ reviewRequests: [unreadPr] }), undefined, undefined, {
        markRead,
        markAllRead: vi.fn(),
      });
      const requests = region(section, "Review requests");
      expect(requests.getByRole("listitem")).toHaveTextContent("· unread");
      fireEvent.click(requests.getByRole("button", { name: "Mark octo/hello#1 as read" }));
      await act(async () => undefined);
      expect(markRead).toHaveBeenCalledExactlyOnceWith(["21"]);
      expect(requests.getByRole("listitem")).not.toHaveTextContent("unread");
      // Still a review request: listed and counted, only no longer unread.
      expect(requests.getByRole("listitem")).toHaveTextContent("Fix it");
      expect(requests.queryByRole("button", { name: /Mark/ })).toBeNull();
    });

    it("an item unread without a thread id, or a notification without one, has no button", async () => {
      const { section } = await show(
        inbox({
          reviewRequests: [pr({ unread: true })],
          notifications: [note({ threadId: null })],
        }),
        undefined,
        undefined,
        { markRead: vi.fn(), markAllRead: vi.fn() },
      );
      expect(within(section).queryByRole("button", { name: /^Mark .* as read$/ })).toBeNull();
    });

    it('"Mark all as read" marks each repository up to the newest notification shown there', async () => {
      const markAllRead = vi.fn(async (): Promise<GithubMarkRead> => ({ kind: "done" }));
      const { section, notify } = await show(
        inbox({
          repos: ["octo/hello", "me/app"],
          reviewRequests: [unreadPr],
          notifications: [
            note({}),
            note({
              threadId: "13",
              repo: "me/app",
              title: "app",
              updatedAt: "2026-11-28T09:00:00Z",
            }),
          ],
        }),
        undefined,
        undefined,
        { markRead: vi.fn(), markAllRead },
      );
      expect(count(section)).toBe("3");
      fireEvent.click(within(section).getByRole("button", { name: "Mark all as read" }));
      await act(async () => undefined);
      expect(markAllRead).toHaveBeenCalledExactlyOnceWith("p1", [
        { repo: "octo/hello", lastReadAt: "2026-11-29T12:00:00Z" },
        { repo: "me/app", lastReadAt: "2026-11-28T09:00:00Z" },
      ]);
      // Nothing left in Notifications: the group goes (WA-21).
      expect(within(section).queryByRole("region", { name: "Notifications" })).toBeNull();
      expect(section).not.toHaveTextContent("unread");
      expect(count(section)).toBe("1");
      expect(within(section).queryByRole("button", { name: "Mark all as read" })).toBeNull();
      expect(notify).toHaveBeenCalledWith(
        "The notifications of 2 repositories are marked as read.",
        "info",
      );
    });

    it("a rate limit brings the rows back and says until when, without asking GitHub again", async () => {
      const resetAt = 1_764_000_060;
      const markAllRead = vi.fn(async (): Promise<GithubMarkRead> => ({
        kind: "rateLimited",
        resetAt,
      }));
      const { section, notify, fetch } = await show(
        inbox({ notifications: [note({})] }),
        undefined,
        undefined,
        { markRead: vi.fn(), markAllRead },
      );
      fireEvent.click(within(section).getByRole("button", { name: "Mark all as read" }));
      await act(async () => undefined);
      expect(region(section, "Notifications").getByRole("listitem")).toHaveTextContent("v1");
      expect(notify).toHaveBeenCalledExactlyOnceWith(
        `Could not mark the notifications as read: GitHub's rate limit is reached; it asks to wait until ${resetTime(resetAt)}.`,
        "warning",
      );
      expect(fetch).toHaveBeenCalledTimes(1);
    });

    it.each([
      [{ kind: "notLoggedIn" } as GithubMarkRead, "gh is not logged in", "error"],
      [{ kind: "unknown", message: "timed out" } as GithubMarkRead, "no clear answer", "warning"],
      [{ kind: "ghMissing" } as GithubMarkRead, "was not found", "error"],
    ])("%o brings the row back, says so and reads the list again", async (result, text, level) => {
      const markRead = vi.fn(async () => result);
      const { section, notify, fetch } = await show(
        inbox({ notifications: [note({})] }),
        undefined,
        undefined,
        { markRead, markAllRead: vi.fn() },
      );
      fireEvent.click(
        region(section, "Notifications").getByRole("button", { name: 'Mark "v1" as read' }),
      );
      await act(async () => undefined);
      expect(region(section, "Notifications").getByRole("listitem")).toHaveTextContent("v1");
      expect(notify).toHaveBeenCalledWith(expect.stringContaining(text), level);
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(markRead).toHaveBeenCalledTimes(1);
    });

    it("nothing to mark without the notifications shown", async () => {
      const { section } = await show(
        inbox({ reviewRequests: [unreadPr], notifications: [note({})] }),
        { notifications: false, showOwner: true },
        undefined,
        { markRead: vi.fn(), markAllRead: vi.fn() },
      );
      expect(within(section).queryByRole("button", { name: /as read/ })).toBeNull();
    });

    it("opening an item marks nothing read (DEC-000014)", async () => {
      const markRead = vi.fn();
      const markAllRead = vi.fn();
      const { section, openView } = await show(
        inbox({ reviewRequests: [unreadPr], notifications: [note({ prNumber: 4, url: null })] }),
        undefined,
        undefined,
        { markRead, markAllRead },
      );
      fireEvent.click(region(section, "Review requests").getByRole("button", { name: /Fix it/ }));
      fireEvent.click(
        region(section, "Notifications").getByRole("button", { name: /^release v1 #4/ }),
      );
      expect(openView).toHaveBeenCalledTimes(2);
      expect(markRead).not.toHaveBeenCalled();
      expect(markAllRead).not.toHaveBeenCalled();
    });
  });
});

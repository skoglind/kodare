// T-M12-03 — the Changelog widget (AC-M12-05, AC-M12-06); T-INV-44 — actionable commits, errors, releases;
// T-INV-36 — a row opens the commit document.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ChangelogView, EffectiveSettings } from "../../ipc/types";
import { createGlobalSettingsStore } from "../../state/settingsStore";
import { createSource, type Source } from "../../state/sources";
import { WorkspacePanel } from "../WorkspacePanel";
import {
  changelogWidget,
  commitUrl,
  createReleaseChoice,
  rangeText,
  releaseUrl,
  type ChangelogServices,
} from "./ChangelogWidget";

const NOW_S = Math.floor(Date.now() / 1000);

const VIEW: ChangelogView = {
  git: {
    kind: "commits",
    commits: [
      { hash: "bbb2222", subject: "Add the thing", author: "Ada", time: NOW_S - 3 * 3600 },
      { hash: "aaa1111", subject: "Fix it", author: "Bo", time: NOW_S - 2 * 86_400 },
    ],
    more: false,
    tag: "v0.3.0",
  },
  release: null,
  tags: [
    { name: "v0.3.0", time: NOW_S - 5 * 86_400 },
    { name: "v0.2.0", time: NOW_S - 30 * 86_400 },
  ],
  github: null,
};

interface Shown {
  openFile: ReturnType<typeof vi.fn>;
  openView: ReturnType<typeof vi.fn>;
  section: HTMLElement;
  source: Source<ChangelogView>;
  fetch: ReturnType<typeof vi.fn>;
  services: ChangelogServices & {
    copy: ReturnType<typeof vi.fn>;
    openUrl: ReturnType<typeof vi.fn>;
    notify: ReturnType<typeof vi.fn>;
  };
}

async function show(
  view: ChangelogView | ((release: string | null) => Promise<ChangelogView>),
  opts: { services?: boolean; views?: boolean } = {},
): Promise<Shown> {
  const release = createReleaseChoice();
  const fetch = vi.fn(async () => {
    const chosen = release.getState().byProject.p1 ?? null;
    return typeof view === "function" ? view(chosen) : view;
  });
  const source = createSource<ChangelogView>({ fetch, interval: null });
  const services = {
    release,
    copy: vi.fn(async () => undefined),
    openUrl: vi.fn(async () => undefined),
    notify: vi.fn(),
  };
  const settings = createGlobalSettingsStore();
  settings.setState({
    settings: {
      workspace: { widgets: [{ id: "changelog", visible: true }] },
    } as unknown as EffectiveSettings,
  });
  const openFile = vi.fn();
  const openView = vi.fn();
  render(
    <WorkspacePanel
      projectId="p1"
      services={{
        widgets: [changelogWidget(() => source, opts.services === false ? undefined : services)],
        settings,
        openFile,
        ...(opts.views === false ? {} : { openView }),
      }}
      collapsed={[]}
      shown
      onCollapse={vi.fn()}
    />,
  );
  await act(async () => undefined);
  return {
    openFile,
    openView,
    section: screen.getByRole("region", { name: /Changelog/ }),
    source,
    fetch,
    services,
  };
}

const rows = (section: HTMLElement) =>
  within(within(section).getByRole("list", { name: "Commits" }))
    .getAllByRole("button")
    .filter((b) => b.classList.contains("commits__row"));

describe("Changelog widget", () => {
  it("lists the commits one line each, the range from Git, with no link to the changelog file (AC-M12-05, D-094)", async () => {
    const { section } = await show(VIEW, { views: false });
    expect(within(section).queryByRole("button", { name: /changelog\.md/ })).toBeNull();
    expect(section).toHaveTextContent("2 commits since v0.3.0 · from Git");
    const [first, second] = rows(section);
    expect(first).toHaveTextContent("Add the thing");
    expect(first).toHaveTextContent("Ada · 3 h ago");
    expect(second).toHaveTextContent("Bo · 2 days ago");
    // The hash and the absolute time are in the tooltip.
    expect(first!.title).toMatch(/^bbb2222 — Add the thing\nAda, \d{4}-\d\d-\d\d \d\d:\d\d$/);
    // The header counts the unreleased commits.
    expect(section.querySelector(".widget__count")).toHaveTextContent("2");
  });

  it("without a tag lists the commits and says so; more than the cap is marked", async () => {
    const { section } = await show({
      ...VIEW,
      git: {
        ...(VIEW.git as Extract<ChangelogView["git"], { kind: "commits" }>),
        more: true,
        tag: null,
      },
      tags: [],
    });
    expect(section).toHaveTextContent("No tag yet: the last 2 commits");
    // No tags: nothing to pick.
    expect(within(section).queryByRole("combobox")).toBeNull();
  });

  it("names Git's state when there are no commits to list", async () => {
    const { section } = await show({ ...VIEW, git: { kind: "notRepository" }, tags: [] });
    expect(section).toHaveTextContent("This folder is not in a Git repository.");
    cleanup();
    const missing = await show({ ...VIEW, git: { kind: "gitMissing" }, tags: [] });
    expect(missing.section).toHaveTextContent(
      "Git was not found on PATH. Install Git to see the commits.",
    );
  });

  it("keeps the list after a failed refresh, marked stale with Git's message (WA-32)", async () => {
    let fail = false;
    const { section, source } = await show(async () => {
      if (fail) throw { kind: "unavailable", message: "Git did not finish within 5 s" };
      return VIEW;
    });
    fail = true;
    await act(async () => source.trigger());
    await act(async () => undefined);
    expect(section).toHaveTextContent(
      "Could not refresh: Git did not finish within 5 s. Showing what was read",
    );
    expect(rows(section)).toHaveLength(2);
  });

  it("shows hidden characters in Git's text as U+FFFD (F-M12-S-06)", async () => {
    const { section } = await show({
      ...VIEW,
      git: {
        kind: "commits",
        commits: [{ hash: "ccc3333", subject: "bad‮ref", author: "A", time: NOW_S }],
        more: false,
        tag: null,
      },
    });
    expect(section).toHaveTextContent("bad�ref");
  });
});

describe("Changelog commits are actionable (T-INV-44, WA-31)", () => {
  it("Enter or a click opens the commit document (T-INV-36, D-228)", async () => {
    const { section, openView } = await show(VIEW);
    const [first, second] = rows(section);
    expect(first).not.toHaveAttribute("aria-expanded");
    expect(first!.title).toMatch(/\nOpen the commit$/);
    fireEvent.click(first!);
    expect(openView).toHaveBeenCalledWith("p1", "commit:bbb2222");
    // The keyboard activates a row as a click with detail 0.
    fireEvent.click(second!, { detail: 0 });
    expect(openView).toHaveBeenLastCalledWith("p1", "commit:aaa1111");
  });

  it("the commits are one tab stop with arrow keys, Home and End", async () => {
    const { section } = await show({
      ...VIEW,
      git: {
        kind: "commits",
        commits: [
          { hash: "c3", subject: "three", author: "A", time: NOW_S },
          { hash: "c2", subject: "two", author: "A", time: NOW_S },
          { hash: "c1", subject: "one", author: "A", time: NOW_S },
        ],
        more: false,
        tag: null,
      },
    });
    const list = rows(section);
    expect(list.map((b) => b.tabIndex)).toEqual([0, -1, -1]);
    list[0]!.focus();
    fireEvent.keyDown(list[0]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(list[1]);
    fireEvent.keyDown(list[1]!, { key: "End" });
    expect(document.activeElement).toBe(list[2]);
    expect(rows(section).map((b) => b.tabIndex)).toEqual([-1, -1, 0]);
    fireEvent.keyDown(list[2]!, { key: "Home" });
    expect(document.activeElement).toBe(list[0]);
    fireEvent.keyDown(list[0]!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(list[0]);
  });

  it("the context menu copies the hash or the subject and opens the commit on GitHub", async () => {
    const { section, services } = await show({ ...VIEW, github: "owner/repo" });
    const [first] = rows(section);
    fireEvent.contextMenu(first!.closest("li")!, { clientX: 10, clientY: 20 });
    const menu = screen.getByRole("menu", { name: "Actions for commit bbb2222" });
    expect(menu).toHaveTextContent("bbb2222: Add the thing");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((m) => m.textContent),
    ).toEqual(["Open commit", "Copy hash", "Copy subject", "Open on GitHub"]);
    await act(async () =>
      fireEvent.click(within(menu).getByRole("menuitem", { name: "Copy hash" })),
    );
    expect(services.copy).toHaveBeenCalledWith("bbb2222");
    expect(services.notify).toHaveBeenCalledWith("Copied the hash bbb2222.", "info");

    fireEvent.contextMenu(first!.closest("li")!, { clientX: 10, clientY: 20 });
    await act(async () =>
      fireEvent.click(screen.getByRole("menuitem", { name: "Open on GitHub" })),
    );
    expect(services.openUrl).toHaveBeenCalledWith("https://github.com/owner/repo/commit/bbb2222");

    services.copy.mockRejectedValueOnce({ kind: "unavailable", message: "no clipboard" });
    fireEvent.contextMenu(first!.closest("li")!, { clientX: 10, clientY: 20 });
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Copy subject" })));
    expect(services.notify).toHaveBeenLastCalledWith(
      "Could not copy the subject: no clipboard",
      "error",
    );
  });

  it("without a GitHub repository there is no GitHub item; the Menu key opens the menu and Escape returns the focus", async () => {
    vi.useFakeTimers();
    try {
      const { section } = await show(VIEW);
      const [first] = rows(section);
      first!.focus();
      fireEvent.keyDown(first!, { key: "F10", shiftKey: true });
      const menu = screen.getByRole("menu");
      expect(within(menu).queryByRole("menuitem", { name: "Open on GitHub" })).toBeNull();
      expect(menu.contains(document.activeElement)).toBe(true);
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
      act(() => vi.runAllTimers());
      expect(screen.queryByRole("menu")).toBeNull();
      expect(document.activeElement).toBe(first);
    } finally {
      vi.useRealTimers();
    }
  });

  it("without services the rows are plain (no menu, nothing to open)", async () => {
    const { section } = await show(VIEW, { services: false, views: false });
    const [first] = rows(section);
    expect(first!.title).not.toMatch(/Open the commit/);
    fireEvent.contextMenu(first!.closest("li")!, { clientX: 1, clientY: 1 });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(within(section).queryByRole("combobox")).toBeNull();
  });
});

describe("Changelog releases (T-INV-44, WA-33, DEC-000014 changelog_scope)", () => {
  const RELEASE: ChangelogView = {
    ...VIEW,
    git: {
      kind: "commits",
      commits: [{ hash: "ddd4444", subject: "Ship it", author: "Ada", time: NOW_S - 86_400 * 6 }],
      more: false,
      tag: "v0.2.0",
    },
    release: "v0.3.0",
    github: "owner/repo",
  };

  it("a release picked from the tags lists its commits since the tag before it", async () => {
    const { section, services, fetch } = await show(async (release) =>
      release === "v0.3.0" ? RELEASE : VIEW,
    );
    const picker = within(section).getByRole("combobox", { name: "Show" });
    expect(
      within(picker)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Unreleased", "v0.3.0 (5 days ago)", "v0.2.0 (30 days ago)"]);
    await act(async () => fireEvent.change(picker, { target: { value: "v0.3.0" } }));
    await act(async () => undefined);
    expect(services.release.getState().byProject.p1).toBe("v0.3.0");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(section).toHaveTextContent("v0.3.0: 1 commit since v0.2.0 · from Git");
    expect(rows(section)).toHaveLength(1);
    // A release is history: no count in the header.
    expect(section.querySelector(".widget__count")).toBeNull();
    fireEvent.click(within(section).getByRole("button", { name: "Release on GitHub" }));
    expect(services.openUrl).toHaveBeenCalledWith(
      "https://github.com/owner/repo/releases/tag/v0.3.0",
    );
    // Back to the unreleased commits.
    await act(async () => fireEvent.change(picker, { target: { value: "" } }));
    await act(async () => undefined);
    expect(services.release.getState().byProject.p1).toBeNull();
    expect(section).toHaveTextContent("2 commits since v0.3.0");
  });

  it("right after a release the empty list offers what went into it", async () => {
    const { section, services } = await show(async (release) =>
      release === "v0.3.0"
        ? RELEASE
        : { ...VIEW, git: { kind: "commits", commits: [], more: false, tag: "v0.3.0" } },
    );
    expect(section).toHaveTextContent("No commits since v0.3.0 · from Git");
    expect(section.querySelector(".widget__count")).toBeNull();
    await act(async () =>
      fireEvent.click(within(section).getByRole("button", { name: "Show what went into v0.3.0" })),
    );
    await act(async () => undefined);
    expect(services.release.getState().byProject.p1).toBe("v0.3.0");
    expect(section).toHaveTextContent("v0.3.0: 1 commit since v0.2.0");
  });

  it("names the range in words", () => {
    const commits = (n: number, more: boolean, tag: string | null): ChangelogView["git"] => ({
      kind: "commits",
      commits: Array.from({ length: n }, (_, i) => ({
        hash: `h${i}`,
        subject: "s",
        author: "a",
        time: 0,
      })),
      more,
      tag,
    });
    expect(rangeText({ ...VIEW, git: commits(1, false, "v1") })).toBe("1 commit since v1");
    expect(rangeText({ ...VIEW, git: commits(200, true, "v1") })).toBe("200+ commits since v1");
    expect(rangeText({ ...VIEW, git: commits(0, false, "v1") })).toBe("No commits since v1");
    expect(rangeText({ ...VIEW, git: commits(3, false, null) })).toBe("No tag yet: 3 commits");
    expect(rangeText({ ...VIEW, release: "v2", git: commits(2, false, "v1") })).toBe(
      "v2: 2 commits since v1",
    );
    expect(rangeText({ ...VIEW, release: "v1", git: commits(4, false, null) })).toBe(
      "v1: 4 commits, the first release",
    );
    expect(rangeText({ ...VIEW, git: { kind: "notRepository" } })).toBe("");
  });

  it("links only to a usable GitHub repository, commit and tag", () => {
    expect(commitUrl("o/n", "abc1234")).toBe("https://github.com/o/n/commit/abc1234");
    expect(commitUrl("o/n", "not-hex")).toBeNull();
    expect(commitUrl(null, "abc1234")).toBeNull();
    expect(commitUrl("../x", "abc1234")).toBeNull();
    expect(releaseUrl("o/n", "release/1.0 #2")).toBe(
      "https://github.com/o/n/releases/tag/release%2F1.0%20%232",
    );
  });
});

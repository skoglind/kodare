// T-INV-36 — a file's or folder's Git history as a document.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { GitLog } from "../../ipc/types";
import { HistoryView, type HistoryViewServices } from "./HistoryView";

const NOW_S = Math.floor(Date.now() / 1000);
const LOG: GitLog = {
  kind: "commits",
  commits: [
    { hash: "bbb2222", subject: "Change b", author: "Ada", time: NOW_S - 3600 },
    { hash: "aaa1111", subject: "Add a", author: "Bo", time: NOW_S - 86_400 * 2 },
  ],
  more: false,
  tag: null,
};

async function show(path: string, log: GitLog | (() => Promise<GitLog>) = LOG) {
  let changed: () => void = () => undefined;
  const services = {
    gitHistory: vi.fn<HistoryViewServices["gitHistory"]>(async () =>
      typeof log === "function" ? log() : log,
    ),
    gitChanges: vi.fn((_id: string, l: () => void) => {
      changed = l;
      return () => undefined;
    }),
    copy: vi.fn(async () => undefined),
    notify: vi.fn(),
  };
  const openCommit = vi.fn();
  render(<HistoryView projectId="p1" path={path} services={services} openCommit={openCommit} />);
  await act(async () => undefined);
  return { services, openCommit, changed: () => changed() };
}

const rows = () =>
  within(screen.getByRole("list", { name: /^Commits that changed/ })).getAllByRole("button");

describe("History document (T-INV-36)", () => {
  it("lists the commits that changed a file, newest first; a commit opens its document", async () => {
    const { services, openCommit } = await show("src/b.ts");
    expect(services.gitHistory).toHaveBeenCalledWith("p1", "src/b.ts");
    expect(screen.getByRole("heading", { name: "History of src/b.ts" })).toBeInTheDocument();
    expect(
      screen.getByText(/2 commits changed it, newest first\. From Git; a file's history/),
    ).toBeVisible();
    const [first, second] = rows();
    expect(first).toHaveTextContent("bbb2222Change bAda · 1 h ago");
    fireEvent.click(first!);
    expect(openCommit).toHaveBeenCalledWith("bbb2222");
    // One tab stop: the arrows move, Enter opens.
    first!.focus();
    fireEvent.keyDown(first!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(second);
  });

  it("the context menu opens the commit or copies its hash", async () => {
    const { services, openCommit } = await show("");
    expect(screen.getByRole("heading", { name: "History of the project folder" })).toBeVisible();
    fireEvent.contextMenu(rows()[1]!.closest("li")!, { clientX: 5, clientY: 5 });
    const menu = screen.getByRole("menu", { name: "Actions for commit aaa1111" });
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((m) => m.textContent),
    ).toEqual(["Open commit", "Copy hash", "Copy subject"]);
    await act(async () =>
      fireEvent.click(within(menu).getByRole("menuitem", { name: "Copy hash" })),
    );
    expect(services.copy).toHaveBeenCalledWith("aaa1111");
    expect(services.notify).toHaveBeenCalledWith("Copied the hash aaa1111.", "info");
    fireEvent.contextMenu(rows()[0]!.closest("li")!, { clientX: 5, clientY: 5 });
    fireEvent.click(screen.getByRole("menuitem", { name: "Open commit" }));
    expect(openCommit).toHaveBeenCalledWith("bbb2222");
  });

  it("is read again when Git changes, and keeps the list when that fails", async () => {
    let fail = false;
    const { services, changed } = await show("a.txt", async () => {
      if (fail) throw { kind: "unavailable", message: "git log failed: x" };
      return LOG;
    });
    fail = true;
    await act(async () => changed());
    expect(services.gitHistory).toHaveBeenCalledTimes(2);
    expect(rows()).toHaveLength(2);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not read it again: git log failed: x",
    );
  });

  it("names the bound when there are more commits", async () => {
    await show("a.txt", { ...LOG, more: true });
    expect(screen.getByText(/The 2 most recent commits that changed it/)).toBeVisible();
  });

  it("says when no commit changed it", async () => {
    await show("new.txt", { kind: "commits", commits: [], more: false, tag: null });
    expect(screen.getByText(/No commits have changed it\./)).toBeVisible();
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("says when the folder is not in a repository", async () => {
    await show("a.txt", { kind: "notRepository" });
    expect(screen.getByText("This folder is not in a Git repository.")).toBeVisible();
  });

  it("a first read that fails is an alert", async () => {
    await show("a.txt", async () => Promise.reject({ kind: "unavailable", message: "too slow" }));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not read the history of a.txt: too slow",
    );
  });
});

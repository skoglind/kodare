// T-INV-57 — the start screen: recent folders (UX-03) and help links (UX-04).
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { RecentFolder } from "../state/recentFolders";
import { ISSUES_URL, MANUAL_URL } from "./ExternalLink";
import { StartScreen, type StartScreenProps } from "./StartScreen";

const folder = (root: string, exists: boolean | null = true): RecentFolder => ({
  root,
  name: root.split("/").pop()!,
  parent: root.slice(0, root.lastIndexOf("/")).replace(/^\/home\/u/, "~"),
  exists,
});

function setup(over: Partial<StartScreenProps> = {}) {
  const props: StartScreenProps = {
    openKeys: "Ctrl+Shift+N",
    onOpenFolder: vi.fn(),
    recent: [],
    onOpenRecent: vi.fn(),
    onForgetRecent: vi.fn(),
    onShown: vi.fn(),
    openUrl: vi.fn(async () => undefined),
    ...over,
  };
  const view = render(<StartScreen {...props} />);
  return { props, view };
}

describe("StartScreen", () => {
  it("on first run: Open folder with its keys and the help links, no recent list", () => {
    const { props } = setup();
    expect(screen.getByText("No folder is open.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open folder" }));
    expect(props.onOpenFolder).toHaveBeenCalled();
    expect(screen.getByText("Ctrl+Shift+N")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Recent folders" })).toBeNull();
    // The links open in the system browser, never in Kodare's window.
    fireEvent.click(screen.getByRole("link", { name: "Manual" }));
    expect(props.openUrl).toHaveBeenCalledWith(MANUAL_URL);
    expect(screen.getByRole("link", { name: "Report a problem" })).toHaveAttribute(
      "href",
      ISSUES_URL,
    );
    // The backend is asked which recent folders exist when the screen is shown.
    expect(props.onShown).toHaveBeenCalledTimes(1);
  });

  it("without the browser service, the addresses are text; unbound Open folder shows no keys", () => {
    setup({ openUrl: undefined, openKeys: "" });
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText(MANUAL_URL)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open folder" })).not.toHaveAttribute(
      "aria-keyshortcuts",
    );
  });

  it("lists recent folders: one opens on a click, a missing one says so and can be removed", () => {
    const { props } = setup({
      recent: [folder("/home/u/src/app"), folder("/home/u/gone", false)],
    });
    expect(screen.getByRole("heading", { name: "Recent folders" })).toBeInTheDocument();
    const app = screen.getByRole("button", { name: /^app/ });
    expect(app).toHaveAttribute("title", "/home/u/src/app");
    expect(app).toHaveTextContent("~/src");
    fireEvent.click(app);
    expect(props.onOpenRecent).toHaveBeenCalledWith("/home/u/src/app");
    // The missing one is not a button to open; its remove button is described as not found.
    expect(screen.queryByRole("button", { name: /^gone/ })).toBeNull();
    const remove = screen.getByRole("button", { name: "Remove gone (~) from the list" });
    expect(remove).toHaveAccessibleDescription("Not found");
    fireEvent.click(remove);
    expect(props.onForgetRecent).toHaveBeenCalledWith("/home/u/gone");
  });

  it("keeps the focus in the list after a removal: the next row, else the previous, else Open folder", () => {
    vi.useFakeTimers();
    try {
      const recent = [folder("/a/one"), folder("/a/two"), folder("/a/three")];
      const { props, view } = setup({ recent });
      const rerender = (list: RecentFolder[]) =>
        view.rerender(<StartScreen {...props} recent={list} />);

      fireEvent.click(screen.getByRole("button", { name: "Remove one (/a) from the list" }));
      rerender(recent.slice(1));
      act(() => void vi.runAllTimers());
      expect(screen.getByRole("button", { name: /^two/ })).toHaveFocus();

      fireEvent.click(screen.getByRole("button", { name: "Remove three (/a) from the list" }));
      rerender([recent[1]!]);
      act(() => void vi.runAllTimers());
      expect(screen.getByRole("button", { name: /^two/ })).toHaveFocus();

      fireEvent.click(screen.getByRole("button", { name: "Remove two (/a) from the list" }));
      rerender([]);
      act(() => void vi.runAllTimers());
      expect(screen.getByRole("button", { name: "Open folder" })).toHaveFocus();
    } finally {
      vi.useRealTimers();
    }
  });
});

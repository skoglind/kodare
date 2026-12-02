// T-M4-06 — the project bar keeps its hands off the focus while a close is being asked about.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { OpenProject } from "../state/projects";
import { projectState } from "../test/fixtures";
import { ProjectTabs, type ProjectTabsProps } from "./ProjectTabs";

const project = (id: string): OpenProject => ({
  id,
  root: `/${id}`,
  name: id,
  projectId: id,
  persistent: true,
  state: projectState(),
});

function setup(onClose: ProjectTabsProps["onClose"]) {
  const props: ProjectTabsProps = {
    projects: [project("a"), project("b")],
    activeId: "a",
    explorerVisible: true,
    documentsVisible: true,
    onActivate: vi.fn(),
    onClose,
    onOpen: vi.fn(),
    onToggleExplorer: vi.fn(),
    onToggleDocuments: vi.fn(),
  };
  const view = render(<ProjectTabs {...props} />);
  return {
    props,
    rerender: (p: Partial<ProjectTabsProps>) => view.rerender(<ProjectTabs {...props} {...p} />),
  };
}

describe("ProjectTabs focus after a close", () => {
  it("does not take the focus while the project is still open (its questions and save dialogs have it)", async () => {
    let finish: (closed: boolean) => void = () => undefined;
    const { props, rerender } = setup(() => new Promise<boolean>((r) => (finish = r)));
    fireEvent.click(screen.getByRole("button", { name: "Close a" }));
    const field = document.createElement("input");
    document.body.append(field);
    field.focus();
    // The project's state changes meanwhile (a document saved): the bar keeps its hands off.
    rerender({ projects: [{ ...props.projects[0]!, state: projectState() }, props.projects[1]!] });
    expect(field).toHaveFocus();
    // Cancelled: a later change does not move the focus either.
    await act(async () => finish(false));
    rerender({ projects: [props.projects[1]!], activeId: "b" });
    expect(field).toHaveFocus();
    field.remove();
  });

  it("moves the focus to the new active tab once the project is gone", async () => {
    const { props, rerender } = setup(async () => true);
    fireEvent.click(screen.getByRole("button", { name: "Close a" }));
    await act(async () => undefined);
    rerender({ projects: [props.projects[1]!], activeId: "b" });
    expect(screen.getByRole("button", { name: "b" })).toHaveFocus();
  });
});

describe("ProjectTabs gaps (T-INV-57, UX-16, UX-03)", () => {
  const at = (id: string, root: string): OpenProject => ({
    ...project(id),
    root,
    name: root.split("/").pop()!,
  });

  function bar(over: Partial<ProjectTabsProps> = {}) {
    const props: ProjectTabsProps = {
      projects: [at("a", "/w/app"), at("b", "/p/app"), at("c", "/w/web")],
      activeId: "a",
      explorerVisible: true,
      documentsVisible: true,
      onActivate: vi.fn(),
      onClose: vi.fn(async () => true),
      onOpen: vi.fn(),
      onToggleExplorer: vi.fn(),
      onToggleDocuments: vi.fn(),
      onMove: vi.fn(),
      onCopyPath: vi.fn(),
      ...over,
    };
    render(<ProjectTabs {...props} />);
    return props;
  }

  it("shows the parent folder of projects whose names clash", () => {
    bar();
    expect(screen.getByRole("button", { name: "app — w" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "app — p" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "web" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close app — p" })).toBeInTheDocument();
  });

  it("closes a tab on a middle click", () => {
    const props = bar();
    fireEvent(
      screen.getByRole("button", { name: "web" }),
      new MouseEvent("auxclick", { bubbles: true, button: 1 }),
    );
    expect(props.onClose).toHaveBeenCalledWith("c");
  });

  it("has a tab menu from the keyboard: copy path, move, close others; Escape returns the focus to the tab", async () => {
    const props = bar();
    const tab = screen.getByRole("button", { name: "app — p" });
    tab.focus();
    fireEvent.keyDown(tab, { key: "F10", shiftKey: true });
    expect(screen.getByRole("menu", { name: "Project app — p" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Move left" })).toBeEnabled();
    expect(screen.getByRole("menuitem", { name: "Move right" })).toBeEnabled();
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy path" }));
    expect(props.onCopyPath).toHaveBeenCalledWith("/p/app");
    expect(tab).toHaveFocus();

    fireEvent.contextMenu(tab);
    fireEvent.click(screen.getByRole("menuitem", { name: "Move left" }));
    expect(props.onMove).toHaveBeenCalledWith("b", -1);

    fireEvent.contextMenu(tab);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(tab).toHaveFocus();

    fireEvent.contextMenu(tab);
    await act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: "Close other projects" }));
    });
    expect(vi.mocked(props.onClose).mock.calls).toEqual([["a"], ["c"]]);
  });

  it("stops closing the others when one is kept open", async () => {
    const onClose = vi.fn(async (id: string) => id !== "a");
    bar({ onClose });
    fireEvent.contextMenu(screen.getByRole("button", { name: "web" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: "Close other projects" }));
    });
    expect(onClose.mock.calls).toEqual([["a"]]);
  });

  it("disables moving past either end", () => {
    bar();
    fireEvent.contextMenu(screen.getByRole("button", { name: "app — w" }));
    expect(screen.getByRole("menuitem", { name: "Move left" })).toBeDisabled();
    expect(screen.getByRole("menuitem", { name: "Move right" })).toBeEnabled();
  });

  it("opens the folder picker from + while there is no recent folder to offer", () => {
    const props = bar({ recent: [], onOpenRecent: vi.fn() });
    fireEvent.click(screen.getByRole("button", { name: "Open folder" }));
    expect(props.onOpen).toHaveBeenCalled();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("makes + a menu of the recent folders; a missing one is shown and cannot be chosen", () => {
    const onOpenRecent = vi.fn();
    const onRecentMenu = vi.fn();
    const props = bar({
      recent: [
        { root: "/w/old", name: "old", parent: "/w", exists: true },
        { root: "/w/gone", name: "gone", parent: "/w", exists: false },
      ],
      onOpenRecent,
      onRecentMenu,
    });
    const add = screen.getByRole("button", { name: "Open folder" });
    expect(add).toHaveAttribute("aria-haspopup", "menu");
    add.focus();
    fireEvent.click(add);
    expect(onRecentMenu).toHaveBeenCalled();
    expect(add).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("menuitem", { name: "gone — /w (not found)" })).toBeDisabled();
    fireEvent.click(screen.getByRole("menuitem", { name: "old — /w" }));
    expect(onOpenRecent).toHaveBeenCalledWith("/w/old");
    expect(add).toHaveFocus();

    fireEvent.click(add);
    fireEvent.click(screen.getByRole("menuitem", { name: /^Open folder…/ }));
    expect(props.onOpen).toHaveBeenCalled();
  });
});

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

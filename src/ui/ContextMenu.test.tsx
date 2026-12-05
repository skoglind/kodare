// T-M2-05 review (F-T-M2-05-04): keyboard focus follows the highlighted item, Enter runs what has focus, Tab closes.
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ContextMenu } from "./ContextMenu";

function setup() {
  const onClose = vi.fn();
  const chosen: string[] = [];
  const item = (label: string, disabled = false) => ({
    label,
    disabled,
    onSelect: () => chosen.push(label),
  });
  render(
    <ContextMenu
      x={10}
      y={10}
      onClose={onClose}
      items={[item("Copy", true), item("Paste"), item("Zoom"), item("Clear")]}
    />,
  );
  return { onClose, chosen, menu: screen.getByRole("menu") };
}

describe("ContextMenu", () => {
  it("focuses the first enabled item and moves focus with the arrow keys, skipping disabled items", () => {
    const { menu } = setup();
    expect(screen.getByRole("menuitem", { name: "Paste" })).toHaveFocus();
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(screen.getByRole("menuitem", { name: "Zoom" })).toHaveFocus();
    fireEvent.keyDown(menu, { key: "ArrowUp" });
    fireEvent.keyDown(menu, { key: "ArrowUp" });
    expect(screen.getByRole("menuitem", { name: "Clear" })).toHaveFocus();
    // Only the focused item is in the tab order.
    const inTabOrder = screen
      .getAllByRole("menuitem")
      .filter((b) => b.getAttribute("tabindex") === "0");
    expect(inTabOrder.map((b) => b.textContent)).toEqual(["Clear"]);
  });

  it("Enter runs the focused item and closes the menu", () => {
    const { menu, chosen, onClose } = setup();
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    fireEvent.keyDown(screen.getByRole("menuitem", { name: "Zoom" }), { key: "Enter" });
    expect(chosen).toEqual(["Zoom"]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("Tab and Escape close the menu without choosing", () => {
    const { menu, chosen, onClose } = setup();
    fireEvent.keyDown(menu, { key: "Tab" });
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(chosen).toEqual([]);
  });

  it("an item may carry an icon (decorative) and a second line that is part of its name (TASK-000109)", () => {
    render(
      <ContextMenu
        x={0}
        y={0}
        onClose={vi.fn()}
        items={[
          { label: "Remove from Workspace", icon: "remove", onSelect: vi.fn() },
          { label: "Agents", detail: "Claude Code sessions", onSelect: vi.fn() },
        ]}
      />,
    );
    const remove = screen.getByRole("menuitem", { name: "Remove from Workspace" });
    expect(remove.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    expect(
      screen.getByRole("menuitem", { name: "Agents, Claude Code sessions" }),
    ).toBeInTheDocument();
  });
});

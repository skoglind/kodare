// T-INV-70 (STAB-24) — the drag handle between panels: movement relative to the drag's start, tracked on the window
// for the whole gesture, ended by a release, a cancel, a lost focus, a move without the button, or an unmount.
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { KEY_STEP, KEY_STEP_LARGE, Splitter } from "./Splitter";

function setup() {
  const onDragStart = vi.fn();
  const onDrag = vi.fn();
  const r = render(
    <Splitter
      orientation="vertical"
      label="Resize the sidebar"
      onDragStart={onDragStart}
      onDrag={onDrag}
    />,
  );
  const handle = screen.getByRole("separator", { name: "Resize the sidebar" });
  const move = (x: number, y: number, buttons = 1) =>
    fireEvent.pointerMove(window, { clientX: x, clientY: y, buttons });
  return { ...r, handle, onDragStart, onDrag, move };
}

const dragging = () => document.body.classList.contains("is-dragging--vertical");

describe("Splitter", () => {
  it("reports the movement since the drag started, until the release", () => {
    const { handle, onDragStart, onDrag, move } = setup();
    expect(handle).toHaveAttribute("aria-orientation", "vertical");
    fireEvent.pointerDown(handle, { button: 0, clientX: 100, clientY: 50 });
    expect(onDragStart).toHaveBeenCalledTimes(1);
    expect(dragging()).toBe(true);
    move(130, 45);
    move(90, 60);
    expect(onDrag.mock.calls).toEqual([
      [30, -5],
      [-10, 10],
    ]);
    fireEvent.pointerUp(window);
    expect(dragging()).toBe(false);
    move(200, 200);
    expect(onDrag).toHaveBeenCalledTimes(2);
  });

  it("ignores other buttons; a move without the button, a cancel or a lost focus ends the gesture", () => {
    const { handle, onDragStart, onDrag, move } = setup();
    fireEvent.pointerDown(handle, { button: 2, clientX: 0, clientY: 0 });
    expect(onDragStart).not.toHaveBeenCalled();
    for (const end of [
      () => move(5, 5, 0),
      () => fireEvent.pointerCancel(window),
      () => fireEvent.blur(window),
    ]) {
      fireEvent.pointerDown(handle, { button: 0, clientX: 0, clientY: 0 });
      expect(dragging()).toBe(true);
      end();
      expect(dragging()).toBe(false);
    }
    move(50, 50);
    expect(onDrag).not.toHaveBeenCalled();
  });

  it("an unmount during a drag ends it", () => {
    const { handle, onDrag, move, unmount } = setup();
    fireEvent.pointerDown(handle, { button: 0, clientX: 0, clientY: 0 });
    unmount();
    expect(dragging()).toBe(false);
    move(10, 10);
    expect(onDrag).not.toHaveBeenCalled();
  });
});

// T-INV-46 (UX-12, D-271): a splitter from the keyboard.
describe("Splitter from the keyboard", () => {
  it("is one tab stop; the arrows across it move it, each press a drag of its own (Shift: further)", () => {
    const { handle, onDragStart, onDrag } = setup();
    expect(handle).toHaveAttribute("tabindex", "0");
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    fireEvent.keyDown(handle, { key: "ArrowLeft", shiftKey: true });
    // Along it: nothing.
    fireEvent.keyDown(handle, { key: "ArrowUp" });
    expect(onDragStart).toHaveBeenCalledTimes(2);
    expect(onDrag.mock.calls).toEqual([
      [KEY_STEP, 0],
      [-KEY_STEP_LARGE, 0],
    ]);
    expect(dragging()).toBe(false);
  });

  it("a horizontal one moves with Up / Down; Enter and a double click reset it; it tells where it is", () => {
    const onDrag = vi.fn();
    const onReset = vi.fn();
    render(
      <Splitter
        orientation="horizontal"
        label="Resize terminals"
        onDragStart={vi.fn()}
        onDrag={onDrag}
        onReset={onReset}
        valueNow={59.6}
      />,
    );
    const handle = screen.getByRole("separator", { name: "Resize terminals" });
    expect(handle).toHaveAttribute("aria-valuenow", "60");
    fireEvent.keyDown(handle, { key: "ArrowDown" });
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    expect(onDrag.mock.calls).toEqual([[0, KEY_STEP]]);
    fireEvent.keyDown(handle, { key: "Enter" });
    fireEvent.doubleClick(handle);
    expect(onReset).toHaveBeenCalledTimes(2);
  });
});

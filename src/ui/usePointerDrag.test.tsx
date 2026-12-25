import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePointerDrag } from "./usePointerDrag";

function setup() {
  const log: string[] = [];
  const hook = renderHook(() =>
    usePointerDrag<string>({
      onStart: (s) => log.push(`start ${s}`),
      onMove: (s) => log.push(`move ${s}`),
      onDrop: (s) => log.push(`drop ${s}`),
      onEnd: (s) => log.push(`end ${s}`),
    }),
  );
  return { log, hook };
}

const move = (x: number, buttons = 1) =>
  act(() => {
    window.dispatchEvent(new PointerEvent("pointermove", { clientX: x, clientY: 0, buttons }));
  });
const escape = () => {
  const e = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
  act(() => void window.dispatchEvent(e));
  return e;
};

describe("usePointerDrag", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("Escape cancels a moving drag, prevents default and swallows the click", () => {
    const { log, hook } = setup();
    hook.result.current.begin("a", { clientX: 0, clientY: 0 });
    expect(escape().defaultPrevented).toBe(false);
    move(10);
    expect(escape().defaultPrevented).toBe(true);
    expect(log).toEqual(["start a", "move a", "end a"]);
    expect(hook.result.current.suppressClick.current).toBe(true);
  });

  it("a lost release, pointercancel and blur end the drag", () => {
    const { log, hook } = setup();
    hook.result.current.begin("a", { clientX: 0, clientY: 0 });
    move(10, 0);
    hook.result.current.begin("b", { clientX: 0, clientY: 0 });
    act(() => void window.dispatchEvent(new PointerEvent("pointercancel")));
    hook.result.current.begin("c", { clientX: 0, clientY: 0 });
    act(() => void window.dispatchEvent(new Event("blur")));
    expect(log).toEqual(["end a", "end b", "end c"]);
  });
});

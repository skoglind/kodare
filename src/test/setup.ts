import "@testing-library/jest-dom/vitest";
import { cleanup, configure, getConfig } from "@testing-library/react";
import { unstable_LowPriority, unstable_scheduleCallback } from "scheduler";
import { afterEach } from "vitest";

// Testing Library only auto-cleans with vitest globals enabled; unmount explicitly so renders (and their window
// listeners) never leak between tests.
afterEach(() => cleanup());

// `waitFor` / `findBy*` on a busy machine (T-INV-70). A render outside `act` (a fake IPC answer arriving) runs in
// tasks of React's scheduler: the commit, then the effects (the subscriptions of `useStore`, refs a key handler reads).
// On an idle machine both run in one task; on a busy one the scheduler's 5 ms frame runs out in between and it yields,
// and a `waitFor` that sees the commit lets the test go on before the effects: a theme switch nobody listens to yet,
// keys handled with the rows of the render before (the Explorer's theme and F2 tests, seen at load averages of
// 20-36; every run with KODARE_TEST_BUSY=1, busyClock.ts). So the wrapper also waits until the scheduler has run
// everything queued before it: a task of low priority runs after them.
const { asyncWrapper } = getConfig();
const drained = () =>
  new Promise<void>((resolve) => void unstable_scheduleCallback(unstable_LowPriority, resolve));
configure({
  asyncWrapper: (cb) =>
    asyncWrapper(async () => {
      const result = await cb();
      // Twice: effects may queue more work (a subscription that finds the store changed renders again).
      await drained();
      await drained();
      return result;
    }),
  // Rendering in jsdom on a machine at a load average of 20-36 is many times slower than on an idle one.
  asyncUtilTimeout: 5_000,
});

// CodeMirror measures text with Range geometry, which jsdom does not implement.
if (typeof Range !== "undefined") {
  const empty = () => {
    const list = [] as unknown as DOMRectList;
    Object.assign(list, { item: () => null });
    return list;
  };
  Range.prototype.getClientRects ??= empty;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect(0, 0, 0, 0);
}

// jsdom has no canvas (its getContext reports "not implemented"): the minimap (TASK-000096) then draws nothing. A test
// that looks at the drawing gives the canvas a context of its own (minimap.test.tsx).
if (typeof HTMLCanvasElement !== "undefined") HTMLCanvasElement.prototype.getContext = () => null;

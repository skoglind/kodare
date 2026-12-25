import "@testing-library/jest-dom/vitest";
import { cleanup, configure, getConfig } from "@testing-library/react";
import { unstable_LowPriority, unstable_scheduleCallback } from "scheduler";
import { afterEach } from "vitest";
import { resetKept } from "../state/keptView";

// Testing Library only auto-cleans with vitest globals enabled.
afterEach(() => {
  cleanup();
  resetKept();
});

// On a busy machine React's scheduler yields between a commit and its effects, so a `waitFor` that
// sees the commit would let the test go on before the effects (every run with KODARE_TEST_BUSY=1).
// A task of low priority runs after everything queued before it.
const { asyncWrapper } = getConfig();
const drained = () =>
  new Promise<void>((resolve) => void unstable_scheduleCallback(unstable_LowPriority, resolve));
configure({
  asyncWrapper: (cb) =>
    asyncWrapper(async () => {
      const result = await cb();
      // Twice: effects may queue more work.
      await drained();
      await drained();
      return result;
    }),
  // Rendering in jsdom at a load average of 20-36 is many times slower than on an idle machine.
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

// jsdom has no canvas: the minimap then draws nothing.
if (typeof HTMLCanvasElement !== "undefined") HTMLCanvasElement.prototype.getContext = () => null;

// jsdom has no layout, so these browser APIs are stubs that do nothing.
if (typeof window !== "undefined") {
  window.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.matchMedia ??= (query: string) =>
    ({
      matches: false,
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }) as unknown as MediaQueryList;
  Element.prototype.scrollIntoView ??= () => {};
  document.elementFromPoint ??= () => null;
}

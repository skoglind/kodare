import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// Testing Library only auto-cleans with vitest globals enabled; unmount explicitly so renders (and their window
// listeners) never leak between tests.
afterEach(() => cleanup());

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

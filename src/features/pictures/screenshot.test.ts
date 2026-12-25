import { expect, it, vi } from "vitest";
import { takeExpected } from "./pasted";
import { createScreenshots } from "./screenshot";

function setup() {
  const deps = {
    active: vi.fn((): string | null => "p1"),
    take: vi.fn(
      async (_: string | null): Promise<string | null> => ".kodare/pictures/screenshot.png",
    ),
    refresh: vi.fn(),
    open: vi.fn(),
    notify: vi.fn(),
  };
  return { deps, ask: createScreenshots(deps) };
}

it("goes to the project that is active when it is asked for, and opens ready for a comment", async () => {
  const { deps, ask } = setup();
  let done = (_: string | null) => {};
  deps.take.mockReturnValueOnce(new Promise((resolve) => (done = resolve)));
  const asked = ask();
  deps.active.mockReturnValue("p2");
  // A second click while the desktop is still asked.
  await ask();
  expect(deps.take).toHaveBeenCalledExactlyOnceWith("p1");
  done(".kodare/pictures/screenshot.png");
  await asked;
  expect(deps.refresh).toHaveBeenCalledExactlyOnceWith("p1");
  expect(deps.open).toHaveBeenCalledExactlyOnceWith("p1", ".kodare/pictures/screenshot.png");
  expect(takeExpected("p1", ".kodare/pictures/screenshot.png")).toBe(true);
  await ask();
  expect(deps.take).toHaveBeenLastCalledWith("p2");
});

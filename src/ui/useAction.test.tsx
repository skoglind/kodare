import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useAction } from "./useAction";

it("is busy while it runs, ignores a second run, says why it failed, and hands over a late answer", async () => {
  const { result, unmount } = renderHook(() => useAction());
  let fail!: (e: unknown) => void;
  const second = vi.fn(() => Promise.resolve());
  act(() => {
    result.current.run(() => new Promise((_, reject) => (fail = reject)));
    result.current.run(second);
  });
  expect(result.current.busy).toBe(true);
  act(() => result.current.run(second));
  expect(second).not.toHaveBeenCalled();
  await act(async () => fail({ kind: "Io", message: "disk full" }));
  expect(result.current).toMatchObject({ busy: false, error: "disk full" });

  let answer!: (text: string) => void;
  const done = vi.fn();
  act(() => result.current.run(() => new Promise<string>((resolve) => (answer = resolve)), done));
  expect(result.current).toMatchObject({ busy: true, error: null });
  unmount();
  await act(async () => answer("late"));
  expect(done).toHaveBeenCalledWith("late");
});

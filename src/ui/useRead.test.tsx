import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useRead } from "./useRead";

function later<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("useRead", () => {
  it("ignores an older answer that comes after a newer one", async () => {
    const first = later<string>();
    const second = later<string>();
    const reads = [first, second];
    let n = 0;
    const { result, rerender } = renderHook(
      ({ key }) => useRead(() => reads[n++]!.promise, [key]),
      { initialProps: { key: "a" } },
    );
    rerender({ key: "b" });
    await act(async () => second.resolve("second"));
    await waitFor(() => expect(result.current.data).toBe("second"));
    await act(async () => first.resolve("first"));
    expect(result.current.data).toBe("second");
  });
});

// TASK-000085 — a Settings section's outcome: a success is the green toast where the app shows one, an error stays
// the section's line; without the toast both stay the line.
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { SuccessToast, useStatusNote } from "./statusNote";

type Note = { error: boolean; text: string };

describe("useStatusNote", () => {
  it("sends a success to the toast and keeps an error as the line", () => {
    const toast = vi.fn();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <SuccessToast.Provider value={toast}>{children}</SuccessToast.Provider>
    );
    const { result } = renderHook(() => useStatusNote<Note>(), { wrapper });
    act(() => result.current[1]({ error: false, text: "Saved." }));
    expect(toast).toHaveBeenCalledWith("Saved.");
    expect(result.current[0]).toBeNull();
    act(() => result.current[1]({ error: true, text: "Could not save" }));
    expect(result.current[0]).toEqual({ error: true, text: "Could not save" });
    // A later success clears the failed line.
    act(() => result.current[1]({ error: false, text: "Saved." }));
    expect(result.current[0]).toBeNull();
  });

  it('a slow step still running ("Testing the connection…") stays the line until its outcome', () => {
    const toast = vi.fn();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <SuccessToast.Provider value={toast}>{children}</SuccessToast.Provider>
    );
    const { result } = renderHook(() => useStatusNote<Note>(), { wrapper });
    act(() => result.current[1]({ error: false, text: "Testing the connection\u2026" }));
    expect(toast).not.toHaveBeenCalled();
    expect(result.current[0]).toEqual({ error: false, text: "Testing the connection\u2026" });
    act(() => result.current[1]({ error: false, text: "Saved." }));
    expect(toast).toHaveBeenCalledWith("Saved.");
    expect(result.current[0]).toBeNull();
  });

  it("an { ok } outcome works the same", () => {
    const toast = vi.fn();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <SuccessToast.Provider value={toast}>{children}</SuccessToast.Provider>
    );
    const { result } = renderHook(() => useStatusNote<{ ok: boolean; text: string }>(), {
      wrapper,
    });
    act(() => result.current[1]({ ok: true, text: "Site confirmed." }));
    expect(toast).toHaveBeenCalledWith("Site confirmed.");
    act(() => result.current[1]({ ok: false, text: "No" }));
    expect(result.current[0]).toEqual({ ok: false, text: "No" });
  });

  it("without the toast a success stays the line", () => {
    const { result } = renderHook(() => useStatusNote<Note>());
    act(() => result.current[1]({ error: false, text: "Saved." }));
    expect(result.current[0]).toEqual({ error: false, text: "Saved." });
  });
});

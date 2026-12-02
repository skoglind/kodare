// T-INV-13 (WB-37, UX-13) — notices can be selected and copied; Dismiss still works.
// T-INV-59 (UX-10) — levels with their own look and role, info notices expire (not while held), Dismiss all.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Notices } from "./Notices";
import { INFO_EXPIRY_MS, SUCCESS_EXPIRY_MS, type Notice } from "../state/notices";

afterEach(() => {
  vi.useRealTimers();
});

describe("Notices", () => {
  it("their text is selectable (base.css .selectable); Dismiss removes one", () => {
    const onDismiss = vi.fn();
    const { container } = render(
      <Notices
        notices={[{ id: 3, text: "Could not save a.txt", level: "warning" }]}
        onDismiss={onDismiss}
      />,
    );
    const area = container.querySelector(".notices");
    expect(area).toHaveClass("selectable");
    expect(screen.getByText("Could not save a.txt").closest(".selectable")).toBe(area);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss notice" }));
    expect(onDismiss).toHaveBeenCalledWith(3);
  });

  it("each level has its own look; errors are alerts, info and warnings status, with the level for screen readers", () => {
    const notices: Notice[] = [
      { id: 1, text: "Copied a.txt", level: "info" },
      { id: 2, text: "Could not open the link", level: "warning" },
      { id: 3, text: "Could not save a.txt", level: "error" },
    ];
    render(<Notices notices={notices} onDismiss={vi.fn()} />);
    const alert = screen.getByRole("alert");
    const status = screen.getByRole("status");
    expect(within(alert).getByText("Could not save a.txt").closest(".notice")).toHaveClass(
      "notice--error",
    );
    expect(alert).toHaveTextContent("Error: Could not save a.txt");
    expect(within(status).getByText("Copied a.txt").closest(".notice")).toHaveClass("notice--info");
    expect(status).toHaveTextContent("Info: Copied a.txt");
    expect(within(status).getByText("Could not open the link").closest(".notice")).toHaveClass(
      "notice--warning",
    );
    expect(within(status).queryByText("Could not save a.txt")).toBeNull();
  });

  it("an info notice expires; warnings and errors stay", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    render(
      <Notices
        notices={[
          { id: 1, text: "Copied a.txt", level: "info" },
          { id: 2, text: "w", level: "warning" },
          { id: 3, text: "e", level: "error" },
        ]}
        onDismiss={onDismiss}
      />,
    );
    act(() => vi.advanceTimersByTime(INFO_EXPIRY_MS - 1));
    expect(onDismiss).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledWith(1);
    act(() => vi.advanceTimersByTime(INFO_EXPIRY_MS * 10));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("does not expire while the pointer is over the notices or the focus is in them", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    const { container } = render(
      <Notices notices={[{ id: 1, text: "Copied a.txt", level: "info" }]} onDismiss={onDismiss} />,
    );
    const area = container.querySelector(".notices")!;
    fireEvent.pointerEnter(area);
    act(() => vi.advanceTimersByTime(INFO_EXPIRY_MS * 2));
    expect(onDismiss).not.toHaveBeenCalled();
    fireEvent.pointerLeave(area);
    const dismiss = screen.getByRole("button", { name: "Dismiss notice" });
    act(() => dismiss.focus());
    act(() => vi.advanceTimersByTime(INFO_EXPIRY_MS * 2));
    expect(onDismiss).not.toHaveBeenCalled();
    act(() => dismiss.blur());
    // The full time again after it is let go.
    act(() => vi.advanceTimersByTime(INFO_EXPIRY_MS - 1));
    expect(onDismiss).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(onDismiss).toHaveBeenCalledWith(1);
  });

  it("Dismiss all shows with two or more text notices", () => {
    const onDismissAll = vi.fn();
    const one: Notice[] = [{ id: 1, text: "a", level: "warning" }];
    const { rerender } = render(
      <Notices notices={one} onDismiss={vi.fn()} onDismissAll={onDismissAll} />,
    );
    expect(screen.queryByRole("button", { name: /Dismiss all/ })).toBeNull();
    rerender(
      <Notices
        notices={[...one, { id: 2, text: "b", level: "error" }]}
        onDismiss={vi.fn()}
        onDismissAll={onDismissAll}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Dismiss all 2 notices" }));
    expect(onDismissAll).toHaveBeenCalledTimes(1);
  });

  it("a success notice is green, counts down and goes sooner than info (TASK-000085)", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    const { container } = render(
      <Notices notices={[{ id: 5, text: "Saved.", level: "success" }]} onDismiss={onDismiss} />,
    );
    const row = screen.getByText("Saved.").closest(".notice")!;
    expect(row).toHaveClass("notice--success");
    expect(screen.getByRole("status")).toHaveTextContent("Done: Saved.");
    const bar = row.querySelector(".notice__countdown")!;
    expect(bar).toHaveClass("notice__countdown--running");
    expect((bar as HTMLElement).style.animationDuration).toBe(`${SUCCESS_EXPIRY_MS}ms`);
    // Held by the pointer: the bar stands still (full) and nothing expires.
    fireEvent.pointerEnter(container.querySelector(".notices")!);
    expect(row.querySelector(".notice__countdown")).not.toHaveClass("notice__countdown--running");
    act(() => vi.advanceTimersByTime(SUCCESS_EXPIRY_MS * 2));
    expect(onDismiss).not.toHaveBeenCalled();
    fireEvent.pointerLeave(container.querySelector(".notices")!);
    act(() => vi.advanceTimersByTime(SUCCESS_EXPIRY_MS));
    expect(onDismiss).toHaveBeenCalledWith(5);
  });

  it("warnings and errors have no countdown", () => {
    render(<Notices notices={[{ id: 1, text: "w", level: "warning" }]} onDismiss={vi.fn()} />);
    expect(document.querySelector(".notice__countdown")).toBeNull();
  });
});

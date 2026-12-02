// TASK-000085 (DEC-000038) — the notice strip at the top: warnings and errors with their roles, Dismiss all, and the
// shown project's questions put into it through InStrip (in place without the strip).
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { InStrip, NoticeStrip, StripSlot } from "./NoticeStrip";
import type { Notice } from "../state/notices";

function Host({ notices, onDismiss }: { notices: Notice[]; onDismiss(id: number): void }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return (
    <>
      <NoticeStrip notices={notices} onDismiss={onDismiss} projectSlot={setSlot}>
        <div className="notice">a card</div>
      </NoticeStrip>
      <StripSlot.Provider value={slot}>
        <main aria-label="project">
          <InStrip>
            <div role="group" aria-label="Set up">
              question
            </div>
          </InStrip>
        </main>
      </StripSlot.Provider>
    </>
  );
}

describe("NoticeStrip", () => {
  it("holds errors as alerts, warnings and the app's cards as status, and the project's questions between", () => {
    const notices: Notice[] = [
      { id: 1, text: "Could not open the link", level: "warning" },
      { id: 2, text: "Could not save a.txt", level: "error" },
    ];
    render(<Host notices={notices} onDismiss={vi.fn()} />);
    const strip = screen.getByRole("region", { name: "Notices" });
    expect(within(strip).getByRole("alert")).toHaveTextContent("Error: Could not save a.txt");
    const status = within(strip).getByRole("status");
    expect(status).toHaveTextContent("Warning: Could not open the link");
    expect(status).toHaveTextContent("a card");
    // The question is rendered by the project but shown in the strip, not in the project's region.
    const question = within(strip).getByRole("group", { name: "Set up" });
    expect(
      within(screen.getByRole("main", { name: "project" })).queryByText("question"),
    ).toBeNull();
    // Order: errors, the project's questions, then the rest.
    const order = [...strip.querySelectorAll(".notice-strip__group")];
    expect(order.indexOf(question.parentElement!)).toBe(1);
  });

  it("Dismiss all dismisses each warning and error", () => {
    const onDismiss = vi.fn();
    render(
      <Host
        notices={[
          { id: 1, text: "w", level: "warning" },
          { id: 2, text: "e", level: "error" },
        ]}
        onDismiss={onDismiss}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Dismiss all 2 notices" }));
    expect(onDismiss.mock.calls.map((c) => c[0]).sort()).toEqual([1, 2]);
  });

  it("without the strip InStrip renders in place", () => {
    render(
      <main aria-label="project">
        <InStrip>
          <p>here</p>
        </InStrip>
      </main>,
    );
    expect(within(screen.getByRole("main", { name: "project" })).getByText("here")).toBeTruthy();
  });
});

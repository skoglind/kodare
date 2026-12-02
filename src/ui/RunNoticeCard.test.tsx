// T-INV-16 — the notice about how Kodare last ended, as shown: its text, Keep drafts (once, while drafts are off),
// Copy diagnostics after a crash, and dismissing it.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { RunStatus } from "../ipc/types";
import { createRunNotice, DRAFTS_OFFER } from "../state/runNotice";
import { RunNoticeCard } from "./RunNoticeCard";

async function show(
  s: Partial<RunStatus>,
  options: { draftsOn?: boolean; diagnostics?: boolean } = {},
) {
  let turnOn!: () => void;
  const services = {
    status: vi.fn(async () => ({ previous: null, pageEnd: null, draftsOffered: false, ...s })),
    draftsOn: () => options.draftsOn ?? false,
    turnOnDrafts: vi.fn(() => new Promise<void>((r) => (turnOn = r))),
    offered: vi.fn(async () => undefined),
  };
  const notice = createRunNotice(services);
  await notice.start(Promise.resolve());
  const onDiagnostics = vi.fn();
  render(
    <RunNoticeCard
      notice={notice.store}
      onDiagnostics={options.diagnostics === false ? undefined : onDiagnostics}
    />,
  );
  return { services, onDiagnostics, turnOn: () => turnOn() };
}

const unclean = { end: "unclean", startedMs: 1, version: "1", lostUnsaved: 0 } as const;

describe("RunNoticeCard", () => {
  it("after a crash: the text, Keep drafts and Copy diagnostics; Keep drafts turns them on", async () => {
    const t = await show({ previous: unclean });
    const card = screen.getByRole("group", { name: "How Kodare last ended" });
    expect(card.textContent).toContain("Kodare did not close properly");
    expect(card.textContent).toContain(DRAFTS_OFFER);
    fireEvent.click(screen.getByRole("button", { name: "Copy diagnostics" }));
    expect(t.onDiagnostics).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Keep drafts" }));
    expect(t.services.turnOnDrafts).toHaveBeenCalledTimes(1);
    expect(card.textContent).toContain("Turning on drafts");
    expect(screen.getByRole("button", { name: "Keep drafts" })).toHaveProperty("disabled", true);
    await act(async () => t.turnOn());
    expect(card.textContent).toContain("kept from now on");
    expect(screen.queryByRole("button", { name: "Keep drafts" })).toBeNull();
  });

  it("drafts on and no report service: neither button", async () => {
    await show({ previous: unclean }, { draftsOn: true, diagnostics: false });
    expect(screen.getByRole("group").textContent).toContain("offered in Documents");
    expect(screen.queryByRole("button", { name: "Keep drafts" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy diagnostics" })).toBeNull();
  });

  it("a session end that lost documents: no Copy diagnostics; dismissed with ×", async () => {
    await show({ previous: { ...unclean, end: "sessionEnd", lostUnsaved: 2 } });
    expect(screen.getByRole("group").textContent).toContain("2 unsaved documents");
    expect(screen.queryByRole("button", { name: "Copy diagnostics" })).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Dismiss the notice about how Kodare last ended" }),
    );
    expect(screen.queryByRole("group")).toBeNull();
  });

  it("nothing to say: nothing shown", async () => {
    await show({});
    expect(screen.queryByRole("group")).toBeNull();
  });
});

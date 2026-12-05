// Kodare's section of KODARE.md, the step "KODARE.md" of Kodare in this project (TASK-000069, TASK-000111, J8,
// AC-M8-03; DEC-000040): its state, Create / Add / Update written at once, and a section changed by hand replaced only
// after the preview is confirmed.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { BlockState, WriteOutcome } from "../../ipc/types";
import { createKodareMdDrafts } from "../../state/kodareMdDrafts";
import { fakePlan } from "../../state/kodareMdDrafts.testkit";
import { KodareMdStep, sectionLabel } from "./KodareSection";
import { KODARE_MD_VERSION } from "./kodareMd";

const base = { mtimeNs: "1", size: 1, sha256: "a" };

function setup(text: string) {
  const write = vi.fn(async (_id: string, _text: string, _b: unknown): Promise<WriteOutcome> => ({
    kind: "saved",
    baseline: base,
  }));
  const drafts = createKodareMdDrafts({
    read: async () => ({ text, baseline: base }),
    write,
    plan: fakePlan,
  });
  act(() => drafts.getState().load("p1"));
  render(<KodareMdStep n={2} projectId="p1" drafts={drafts} />);
  const draft = () => {
    const s = drafts.getState().byProject.p1;
    return s?.kind === "loaded" ? s.draft : null;
  };
  const saved = () => {
    const s = drafts.getState().byProject.p1;
    return s?.kind === "loaded" ? s.saved : null;
  };
  return { drafts, draft, saved, write };
}

describe("Kodare's section of KODARE.md in Settings (TASK-000069)", () => {
  it("adds the section and writes the file at once, against the version read", async () => {
    const { draft, saved, write } = setup("Mine\n");
    expect(await screen.findByRole("status")).toHaveTextContent("KODARE.md has no Kodare part");
    // Existing text: the change is shown first (AC-M8-06).
    fireEvent.click(screen.getByRole("button", { name: "Add Kodare's section…" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Change Kodare's section in KODARE.md",
    });
    expect(within(dialog).getByText(/Only Kodare's section changes/)).toBeInTheDocument();
    expect(within(dialog).getByText(/The file is written at once/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Change the file" }));
    await waitFor(() => expect(saved()).toBe("SECTION\n\nMine\n"));
    expect(write).toHaveBeenCalledWith("p1", "SECTION\n\nMine\n", base);
    expect(draft()).toBe("SECTION\n\nMine\n");
    expect(await screen.findByText(/is up to date/)).toBeInTheDocument();
    expect(screen.getByText("KODARE.md saved.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /section/ })).toBeNull();
  });

  it("a refused write is said, and no unsaved text is left behind", async () => {
    const { draft, write } = setup("Mine\n");
    write.mockResolvedValueOnce({ kind: "conflict", current: null } as never);
    fireEvent.click(await screen.findByRole("button", { name: "Add Kodare's section…" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Change Kodare's section in KODARE.md",
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Change the file" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/changed on disk.*Check again/);
    await waitFor(() => expect(draft()).toBe("Mine\n"));
  });

  it("a hand edit is replaced only after the preview is confirmed; Cancel keeps it", async () => {
    const { draft } = setup("HAND\nmine\n");
    expect(await screen.findByText("Kodare's section was changed by hand.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Review the update…" }));
    let dialog = await screen.findByRole("dialog", {
      name: "Change Kodare's section in KODARE.md",
    });
    expect(
      within(dialog).getByText(/Your changes inside Kodare's section are replaced/),
    ).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(draft()).toBe("HAND\nmine\n");
    fireEvent.click(screen.getByRole("button", { name: "Review the update…" }));
    dialog = await screen.findByRole("dialog", { name: "Change Kodare's section in KODARE.md" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Change the file" }));
    await waitFor(() => expect(draft()).toBe("SECTION\nmine\n"));
  });

  it("broken markers are explained and not offered a fix", async () => {
    setup("BROKEN\n");
    expect(
      await screen.findByText(/markers are broken \(line 1: x\); fix them by hand/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /section/ })).toBeNull();
  });

  it("names every state", () => {
    const states: BlockState[] = [
      { kind: "notInstalled" },
      { kind: "upToDate" },
      { kind: "updateAvailable", installed: 0 },
      { kind: "updateAvailable", installed: KODARE_MD_VERSION },
      { kind: "userModified", installed: 1 },
      { kind: "newer", installed: KODARE_MD_VERSION + 1 },
      { kind: "malformed", reason: "r" },
      { kind: "duplicate" },
    ];
    const labels = states.map(sectionLabel);
    expect(new Set(labels).size).toBe(states.length);
    expect(labels[3]).toContain("the AI workspace changed");
  });
});

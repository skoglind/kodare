// The CLAUDE.md block (TASK-000070, TASK-000111, AC-M8-05 / -06): its text, a missing CLAUDE.md created with only the
// block, and any change to an existing file shown as a diff and written only after the confirmation — the step
// "CLAUDE.md" of Kodare in this project.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Baseline, BlockPlan } from "../../ipc/types";
import { integrationPaths, renderClaudeMd } from "./claudeMd";
import { ClaudeMdStep, type ManagedFileServices } from "./ClaudeMdSection";

const base: Baseline = { mtimeNs: "1", size: 1, sha256: "a" };

describe("the CLAUDE.md block's text (AC-M8-05)", () => {
  it("names KODARE.md, the AI workspace, its decisions, tasks and worklog", () => {
    const body = renderClaudeMd({ dir: "workspace/", outside: false });
    for (const s of [
      "`KODARE.md`",
      "AI workspace: `workspace/`.",
      "`workspace/decisions/`",
      "`kodare-decision`",
      "`workspace/tasks/README.md`",
      "`workspace/worklog/worklog.md`",
      "`workspace/worklog/README.md`",
    ])
      expect(body).toContain(s);
    expect(body).not.toContain("outside the project");
    expect(body.endsWith("\n")).toBe(true);
    expect(body).not.toMatch(/<!-- KODARE:/);
  });

  it("an AI workspace outside the project is named as configured, with a warning", () => {
    const body = renderClaudeMd({ dir: "~/notes/ai", outside: true });
    expect(body).toContain(
      "`~/notes/ai/` (outside the project folder; on another machine it may be elsewhere)",
    );
  });

  it("in the Kodare layout, .claude/CLAUDE.md imports .kodare/KODARE.md (TASK-000080)", () => {
    const body = renderClaudeMd({ dir: ".kodare", outside: false, layout: true });
    // Verified with Claude Code 2.1.332: the import resolves from `.claude/`, and a root CLAUDE.md loads too.
    expect(body).toMatch(/^@\.\.\/\.kodare\/KODARE\.md$/m);
    for (const s of [
      "`.kodare/INDEX.md`",
      "`.kodare/decisions/README.md`",
      "`.kodare/tasks/`",
      "`.kodare/worklog/worklog.md`",
    ])
      expect(body).toContain(s);
    expect(body).not.toContain("in the project root");
    expect(integrationPaths(true)).toEqual({
      kodareMd: ".kodare/KODARE.md",
      claudeMd: ".claude/CLAUDE.md",
    });
    expect(integrationPaths(false)).toEqual({ kodareMd: "KODARE.md", claudeMd: "CLAUDE.md" });
  });
});

/** A fake file with a block: "BLOCK" is Kodare's, "HAND" a hand edit. */
function fake(initial: string | null) {
  let text = initial;
  const writes: string[] = [];
  const services: ManagedFileServices = {
    read: vi.fn(async () => (text === null ? null : { text, baseline: base })),
    write: vi.fn(async (_id: string, next: string) => {
      writes.push(next);
      text = next;
      return { kind: "saved" as const, baseline: base };
    }),
    plan: vi.fn(async (_id: string, t: string, confirmed: boolean): Promise<BlockPlan> => {
      if (t.includes("HAND"))
        return {
          state: { kind: "userModified", installed: 1 },
          next: confirmed ? t.replace("HAND", "BLOCK") : null,
          refused: confirmed ? null : "confirm first",
        };
      if (t.includes("BLOCK")) return { state: { kind: "upToDate" }, next: t, refused: null };
      return {
        state: { kind: "notInstalled" },
        next: t === "" ? "BLOCK\n" : `${t}\nBLOCK\n`,
        refused: null,
      };
    }),
  };
  const view = render(<ClaudeMdStep n={3} projectId="p1" services={services} />);
  const line = () =>
    screen.getByRole("region", { name: "CLAUDE.md" }).querySelector("[role='status']");
  return { services, writes, view, line };
}

describe("CLAUDE.md in Settings (TASK-000070, TASK-000111)", () => {
  it("a missing CLAUDE.md is created holding only the block, without a preview", async () => {
    const { writes, services, line } = fake(null);
    expect(
      await screen.findByText("Kodare creates it holding only its block."),
    ).toBeInTheDocument();
    expect(line()).toHaveTextContent("CLAUDE.md does not exist");
    fireEvent.click(screen.getByRole("button", { name: "Create CLAUDE.md" }));
    await waitFor(() => expect(writes).toEqual(["BLOCK\n"]));
    expect(services.write).toHaveBeenCalledWith("p1", "BLOCK\n", null);
    await waitFor(() => expect(line()).toHaveTextContent("CLAUDE.md is up to date"));
    expect(screen.getByText("CLAUDE.md created.")).toBeInTheDocument();
    // Done: folded to its line.
    expect(screen.queryByRole("button", { name: "Create CLAUDE.md" })).toBeNull();
  });

  it("an existing CLAUDE.md is changed only after the preview is confirmed; Cancel writes nothing", async () => {
    const { writes, services, line } = fake("# Mine\n");
    expect(await screen.findByText(/Kodare adds its block at the end/)).toBeInTheDocument();
    expect(line()).toHaveTextContent("CLAUDE.md has no Kodare part");
    fireEvent.click(screen.getByRole("button", { name: "Add Kodare's block…" }));
    let dialog = await screen.findByRole("dialog", { name: "Change CLAUDE.md" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(writes).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Add Kodare's block…" }));
    dialog = await screen.findByRole("dialog", { name: "Change CLAUDE.md" });
    expect(within(dialog).getByText(/Only Kodare's block changes/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Write CLAUDE.md" }));
    await waitFor(() => expect(writes).toEqual(["# Mine\n\nBLOCK\n"]));
    expect(services.write).toHaveBeenCalledWith("p1", "# Mine\n\nBLOCK\n", base);
  });

  it("a block changed by hand is replaced only with the confirmed plan", async () => {
    const { writes, services } = fake("# Mine\nHAND\n");
    expect(
      await screen.findByText("Kodare's block in CLAUDE.md was changed by hand."),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Review the update…" }));
    const dialog = await screen.findByRole("dialog", { name: "Change CLAUDE.md" });
    expect(services.plan).toHaveBeenLastCalledWith("p1", "# Mine\nHAND\n", true);
    fireEvent.click(within(dialog).getByRole("button", { name: "Write CLAUDE.md" }));
    await waitFor(() => expect(writes).toEqual(["# Mine\nBLOCK\n"]));
  });

  it("a file changed on disk meanwhile is not overwritten", async () => {
    const { services } = fake("# Mine\n");
    vi.mocked(services.write).mockResolvedValueOnce({ kind: "conflict", current: base });
    fireEvent.click(await screen.findByRole("button", { name: "Add Kodare's block…" }));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Write CLAUDE.md" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("changed on disk");
  });

  it("names the file where it is, waits for a usable AI workspace, and reads again on Check again", async () => {
    const { services, view, line } = fake(null);
    view.rerender(
      <ClaudeMdStep n={3} projectId="p1" services={services} name=".claude/CLAUDE.md" blocked />,
    );
    await waitFor(() => expect(line()).toHaveTextContent(".claude/CLAUDE.md does not exist"));
    expect(screen.getByRole("button", { name: "Create CLAUDE.md" })).toBeDisabled();
    expect(screen.getByText("Once the AI workspace is ready.")).toBeInTheDocument();
    expect(services.read).toHaveBeenCalledTimes(1);
    await act(async () => {
      view.rerender(
        <ClaudeMdStep
          n={3}
          projectId="p1"
          services={services}
          name=".claude/CLAUDE.md"
          check={1}
        />,
      );
    });
    expect(services.read).toHaveBeenCalledTimes(2);
  });
});

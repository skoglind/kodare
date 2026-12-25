import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { RuleUpdate, WriteOutcome } from "../../ipc/types";
import { managedFile } from "../../test/aiwsFixtures";
import { ManagedFileStep } from "./ManagedFileStep";
import type { InitServices } from "./IntegrationSection";
import type { RuleFileServices } from "./RuleUpdates";
import { SuccessToast } from "../settings/statusNote";

const base = { mtimeNs: "1", size: 1, sha256: "a" };

const update = (edited: boolean): RuleUpdate => ({
  path: ".kodare/tasks/README.md",
  root: "project",
  onDisk: 3,
  bundled: 4,
  edited,
  sha256: "a",
  content: "new rules\n",
});

function setup(list: RuleUpdate[]) {
  let pending = list;
  const write = vi.fn(async (..._args: unknown[]): Promise<WriteOutcome> => ({
    kind: "saved",
    baseline: base,
  }));
  const rules: RuleFileServices = {
    updates: vi.fn(async () => pending),
    read: vi.fn(async () => ({ text: "old rules\n", baseline: base })),
    write: async (...args) => {
      const out = await write(...args);
      if (out.kind === "saved") pending = [];
      return out;
    },
    render: vi.fn(async () => ({
      path: ".kodare/prompts/tasks-README-update.md",
      version: 4,
      unknown: [],
    })),
  };
  const send = vi.fn(async (_id: string, _line: string, _paths: readonly string[]) => undefined);
  const init = { upperState: () => "claude", send } as unknown as InitServices;
  const kodareMd = managedFile("PART\n");
  const toast = vi.fn();
  render(
    <SuccessToast.Provider value={toast}>
      <ManagedFileStep
        agent="Claude Code"
        n={2}
        file="KODARE.md"
        projectId="p1"
        services={kodareMd}
        rules={rules}
        init={init}
      />
    </SuccessToast.Provider>,
  );
  /** On disk, unseen: the next list says it. */
  const change = () => {
    pending = [update(true)];
    vi.mocked(rules.read).mockResolvedValue({
      text: "old rules\nmine\n",
      baseline: { ...base, sha256: "b" },
    });
  };
  return { rules, write, toast, send, change };
}

describe("rule file updates in the KODARE.md step", () => {
  it("a file changed after it was judged untouched is not replaced, but judged again", async () => {
    const { write, change } = setup([update(false)]);
    const button = await screen.findByRole("button", { name: "Update…" });
    change();
    fireEvent.click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent("changed on disk");
    expect(await screen.findByText(/changed by hand/)).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(write).not.toHaveBeenCalled();
  });

  it("a file changed on disk meanwhile is not written over", async () => {
    const { write } = setup([update(false)]);
    write.mockResolvedValueOnce({ kind: "conflict", current: null });
    fireEvent.click(await screen.findByRole("button", { name: "Update…" }));
    const dialog = await screen.findByRole("dialog", { name: "Update .kodare/tasks/README.md" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Update" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      ".kodare/tasks/README.md changed on disk; nothing was written.",
    );
  });
});

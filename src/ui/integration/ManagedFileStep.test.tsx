import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Baseline, BlockPlan, BlockState } from "../../ipc/types";
import { BASELINE } from "../../test/aiwsFixtures";
import { CLAUDE_MD_TEXT_VERSION } from "./agentFiles";
import type { InitServices } from "./IntegrationSection";
import { ManagedFileStep, type ManagedFileServices } from "./ManagedFileStep";

type Named = "KODARE.md" | "CLAUDE.md" | "AGENTS.md";

/** "PART" is Kodare's; `state`: what else the file holds. */
function setup(file: Named, initial: string, state?: BlockState) {
  let text = initial;
  let version = 1;
  const baseline = (): Baseline => ({ ...BASELINE, mtimeNs: String(version) });
  const services = {
    read: vi.fn(async () => ({ text, baseline: baseline() })),
    // As the backend: only over the version that was read.
    write: vi.fn(async (_id: string, next: string, from: Baseline | null) => {
      if (from?.mtimeNs !== baseline().mtimeNs)
        return { kind: "conflict" as const, current: baseline() };
      text = next;
      version++;
      return { kind: "saved" as const, baseline: baseline() };
    }),
    plan: vi.fn(async (_id: string, t: string): Promise<BlockPlan> => {
      if (state) return { state, next: null };
      if (t.includes("PART")) return { state: { kind: "upToDate" }, next: null };
      return { state: { kind: "notInstalled" }, next: `${t}\nPART\n` };
    }),
  } satisfies ManagedFileServices;
  const send = vi.fn(async (_id: string, _line: string, _paths: readonly string[]) => undefined);
  const init = { upperState: () => "claude", send } as unknown as InitServices;
  const update = {
    render: vi.fn(async (_id: string, _text: string) => ({
      path: ".kodare/prompts/update.md",
      version: 1,
      unknown: [],
    })),
    delivered: vi.fn(async (_id: string) => undefined),
  };
  const step = (check: number) => (
    <ManagedFileStep
      agent="Claude Code"
      n={2}
      file={file}
      projectId="p1"
      services={services}
      init={init}
      update={update}
      check={check}
    />
  );
  const view = render(step(0));
  let checks = 0;
  /** Written by someone else, and read again. */
  const change = async (next: string) => {
    text = next;
    version++;
    await act(async () => view.rerender(step(++checks)));
  };
  const line = () => screen.getByRole("region", { name: file }).querySelector("[role='status']");
  return { services, line, send, update, change, text: () => text };
}

const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

describe.each<[Named, string]>([
  ["KODARE.md", "section"],
  ["CLAUDE.md", "block"],
  ["AGENTS.md", "block"],
])("%s in Settings", (file, part) => {
  it("an existing file is changed only after the preview is confirmed; Cancel writes nothing", async () => {
    const { services, line, text } = setup(file, "# Mine\n");
    fireEvent.click(await screen.findByRole("button", { name: `Add Kodare's ${part}…` }));
    expect(line()).toHaveTextContent("No Kodare part");
    let dialog = await screen.findByRole("dialog", { name: `Change ${file}` });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(services.write).not.toHaveBeenCalled();
    press(`Add Kodare's ${part}…`);
    dialog = await screen.findByRole("dialog", { name: `Change ${file}` });
    expect(dialog).toHaveTextContent(`Only Kodare's ${part} changes`);
    fireEvent.click(within(dialog).getByRole("button", { name: `Write ${file}` }));
    expect(await screen.findByText(`${file} saved.`)).toBeInTheDocument();
    expect(text()).toBe("# Mine\n\nPART\n");
  });

  it.each(["read again meanwhile", "not read again"])(
    "a file changed while its preview is shown is not written over: %s",
    async (how) => {
      const t = setup(file, "# Mine\n");
      fireEvent.click(await screen.findByRole("button", { name: `Add Kodare's ${part}…` }));
      const dialog = await screen.findByRole("dialog");
      if (how === "not read again") {
        t.services.write.mockResolvedValueOnce({ kind: "conflict", current: BASELINE });
      } else await t.change("# Mine, more\n");
      const before = t.text();
      fireEvent.click(within(dialog).getByRole("button", { name: `Write ${file}` }));
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "changed on disk meanwhile; nothing was written",
      );
      expect(t.text()).toBe(before);
      // Asked again, it is about the text as it is now.
      press(`Add Kodare's ${part}…`);
      fireEvent.click(
        within(await screen.findByRole("dialog")).getByRole("button", { name: `Write ${file}` }),
      );
      await waitFor(() => expect(t.text()).toBe(`${before}\nPART\n`));
    },
  );
});

describe("what does not depend on the file", () => {
  it.each<[BlockState, RegExp]>([
    [{ kind: "userModified", installed: 0 }, /^Update available · changed by hand$/],
    [{ kind: "userModified", installed: CLAUDE_MD_TEXT_VERSION }, /^The AI workspace changed$/],
    [{ kind: "updateAvailable", installed: CLAUDE_MD_TEXT_VERSION }, /^The AI workspace changed$/],
    [{ kind: "newer", installed: 99 }, /^Written by a newer Kodare$/],
    [{ kind: "malformed", reason: "line 1: x" }, /markers are broken \(line 1: x\)/],
    [{ kind: "duplicate" }, /there twice/],
  ])("%o goes to Claude Code as a line shown first, and is never written", async (state, says) => {
    const { services, send, update } = setup("CLAUDE.md", "# Mine\nHAND\n", state);
    expect(await screen.findByText(says)).toBeInTheDocument();
    // A newer Kodare's part is left alone: folded, its action behind Details.
    const details = screen.queryByRole("button", { name: "Details" });
    if (details) fireEvent.click(details);
    press("Update…");
    let dialog = await screen.findByRole("alertdialog", { name: "Give Claude Code this line?" });
    expect(update.render).toHaveBeenCalledWith("p1", "# Mine\nHAND\n");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(send).not.toHaveBeenCalled();
    expect(update.delivered).not.toHaveBeenCalled();
    press("Update…");
    dialog = await screen.findByRole("alertdialog", { name: "Give Claude Code this line?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Sent to Claude Code.")).toBeInTheDocument();
    expect(send).toHaveBeenCalledWith(
      "p1",
      "Read .kodare/prompts/update.md in the project root folder and follow the instructions in it.",
      [".kodare/prompts/update.md"],
    );
    expect(update.delivered).toHaveBeenCalledWith("p1");
    expect(services.write).not.toHaveBeenCalled();
  });
});

// TASK-000071 (AC-M8-07): Settings › This project › Integration shows each part's state; "Create" writes a file that
// does not exist, "Review" goes to the part's own section; nothing is written by looking.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiwsStatus, Baseline, BlockPlan, BlockState } from "../../ipc/types";
import type { ManagedFileServices } from "./ClaudeMdSection";
import { IntegrationSection, type IntegrationViewServices } from "./IntegrationSection";

afterEach(cleanup);

const base: Baseline = { mtimeNs: "1", size: 1, sha256: "a" };

function file(text: string | null, state: BlockState): ManagedFileServices {
  let now = text;
  return {
    read: vi.fn(async () => (now === null ? null : { text: now, baseline: base })),
    write: vi.fn(async (_id: string, t: string) => {
      now = t;
      return { kind: "saved" as const, baseline: base };
    }),
    plan: vi.fn(async (): Promise<BlockPlan> => ({
      state: now === null ? { kind: "notInstalled" } : state,
      next: "BLOCK\n",
      refused: null,
    })),
  };
}

const aiws: AiwsStatus = {
  configured: ".kodare",
  source: "project",
  path: "/p/.kodare",
  wirePath: ".kodare",
  homePath: null,
  insideRoot: true,
  state: "ok",
  needsConfirmation: false,
  caution: null,
  owner: null,
  previous: null,
  heldBy: null,
};

describe("IntegrationSection", () => {
  it("shows each part, creates a missing file on Create and offers Review for the rest", async () => {
    const kodareMd = file(null, { kind: "upToDate" });
    const claudeMd = file("mine", { kind: "updateAvailable", installed: 1 });
    const services: IntegrationViewServices = {
      aiwsStatus: async () => aiws,
      kodareMd,
      claudeMd,
      names: async () => ({ kodareMd: ".kodare/KODARE.md", claudeMd: ".claude/CLAUDE.md" }),
    };
    await act(async () => {
      render(<IntegrationSection projectId="p1" services={services} />);
    });
    const view = screen.getByRole("group", { name: "Integration status" });
    expect(view.textContent).toContain(".kodare is ready");
    expect(view.textContent).toContain(".kodare/KODARE.md does not exist");
    expect(view.textContent).toContain(
      ".claude/CLAUDE.md: an update of Kodare's part is available",
    );
    expect(kodareMd.write).not.toHaveBeenCalled();
    expect(within(view).getAllByRole("button", { name: "Review" })).toHaveLength(1);
    await act(async () => {
      fireEvent.click(within(view).getByRole("button", { name: "Create" }));
    });
    expect(kodareMd.write).toHaveBeenCalledWith("p1", "BLOCK\n", null);
    expect(claudeMd.write).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toBe(".kodare/KODARE.md created.");
    expect(view.textContent).toContain(".kodare/KODARE.md is up to date");
  });

  it("says why it cannot read the AI workspace", async () => {
    const services: IntegrationViewServices = {
      aiwsStatus: async () => {
        throw new Error("gone");
      },
      kodareMd: file("K", { kind: "upToDate" }),
      claudeMd: file("C", { kind: "upToDate" }),
      names: async () => ({ kodareMd: "KODARE.md", claudeMd: "CLAUDE.md" }),
    };
    await act(async () => {
      render(<IntegrationSection projectId="p1" services={services} />);
    });
    expect(screen.getByRole("alert").textContent).toContain("gone");
  });

  it("Rebuild into Kodare's layout: shows the prompt and the line, sends only on the click (TASK-000083)", async () => {
    const send = vi.fn(async () => undefined);
    const services: IntegrationViewServices = {
      aiwsStatus: async () => ({
        ...aiws,
        configured: "workspace",
        path: "/p/workspace",
        wirePath: "workspace",
      }),
      kodareMd: file("K", { kind: "upToDate" }),
      claudeMd: file("C", { kind: "upToDate" }),
      names: async () => ({ kodareMd: "KODARE.md", claudeMd: "CLAUDE.md" }),
      init: {
        status: async () => ({ available: true, file: { kind: "none" } }),
        render: vi.fn(),
        upperState: () => "claude",
        send,
        start: vi.fn(),
        delivered: vi.fn(),
      },
      rebuild: async () => ({
        path: ".kodare/prompts/workspace-rebuild.md",
        text: "# Rebuild the AI workspace of p\n",
        unknown: [],
      }),
    };
    await act(async () => {
      render(<IntegrationSection projectId="p1" services={services} />);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Rebuild into Kodare's layout…" }));
    });
    expect(screen.getByLabelText("The rebuild prompt").textContent).toContain(
      "# Rebuild the AI workspace of p",
    );
    expect(send).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send to Claude Code" }));
    });
    expect(send).toHaveBeenCalledWith(
      "p1",
      "Read .kodare/prompts/workspace-rebuild.md in the project root folder and follow the instructions in it.",
      [".kodare/prompts/workspace-rebuild.md"],
    );
  });

  it("offers no rebuild in the Kodare layout", async () => {
    const services: IntegrationViewServices = {
      aiwsStatus: async () => aiws,
      kodareMd: file("K", { kind: "upToDate" }),
      claudeMd: file("C", { kind: "upToDate" }),
      names: async () => ({ kodareMd: ".kodare/KODARE.md", claudeMd: ".claude/CLAUDE.md" }),
      init: {
        status: async () => ({ available: true, file: { kind: "none" } }),
        render: vi.fn(),
        upperState: () => "claude",
        send: vi.fn(),
        start: vi.fn(),
        delivered: vi.fn(),
      },
      rebuild: vi.fn(),
    };
    await act(async () => {
      render(<IntegrationSection projectId="p1" services={services} />);
    });
    expect(screen.queryByRole("button", { name: "Rebuild into Kodare's layout…" })).toBeNull();
  });

  describe("Initialize… (TASK-000086)", () => {
    const LINE =
      "Read .kodare/prompts/workspace-init.md in the project root folder and follow the instructions in it.";
    function initServices(over: Partial<NonNullable<IntegrationViewServices["init"]>> = {}) {
      const init = {
        status: vi.fn(async () => ({ available: true, file: { kind: "none" as const } })),
        render: vi.fn(async () => ({ path: ".kodare/prompts/workspace-init.md", unknown: [] })),
        upperState: () => "claude" as const,
        send: vi.fn(async () => undefined),
        start: vi.fn(async () => undefined),
        delivered: vi.fn(async () => ({
          available: true,
          file: {
            kind: "file" as const,
            file: {
              version: 1,
              state: "running" as const,
              updatedAt: "now",
              by: "kodare" as const,
            },
          },
        })),
        copy: vi.fn(async () => undefined),
        ...over,
      };
      const services = {
        aiwsStatus: async () => aiws,
        kodareMd: file("K", { kind: "upToDate" }),
        claudeMd: file("C", { kind: "upToDate" }),
        names: async () => ({ kodareMd: ".kodare/KODARE.md", claudeMd: ".claude/CLAUDE.md" }),
        init,
      } as unknown as IntegrationViewServices;
      return { init, services };
    }
    async function openQuestion(services: IntegrationViewServices) {
      await act(async () => {
        render(<IntegrationSection projectId="p1" services={services} />);
      });
      await act(async () => {
        fireEvent.click(await screen.findByRole("button", { name: "Initialize…" }));
      });
      return screen.getByRole("alertdialog", { name: "Give Claude Code this line?" });
    }

    it("a refused send says why in the question, which stays open; nothing is recorded", async () => {
      const { init, services } = initServices({
        send: vi.fn(async () => {
          throw new Error(
            "Claude Code is asking a question; nothing was typed. Answer it in the terminal first",
          );
        }),
      });
      const ask = await openQuestion(services);
      await act(async () => {
        fireEvent.click(within(ask).getByRole("button", { name: "Send to Claude Code" }));
      });
      const still = screen.getByRole("alertdialog", { name: "Give Claude Code this line?" });
      expect(within(still).getByRole("alert")).toHaveTextContent(
        "Claude Code is asking a question",
      );
      expect(init.delivered).not.toHaveBeenCalled();
    });

    it("Copy line puts the whole line on the clipboard and records the delivery as copied", async () => {
      const { init, services } = initServices();
      const ask = await openQuestion(services);
      await act(async () => {
        fireEvent.click(within(ask).getByRole("button", { name: "Copy line" }));
      });
      expect(init.copy).toHaveBeenCalledWith(LINE);
      expect(init.send).not.toHaveBeenCalled();
      expect(init.delivered).toHaveBeenCalledWith("p1", "copied");
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(screen.getByText(/paste it into Claude Code's prompt/)).toBeInTheDocument();
    });

    it("where nothing can be sent, the line can still be copied", async () => {
      const { services } = initServices({ upperState: () => "other" as const });
      const ask = await openQuestion(services);
      expect(within(ask).queryByRole("button", { name: "Send to Claude Code" })).toBeNull();
      expect(within(ask).getByRole("button", { name: "Copy line" })).toBeInTheDocument();
      expect(ask).toHaveTextContent("Another program runs in the upper terminal");
    });
  });
});

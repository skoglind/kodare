// TASK-000073 / -083 / -086 / -111: the step "Initialize" of Kodare in this project — its state on the step's line,
// Initialize… shows the line before anything is given to Claude Code; for the older layout Rebuild into Kodare's
// layout… comes first, with the prompt and the line shown and sent only on the click.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiwsStatus } from "../../ipc/types";
import { InitStep, olderLayout, type InitServices } from "./IntegrationSection";

afterEach(cleanup);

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

const LINE =
  "Read .kodare/prompts/workspace-init.md in the project root folder and follow the instructions in it.";

function initServices(over: Partial<InitServices> = {}) {
  const init = {
    status: vi.fn(async () => ({ available: true, file: { kind: "none" as const } })),
    render: vi.fn(async () => ({
      path: ".kodare/prompts/workspace-init.md",
      source: "bundled",
      version: 1,
      unknown: [],
    })),
    upperState: () => "claude" as const,
    send: vi.fn(async () => undefined),
    start: vi.fn(async () => undefined),
    delivered: vi.fn(async () => ({
      available: true,
      file: {
        kind: "valid" as const,
        file: { version: 1, state: "running" as const, updatedAt: "now", by: "kodare" as const },
      },
    })),
    copy: vi.fn(async () => undefined),
    ...over,
  } as unknown as InitServices & { [K in keyof InitServices]-?: ReturnType<typeof vi.fn> };
  return init;
}

const rebuildPrompt = {
  path: ".kodare/prompts/workspace-rebuild.md",
  text: "# Rebuild the AI workspace of p\n",
  unknown: [],
};

describe("olderLayout", () => {
  it("is a usable AI workspace that is not the project's .kodare/", () => {
    expect(olderLayout(aiws)).toBe(false);
    expect(olderLayout({ ...aiws, wirePath: "workspace", path: "/p/workspace" })).toBe(true);
    expect(olderLayout({ ...aiws, insideRoot: false, wirePath: null, path: "/ai" })).toBe(true);
    expect(olderLayout({ ...aiws, wirePath: "workspace", state: "missing" })).toBe(false);
    expect(olderLayout(null)).toBe(false);
  });
});

describe("the Initialize step", () => {
  it("shows the state on its line and Initialize… as the next action; completed, it is folded with Run again… behind Details", async () => {
    const init = initServices();
    await act(async () => {
      render(<InitStep n={4} projectId="p1" init={init} older={false} />);
    });
    const step = screen.getByRole("region", { name: "Initialize" });
    expect(within(step).getByRole("status")).toHaveTextContent("Not initialized yet");
    expect(within(step).getByRole("button", { name: "Initialize…" })).toBeEnabled();
    cleanup();
    const done = initServices({
      status: vi.fn(async () => ({
        available: true,
        file: {
          kind: "valid" as const,
          file: { version: 1, state: "completed" as const, updatedAt: "today", by: "cli" as const },
        },
      })),
    });
    await act(async () => {
      render(<InitStep n={4} projectId="p1" init={done} older={false} />);
    });
    const folded = screen.getByRole("region", { name: "Initialize" });
    expect(within(folded).getByRole("status")).toHaveTextContent("Completed today");
    expect(within(folded).queryByRole("button", { name: "Run again…" })).toBeNull();
    fireEvent.click(within(folded).getByRole("button", { name: "Details" }));
    expect(within(folded).getByRole("button", { name: "Run again…" })).toBeEnabled();
  });

  it("the card's Check again reads the status again", async () => {
    const init = initServices();
    let view: ReturnType<typeof render>;
    await act(async () => {
      view = render(<InitStep n={4} projectId="p1" init={init} older={false} check={0} />);
    });
    expect(init.status).toHaveBeenCalledTimes(1);
    await act(async () => {
      view.rerender(<InitStep n={4} projectId="p1" init={init} older={false} check={1} />);
    });
    expect(init.status).toHaveBeenCalledTimes(2);
  });

  it("Rebuild into Kodare's layout: shows the prompt and the line, sends only on the click (TASK-000083)", async () => {
    const init = initServices();
    const renderRebuild = vi.fn(async () => rebuildPrompt);
    await act(async () => {
      render(
        <InitStep
          n={4}
          projectId="p1"
          init={init}
          older
          rebuild={{ init, render: renderRebuild }}
        />,
      );
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Rebuild into Kodare's layout…" }));
    });
    expect(screen.getByLabelText("The rebuild prompt").textContent).toContain(
      "# Rebuild the AI workspace of p",
    );
    expect(init.send).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send to Claude Code" }));
    });
    expect(init.send).toHaveBeenCalledWith(
      "p1",
      "Read .kodare/prompts/workspace-rebuild.md in the project root folder and follow the instructions in it.",
      [".kodare/prompts/workspace-rebuild.md"],
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByText(/asks you to approve its plan as a decision/)).toBeInTheDocument();
  });

  it("offers no rebuild in the Kodare layout", async () => {
    const init = initServices();
    await act(async () => {
      render(
        <InitStep
          n={4}
          projectId="p1"
          init={init}
          older={false}
          rebuild={{ init, render: vi.fn() }}
        />,
      );
    });
    expect(screen.queryByRole("button", { name: "Rebuild into Kodare's layout…" })).toBeNull();
  });

  describe("Initialize… (TASK-000086)", () => {
    async function openQuestion(init: InitServices) {
      await act(async () => {
        render(<InitStep n={4} projectId="p1" init={init} older={false} />);
      });
      await act(async () => {
        fireEvent.click(await screen.findByRole("button", { name: "Initialize…" }));
      });
      return screen.getByRole("alertdialog", { name: "Give Claude Code this line?" });
    }

    it("shows the exact line; nothing is sent before the click", async () => {
      const init = initServices();
      const ask = await openQuestion(init);
      expect(within(ask).getByText(LINE)).toBeInTheDocument();
      expect(init.send).not.toHaveBeenCalled();
      await act(async () => {
        fireEvent.click(within(ask).getByRole("button", { name: "Send to Claude Code" }));
      });
      expect(init.send).toHaveBeenCalledWith("p1", LINE, [".kodare/prompts/workspace-init.md"]);
      expect(init.delivered).toHaveBeenCalledWith("p1", "sent");
    });

    it("a refused send says why in the question, which stays open; nothing is recorded", async () => {
      const init = initServices({
        send: vi.fn(async () => {
          throw new Error(
            "Claude Code is asking a question; nothing was typed. Answer it in the terminal first",
          );
        }),
      });
      const ask = await openQuestion(init);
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
      const init = initServices();
      const ask = await openQuestion(init);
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
      const init = initServices({ upperState: () => "other" as const });
      const ask = await openQuestion(init);
      expect(within(ask).queryByRole("button", { name: "Send to Claude Code" })).toBeNull();
      expect(within(ask).getByRole("button", { name: "Copy line" })).toBeInTheDocument();
      expect(ask).toHaveTextContent("Another program runs in the upper terminal");
    });
  });
});

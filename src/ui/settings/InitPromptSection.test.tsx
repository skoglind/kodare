// TASK-000072 — Settings › Claude Code › Initialization prompt (AC-M8-10): the source in use, Customize, a newer
// bundled version reported, Reset to bundled after a confirmation.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { InitPromptStatus } from "../../ipc/types";
import { InitPromptSection, type InitPromptServices } from "./InitPromptSection";

const PATH = "/home/u/.config/kodare/prompts/workspace-init.md";
const bundled: InitPromptStatus = {
  bundledVersion: 2,
  copyPath: PATH,
  customized: false,
  copyVersion: null,
  newerBundled: false,
  problem: null,
};
const mine: InitPromptStatus = { ...bundled, customized: true, copyVersion: 2 };

function services(first: InitPromptStatus) {
  let now = first;
  const s = {
    status: vi.fn(() => Promise.resolve(now)),
    customize: vi.fn(() => {
      now = mine;
      return Promise.resolve(now);
    }),
    reset: vi.fn(() => {
      now = bundled;
      return Promise.resolve(PATH.replace(".md", ".reset-1.md"));
    }),
    reveal: vi.fn(() => Promise.resolve()),
    copy: vi.fn(() => Promise.resolve()),
  } satisfies InitPromptServices;
  return s;
}

describe("InitPromptSection", () => {
  it("Customize opens the copy in Documents; Open opens it again (TASK-000076, AC-M8-10)", async () => {
    const s = { ...services(bundled), open: vi.fn() };
    render(<InitPromptSection prompt={s} />);
    await screen.findByTestId("init-prompt-state");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Customize" }));
    });
    expect(s.open).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status")).toHaveTextContent("and open in Documents");
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(s.open).toHaveBeenCalledTimes(2);
  });

  it("customizes, then resets to the bundled prompt after a confirmation", async () => {
    const s = services(bundled);
    render(<InitPromptSection prompt={s} />);
    expect(await screen.findByTestId("init-prompt-state")).toHaveTextContent(
      "In use: the bundled prompt, version 2.",
    );
    expect(screen.queryByRole("button", { name: "Reset to bundled" })).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Customize" }));
    });
    expect(s.customize).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("init-prompt-state")).toHaveTextContent(
      "In use: your copy, made from version 2.",
    );
    expect(screen.getByRole("status")).toHaveTextContent(`Your copy is ready at ${PATH}`);
    expect(screen.queryByRole("button", { name: "Customize" })).toBeNull();

    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Show your initialization prompt in the file manager" }),
      );
    });
    expect(s.reveal).toHaveBeenCalledTimes(1);

    // Reset asks first; Cancel changes nothing.
    fireEvent.click(screen.getByRole("button", { name: "Reset to bundled" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(s.reset).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Reset to bundled" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    });
    expect(s.reset).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status")).toHaveTextContent(
      "Your copy was kept as /home/u/.config/kodare/prompts/workspace-init.reset-1.md",
    );
    expect(screen.getByTestId("init-prompt-state")).toHaveTextContent("the bundled prompt");
  });

  it("says when a newer version is bundled and when the copy cannot be used", async () => {
    const s = services({
      ...mine,
      copyVersion: 1,
      newerBundled: true,
      problem: "it is not UTF-8 text",
    });
    render(<InitPromptSection prompt={s} />);
    expect(await screen.findByText(/Kodare now bundles version 2/)).toBeInTheDocument();
    expect(screen.getByTestId("init-prompt-state")).toHaveTextContent("made from version 1");
    expect(screen.getByRole("alert")).toHaveTextContent("it is not UTF-8 text");
  });

  it("says why an action failed", async () => {
    const s = services(bundled);
    s.customize.mockImplementationOnce(() => Promise.reject(new Error("read-only folder")));
    render(<InitPromptSection prompt={s} />);
    const customize = await screen.findByRole("button", { name: "Customize" });
    await act(async () => {
      fireEvent.click(customize);
    });
    expect(screen.getByRole("alert")).toHaveTextContent("read-only folder");
  });
});

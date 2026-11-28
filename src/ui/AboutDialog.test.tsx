// T-M4-08 — About Kodare: version and the third-party licences.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AboutDialog } from "./AboutDialog";

describe("AboutDialog", () => {
  it("shows the version and the licence listing; Close and Escape close it", async () => {
    const onClose = vi.fn();
    render(<AboutDialog onClose={onClose} load={async () => "tauri 2.12\nLicense: MIT"} />);
    const dialog = screen.getByRole("dialog", { name: "About Kodare" });
    expect(dialog).toHaveTextContent(`Version ${__APP_BUILD__.display}`);
    expect(dialog).toHaveTextContent("Author: Fredrik Skoglind");
    expect(await screen.findByLabelText("Third-party licences")).toHaveTextContent("tauri 2.12");
    expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("links to https://kodare.app, opened in the system browser", async () => {
    const openUrl = vi.fn(async () => undefined);
    render(<AboutDialog onClose={vi.fn()} openUrl={openUrl} load={async () => ""} />);
    const link = screen.getByRole("link", { name: "kodare.app" });
    expect(link).toHaveAttribute("href", "https://kodare.app");
    fireEvent.click(link);
    expect(openUrl).toHaveBeenCalledWith("https://kodare.app");
    await act(async () => undefined);
  });

  it("shows the build number, commit and build time (T-UI-02)", async () => {
    const build = {
      version: "26.4.307",
      display: "26.4.0307",
      build: 307,
      release: true,
      commit: "abc1234",
      dirty: true,
      date: "2026-11-28T14:03:12.000Z",
    };
    render(<AboutDialog onClose={vi.fn()} load={async () => ""} build={build} />);
    const dialog = screen.getByRole("dialog", { name: "About Kodare" });
    expect(dialog).toHaveTextContent("Version 26.4.0307-dirty");
    expect(dialog).toHaveTextContent(
      "Build 0307, commit abc1234-dirty, built 2026-11-28 14:03 UTC",
    );
    await act(async () => undefined);
  });

  it("says so when the listing cannot be read", async () => {
    render(<AboutDialog onClose={vi.fn()} load={() => Promise.reject(404)} />);
    await act(async () => undefined);
    expect(screen.getByText(/licence list is not available/)).toBeInTheDocument();
  });
});

describe("About in the bottom bar", () => {
  it("the ? button opens About Kodare", async () => {
    const { App } = await import("../App");
    const { createProjectStore } = await import("../state/projectStore");
    const store = createProjectStore({ projectOpen: vi.fn(), projectClose: vi.fn() } as never);
    render(
      <App
        store={store}
        services={{ pickDirectory: vi.fn(), toggleFullscreen: vi.fn(), adjustFontSize: vi.fn() }}
      />,
    );
    const button = screen.getByRole("button", { name: "About Kodare" });
    button.focus();
    fireEvent.click(button);
    const dialog = screen.getByRole("dialog", { name: "About Kodare" });
    // Closed: the focus goes back to the ? button (F-T-M4-08-03).
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "About Kodare" })).not.toBeInTheDocument();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(button).toHaveFocus();
  });
});

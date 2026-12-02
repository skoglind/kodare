// T-M4-08 — About Kodare: version and the third-party licences; T-INV-27: Check for updates.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { UpdateCheck } from "../ipc/types";
import { AboutDialog, updateResult } from "./AboutDialog";

describe("AboutDialog", () => {
  it("shows the version and the licence listing; Close and Escape close it", async () => {
    const onClose = vi.fn();
    render(<AboutDialog onClose={onClose} load={async () => "tauri 2.12\nLicense: MIT"} />);
    const dialog = screen.getByRole("dialog", { name: "About Kodare" });
    expect(dialog).toHaveTextContent(`Version ${__APP_BUILD__.display}`);
    expect(dialog).toHaveTextContent("Author: Fredrik Skoglind");
    expect(await screen.findByLabelText("Third-party licences")).toHaveTextContent("tauri 2.12");
    expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
    // Version, build and licences can be selected and copied (T-INV-13, UX-13).
    expect(dialog).toHaveClass("selectable");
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
    // The manual and the issue tracker (T-INV-57, UX-04), and the no-telemetry promise.
    fireEvent.click(screen.getByRole("link", { name: "Manual" }));
    expect(openUrl).toHaveBeenCalledWith("https://kodare.app/manual");
    fireEvent.click(screen.getByRole("link", { name: "Report a problem" }));
    expect(openUrl).toHaveBeenCalledWith("https://github.com/skoglind/kodare/issues");
    expect(screen.getByText(/^No telemetry/)).toBeInTheDocument();
    await act(async () => undefined);
  });

  it("Tab reaches the links: the focus trap wraps from Close to kodare.app and back (UX-11, T-INV-46)", async () => {
    const openUrl = vi.fn(async () => undefined);
    render(<AboutDialog onClose={vi.fn()} openUrl={openUrl} load={async () => "MIT"} />);
    await screen.findByLabelText("Third-party licences");
    const dialog = screen.getByRole("dialog", { name: "About Kodare" });
    const close = screen.getByRole("button", { name: "Close" });
    const website = screen.getByRole("link", { name: "kodare.app" });
    close.focus();
    fireEvent.keyDown(dialog, { key: "Tab" });
    expect(website).toHaveFocus();
    fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true });
    expect(close).toHaveFocus();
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

describe("About › Check for updates (T-INV-27)", () => {
  const result = (over: Partial<UpdateCheck> = {}): UpdateCheck => ({
    current: "26.4.0373",
    latest: "26.4.0380",
    available: true,
    development: false,
    url: "https://github.com/skoglind/kodare/releases/tag/v26.4.380",
    install: "deb",
    ...over,
  });

  it("is not shown without the service", async () => {
    render(<AboutDialog onClose={vi.fn()} load={async () => ""} />);
    expect(screen.queryByRole("button", { name: "Check for updates" })).toBeNull();
    await act(async () => undefined);
  });

  it("asks once per click and shows a newer release with its page, opened in the browser", async () => {
    let answer!: (c: UpdateCheck) => void;
    const checkUpdates = vi.fn(() => new Promise<UpdateCheck>((r) => (answer = r)));
    const openUrl = vi.fn(async () => undefined);
    render(
      <AboutDialog
        onClose={vi.fn()}
        load={async () => ""}
        openUrl={openUrl}
        checkUpdates={checkUpdates}
      />,
    );
    const button = screen.getByRole("button", { name: "Check for updates" });
    fireEvent.click(button);
    expect(checkUpdates).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status")).toHaveTextContent("Checking for a new version");
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(checkUpdates).toHaveBeenCalledTimes(1);
    await act(async () => answer(result()));
    expect(screen.getByRole("status")).toHaveTextContent(
      "Kodare 26.4.0380 is available. Install the new .deb from the release page with apt.",
    );
    fireEvent.click(screen.getByRole("link", { name: "Open the release page" }));
    expect(openUrl).toHaveBeenCalledWith(result().url);
    expect(button).toBeEnabled();
  });

  it("says when Kodare is up to date, a development build, or the check failed", async () => {
    const answers: (() => Promise<UpdateCheck>)[] = [
      async () => result({ available: false, latest: "26.4.0373" }),
      async () => result({ available: false, development: true, current: "0.1.0" }),
      () =>
        Promise.reject({
          kind: "Unavailable",
          message: "Could not check: kodare.app could not be reached",
        }),
    ];
    render(
      <AboutDialog
        onClose={vi.fn()}
        load={async () => ""}
        checkUpdates={() => answers.shift()!()}
      />,
    );
    const button = screen.getByRole("button", { name: "Check for updates" });
    await act(async () => fireEvent.click(button));
    expect(screen.getByRole("status")).toHaveTextContent(
      "Kodare is up to date (the latest release is 26.4.0373).",
    );
    expect(screen.queryByRole("link", { name: "Open the release page" })).toBeNull();
    await act(async () => fireEvent.click(button));
    expect(screen.getByRole("status")).toHaveTextContent(
      "This is a development build; the latest release is 26.4.0380.",
    );
    await act(async () => fireEvent.click(button));
    expect(screen.getByRole("status")).toHaveTextContent("kodare.app could not be reached");
  });

  it("words a dnf repository install as updated by dnf", () => {
    expect(updateResult(result({ install: "dnfRepository" }))).toContain(
      "dnf updates it with the rest of the system",
    );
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

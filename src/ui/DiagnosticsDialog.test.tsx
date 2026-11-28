// REQ-DIAG-01, AC-M4-31 — "Copy diagnostics": the exact text is shown before anything is copied.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { App, type AppServices } from "../App";
import { createProjectStore } from "../state/projectStore";
import { FakeBackend } from "../test/fixtures";
import { AboutDialog } from "./AboutDialog";
import { DiagnosticsDialog } from "./DiagnosticsDialog";

const REPORT = "Kodare diagnostics\n\nVersion: 0.1.0\nLog: ~/.local/state/kodare/kodare.log";

describe("DiagnosticsDialog", () => {
  it("shows the text first and copies exactly it only on Copy", async () => {
    const copy = vi.fn(async () => undefined);
    const onClose = vi.fn();
    render(<DiagnosticsDialog services={{ report: async () => REPORT, copy }} onClose={onClose} />);
    const dialog = screen.getByRole("dialog", { name: "Copy diagnostics" });
    expect(dialog).toHaveTextContent("Nothing is sent anywhere");
    expect(await screen.findByLabelText("Diagnostics text")).toHaveTextContent(
      "Log: ~/.local/state/kodare/kodare.log",
    );
    expect(copy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(copy).toHaveBeenCalledWith(REPORT);
    expect(await screen.findByRole("status")).toHaveTextContent("Copied to the clipboard.");
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("cannot copy while the text is missing, and says why", async () => {
    const copy = vi.fn(async () => undefined);
    render(
      <DiagnosticsDialog
        services={{ report: () => Promise.reject(new Error("no backend")), copy }}
        onClose={vi.fn()}
      />,
    );
    expect(await screen.findByText(/Diagnostics could not be gathered/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy" })).toBeDisabled();
  });

  it("is opened from About Kodare, which stays open behind it", async () => {
    const report = vi.fn(async () => REPORT);
    const services: AppServices = {
      pickDirectory: async () => null,
      toggleFullscreen: async () => undefined,
      adjustFontSize: () => undefined,
      diagnostics: { report, copy: async () => undefined },
    };
    render(<App store={createProjectStore(new FakeBackend())} services={services} />);
    fireEvent.click(screen.getByRole("button", { name: "About Kodare" }));
    fireEvent.click(await screen.findByRole("button", { name: "Copy diagnostics…" }));
    expect(await screen.findByLabelText("Diagnostics text")).toBeInTheDocument();
    expect(report).toHaveBeenCalledTimes(1);
    const dialog = screen.getByRole("dialog", { name: "Copy diagnostics" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog", { name: "Copy diagnostics" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "About Kodare" })).toBeInTheDocument();
    await act(async () => undefined);
  });

  it("About has no button without the service", async () => {
    render(<AboutDialog onClose={vi.fn()} load={async () => ""} />);
    expect(screen.queryByRole("button", { name: "Copy diagnostics…" })).toBeNull();
    await act(async () => undefined);
  });
});

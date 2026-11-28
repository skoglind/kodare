// T-M7-04 — Settings › Project › Decisions: auto mode's level and countdown (D-165, D-166), stored through the backend.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { autoSetup } from "../../test/decisionAutoFixtures";
import { DecisionAutoSection } from "./DecisionAutoSection";

describe("DecisionAutoSection", () => {
  it("shows the stored level and countdown and saves changes through the backend", async () => {
    const { auto, services } = autoSetup(undefined, { level: "off", seconds: 10 });
    render(<DecisionAutoSection projectId="p1" auto={auto} />);
    const level = (await screen.findByRole("combobox", {
      name: "Claude Code may answer",
    })) as HTMLSelectElement;
    expect(level.value).toBe("off");
    expect(screen.getAllByText("Only you answer decisions (the default).").length).toBeGreaterThan(
      0,
    );
    const seconds = screen.getByRole("spinbutton", { name: "Countdown (seconds)" });
    expect(seconds).toHaveValue(10);

    await act(async () => {
      fireEvent.change(level, { target: { value: "normal" } });
    });
    expect(services.set).toHaveBeenLastCalledWith("p1", "normal", 10);
    expect(await screen.findByText("Saved.")).toBeInTheDocument();
    expect(level.value).toBe("normal");

    fireEvent.change(seconds, { target: { value: "30" } });
    await act(async () => {
      fireEvent.keyDown(seconds, { key: "Enter" });
    });
    expect(services.set).toHaveBeenLastCalledWith("p1", "normal", 30);
    expect(seconds).toHaveValue(30);

    // Out of range: refused here, not sent.
    fireEvent.change(seconds, { target: { value: "2" } });
    fireEvent.keyDown(seconds, { key: "Enter" });
    expect(screen.getByRole("alert")).toHaveTextContent("from 3 to 120");
    expect(services.set).toHaveBeenCalledTimes(2);
    auto.getState().dispose();
  });

  it("says when the setting cannot be saved", async () => {
    const { auto, services } = autoSetup();
    services.set.mockRejectedValueOnce(new Error("config is read-only"));
    render(<DecisionAutoSection projectId="p1" auto={auto} />);
    const level = await screen.findByRole("combobox", { name: "Claude Code may answer" });
    await act(async () => {
      fireEvent.change(level, { target: { value: "all_except_locked" } });
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not save auto mode: config is read-only",
    );
    auto.getState().dispose();
  });
});

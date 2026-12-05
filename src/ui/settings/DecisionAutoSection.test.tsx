// T-M7-04 — Settings › Project › Decisions: auto mode's level (D-165, D-166), stored through the backend; the countdown
// is set by hand (DEC-000051).
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { autoSetup } from "../../test/decisionAutoFixtures";
import { DecisionAutoSection } from "./DecisionAutoSection";

describe("DecisionAutoSection", () => {
  it("shows the stored level and saves changes through the backend, keeping the countdown set by hand", async () => {
    // DEC-000051: the countdown has no row; a value set in decisions-auto.json by hand is kept by a level change.
    const { auto, services } = autoSetup(undefined, { level: "off", seconds: 30 });
    render(<DecisionAutoSection projectId="p1" auto={auto} />);
    const level = (await screen.findByRole("combobox", {
      name: "Claude Code may answer",
    })) as HTMLSelectElement;
    expect(level.value).toBe("off");
    expect(screen.getAllByText("Only you answer decisions (the default).").length).toBeGreaterThan(
      0,
    );
    expect(screen.queryByRole("spinbutton")).toBeNull();
    expect(screen.queryByText(/Countdown/)).toBeNull();

    // The file changed by hand while Settings shows: the level change keeps the countdown the file has now.
    services.status.mockResolvedValue({ level: "off", countdownSeconds: 45 });
    let saved!: () => void;
    services.set.mockImplementationOnce(
      (_p, l, s) => new Promise((r) => (saved = () => r({ level: l, countdownSeconds: s }))),
    );
    await act(async () => {
      fireEvent.change(level, { target: { value: "normal" } });
    });
    expect(services.set).toHaveBeenLastCalledWith("p1", "normal", 45);
    // While it saves: no "Saving…" line.
    expect(screen.queryByText(/Saving/)).toBeNull();
    await act(async () => saved());
    expect(await screen.findByText("Saved.")).toBeInTheDocument();
    expect(level.value).toBe("normal");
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

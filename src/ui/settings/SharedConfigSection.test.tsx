import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { SharedConfig } from "../../ipc/types";
import { createProjectSettingsStore, setProjectSettings } from "../../state/projectSettingsStore";
import { sharedConfig } from "../../test/settingsFixtures";
import type { ProjectSettingsServices } from "./ProjectSettings";
import { ShareStep } from "./SharedConfigSection";
import { NO_TRUST } from "../../test/gates";

function setup(initial: SharedConfig) {
  const store = createProjectSettingsStore();
  setProjectSettings(store, "p1", { version: "v1", shared: initial });
  const services: ProjectSettingsServices = {
    store,
    name: () => "alpha",
    write: vi.fn(async () => undefined),
    trust: NO_TRUST,
    gitignoreShare: vi.fn(async () => undefined),
  };
  render(<ShareStep n={5} projectId="p1" services={services} />);
  return services;
}

const step = () => screen.getByRole("region", { name: "Share in Git" });
const line = () => step().querySelector("[role='status']");

describe("ShareStep", () => {
  it("shows the .gitignore change as a preview and writes it only on Change .gitignore", async () => {
    const services = setup(
      sharedConfig({
        gitignore: { state: "offer", current: "*\n", proposed: "*\n!config.json\n" },
      }),
    );
    expect(line()).toHaveTextContent("config.json is not shared");
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(within(step()).getByRole("button", { name: "Share config.json…" }));
    const card = screen.getByRole("dialog", { name: "Share .kodare/config.json in Git?" });
    expect(card).toHaveTextContent("Kodare changes .kodare/.gitignore");
    expect(within(card).getByRole("option", { name: /^added.*: !config\.json/i })).toBeVisible();
    expect(within(card).queryByRole("option", { name: /^removed/i })).toBeNull();
    expect(services.gitignoreShare).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(within(card).getByRole("button", { name: "Change .gitignore" }));
    });
    // The text shown is what the backend checks the file against.
    expect(services.gitignoreShare).toHaveBeenCalledWith("p1", "*\n");
  });
});

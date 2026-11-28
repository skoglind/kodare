// T-P10-06 — Settings › This project › Shared with the project (Q2, D-147; AC-M1-13): where each shareable value comes
// from, the move of local values into config.json, and the .gitignore exception offered with a preview and written
// only on the user's click.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SharedConfig } from "../../ipc/types";
import { IpcError } from "../../ipc/types";
import { createProjectSettingsStore, setProjectSettings } from "../../state/projectSettingsStore";
import type { ProjectSettingsServices } from "./ProjectSettings";
import { SharedConfigSection } from "./SharedConfigSection";

afterEach(cleanup);

const shared = (patch: Partial<SharedConfig> = {}): SharedConfig => ({
  sources: { "jira.url": "shared", "jira.projects": "local" },
  movable: [],
  gitignore: { state: "shared" },
  ...patch,
});

function setup(initial: SharedConfig) {
  const store = createProjectSettingsStore();
  setProjectSettings(store, "p1", {
    github: { notifications: true, showOwner: true },
    version: "v1",
    shared: initial,
  });
  const services: ProjectSettingsServices = {
    store,
    name: () => "alpha",
    write: vi.fn(async () => undefined),
    share: vi.fn(async () => undefined),
    gitignoreShare: vi.fn(async () => undefined),
  };
  render(<SharedConfigSection projectId="p1" services={services} />);
  return { store, services };
}

describe("SharedConfigSection", () => {
  it("shows where each shareable value comes from", () => {
    setup(shared());
    const list = screen.getByLabelText("Where the shared settings come from");
    const text = (label: string) => {
      const dts = within(list).getAllByRole("term");
      const dt = dts.find((d) => d.textContent === label)!;
      return dt.nextElementSibling?.textContent;
    };
    expect(text("Jira site")).toBe("Shared: .kodare/config.json");
    expect(text("Jira project keys")).toBe("This machine: .kodare/settings.json");
    expect(text("Widgets and their order")).toBe(
      "Not set in the project: the global setting or the default",
    );
    // Nothing to offer: no question.
    expect(screen.queryByRole("group")).toBeNull();
  });

  it("offers to move local shareable values into config.json, never on its own", async () => {
    const { services } = setup(shared({ movable: ["jira.projects", "workspace.widgets"] }));
    const card = screen.getByRole("group", { name: "Share these settings with the project?" });
    expect(card.textContent).toContain("Jira project keys, Widgets and their order");
    expect(services.share).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(within(card).getByRole("button", { name: "Move to config.json" }));
    });
    expect(services.share).toHaveBeenCalledWith("p1", ["jira.projects", "workspace.widgets"], "v1");
    expect(screen.getByRole("status").textContent).toBe("Moved to .kodare/config.json.");
  });

  it("shows the .gitignore change as a preview and writes it only on Change .gitignore", async () => {
    const { services } = setup(
      shared({ gitignore: { state: "offer", current: "*\n", proposed: "*\n!config.json\n" } }),
    );
    const card = screen.getByRole("group", { name: "Let Git see .kodare/config.json?" });
    const preview = within(card).getByLabelText("The change to .kodare/.gitignore");
    const [now, after] = preview.querySelectorAll("pre");
    expect(now!.textContent).toBe("*\n");
    expect(after!.textContent).toBe("*\n!config.json\n");
    expect(services.gitignoreShare).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(within(card).getByRole("button", { name: "Change .gitignore" }));
    });
    // The text shown is what the backend checks the file against.
    expect(services.gitignoreShare).toHaveBeenCalledWith("p1", "*\n");
  });

  it("Not now leaves .gitignore as it is and hides the offer", () => {
    const { services } = setup(
      shared({ gitignore: { state: "offer", current: null, proposed: "*\n!config.json\n" } }),
    );
    const card = screen.getByRole("group", { name: "Let Git see .kodare/config.json?" });
    expect(card.querySelector("pre")!.textContent).toBe("(no file)");
    fireEvent.click(within(card).getByRole("button", { name: "Not now" }));
    expect(screen.queryByRole("group", { name: "Let Git see .kodare/config.json?" })).toBeNull();
    expect(services.gitignoreShare).not.toHaveBeenCalled();
  });

  it("says why a .gitignore cannot be changed, and reports a refused change", async () => {
    setup(shared({ gitignore: { state: "unavailable", reason: "it is a link" } }));
    expect(screen.getByText(/Kodare cannot change/).textContent).toContain("it is a link");
    cleanup();
    const { services } = setup(
      shared({ gitignore: { state: "offer", current: "*\n", proposed: "*\n!config.json\n" } }),
    );
    vi.mocked(services.gitignoreShare!).mockRejectedValueOnce(
      new IpcError("Changed", "it changed"),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Change .gitignore" }));
    });
    expect(screen.getByRole("alert").textContent).toContain("it changed");
  });

  it("renders nothing before the project's settings are read", () => {
    const store = createProjectSettingsStore();
    const { container } = render(
      <SharedConfigSection
        projectId="p1"
        services={{ store, name: () => "alpha", write: async () => undefined }}
      />,
    );
    expect(container.textContent).toBe("");
  });
});

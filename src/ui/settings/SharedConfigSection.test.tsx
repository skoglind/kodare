// T-P10-06, TASK-000111 — Settings › This project › Shared with the project (Q2, D-147; AC-M1-13): where each shareable
// value comes from and the move of local values into config.json; and the step "Share in Git" of Kodare in this
// project: the .gitignore exception offered with a preview and written only on the user's click (older layout), or
// each item of .kodare/ saying whether it goes to Git, the button naming how many (Kodare's layout).
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SharedConfig } from "../../ipc/types";
import { IpcError } from "../../ipc/types";
import { createProjectSettingsStore, setProjectSettings } from "../../state/projectSettingsStore";
import type { ProjectSettingsServices } from "./ProjectSettings";
import { SharedConfigSection, ShareStep } from "./SharedConfigSection";

afterEach(cleanup);

const shared = (patch: Partial<SharedConfig> = {}): SharedConfig => ({
  sources: { "jira.url": "shared", "jira.projects": "local" },
  movable: [],
  exclude: [],
  gitignore: { state: "shared" },
  layout: null,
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
    layoutShare: vi.fn(async () => undefined),
  };
  // As on the page: the card's step "Share in Git" and the section.
  render(
    <>
      <ShareStep n={5} projectId="p1" services={services} />
      <SharedConfigSection projectId="p1" services={services} />
    </>,
  );
  return { store, services };
}

const step = () => screen.getByRole("region", { name: "Share in Git" });
const line = () => step().querySelector("[role='status']");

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
    // DEC-000051: no Global control sets the widgets, so not "the global setting".
    expect(text("Widgets and their order")).toBe("Not set in the project: the default");
    // TASK-000103: the indentation is shareable; a Global control sets its default.
    expect(text("Indent with (tabs or spaces)")).toBe("Not set in the project: the global setting");
    expect(text("Tab width")).toBe("Not set in the project: the global setting");
    // Nothing to offer: no row asking for something; Git sees config.json: the step is done, one line.
    expect(screen.queryByRole("group", { name: "Share these settings" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Git and config.json" })).toBeNull();
    expect(line()).toHaveTextContent("Git sees .kodare/config.json");
    expect(within(step()).queryByRole("button")).toBeNull();
  });

  it("offers to move local shareable values into config.json, never on its own", async () => {
    const { services } = setup(shared({ movable: ["jira.projects", "workspace.widgets"] }));
    // TASK-000089: a settings row, not a card.
    const card = screen.getByRole("group", { name: "Share these settings" });
    expect(card).toHaveClass("settings__row");
    expect(card.textContent).toContain("Jira project keys, Widgets and their order");
    expect(services.share).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(within(card).getByRole("button", { name: "Move to config.json" }));
    });
    expect(services.share).toHaveBeenCalledWith("p1", ["jira.projects", "workspace.widgets"], "v1");
    expect(screen.getByText("Moved to .kodare/config.json.")).toHaveAttribute("role", "status");
  });

  it("shows the .gitignore change as a preview and writes it only on Change .gitignore", async () => {
    const { services } = setup(
      shared({ gitignore: { state: "offer", current: "*\n", proposed: "*\n!config.json\n" } }),
    );
    // The standing state is a row; its button asks the question, modal (TASK-000089, DEC-000038).
    expect(line()).toHaveTextContent("Git does not see .kodare/config.json");
    const row = within(step()).getByRole("group", { name: "Git and config.json" });
    expect(row).toHaveTextContent("config.json stays here");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    fireEvent.click(within(row).getByRole("button", { name: "Let Git see it…" }));
    const card = screen.getByRole("alertdialog", { name: "Let Git see .kodare/config.json?" });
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

  it("Cancel leaves .gitignore as it is; the row stays", () => {
    const { services } = setup(
      shared({ gitignore: { state: "offer", current: null, proposed: "*\n!config.json\n" } }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Let Git see it…" }));
    const card = screen.getByRole("alertdialog", { name: "Let Git see .kodare/config.json?" });
    expect(card.querySelector("pre")!.textContent).toBe("(no file)");
    fireEvent.click(within(card).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByRole("group", { name: "Git and config.json" })).toBeTruthy();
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
    fireEvent.click(screen.getByRole("button", { name: "Let Git see it…" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Change .gitignore" }));
    });
    expect(screen.getByRole("alert").textContent).toContain("it changed");
  });

  it("in the Kodare layout, shares the ticked items of .kodare/ and offers no config.json change", async () => {
    // TASK-000078 (DEC-000025): sharing per folder; config.json follows it.
    const layout = {
      items: [
        { name: "config.json", folder: false, shared: true },
        { name: "decisions", folder: true, shared: false },
        { name: "tasks", folder: true, shared: false },
      ],
      current: "*\n!/.gitignore\n!/config.json\n",
      problem: null,
    };
    const { services } = setup(
      shared({
        gitignore: { state: "offer", current: "*\n", proposed: "*\n!config.json\n" },
        layout,
      }),
    );
    expect(screen.queryByRole("group", { name: "Git and config.json" })).toBeNull();
    // A choice, not a task: one line saying what goes, the list behind Details.
    expect(line()).toHaveTextContent("1 of 3 go to Git: config.json");
    expect(within(step()).queryByRole("group", { name: "Share in Git" })).toBeNull();
    fireEvent.click(within(step()).getByRole("button", { name: "Details" }));
    const group = within(step()).getByRole("group", { name: "Share in Git" });
    const button = within(group).getByRole("button", { name: "Share 1 in Git" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    const row = (name: string) => within(group).getByLabelText(`Share ${name} in Git`);
    expect((row("config.json") as HTMLInputElement).checked).toBe(true);
    // Each item says where it goes.
    expect(row("config.json").closest("label")).toHaveTextContent("goes to Git");
    expect(row("tasks").closest("label")).toHaveTextContent("stays here");
    fireEvent.click(row("tasks"));
    expect(row("tasks").closest("label")).toHaveTextContent("goes to Git");
    expect(button).toHaveTextContent("Share 2 in Git");
    expect((button as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(row("config.json"));
    expect(button).toHaveTextContent("Share 1 in Git");
    await act(async () => {
      fireEvent.click(button);
    });
    expect(services.layoutShare).toHaveBeenCalledWith("p1", ["tasks"], layout.current);
    expect(screen.getByText("Git now sees tasks in .kodare/.")).toHaveAttribute("role", "status");
    // Nothing ticked: the button says so.
    fireEvent.click(row("tasks"));
    expect(button).toHaveTextContent("Share nothing in Git");
  });

  it("says why the Kodare layout's .gitignore cannot be changed", () => {
    setup(
      shared({
        layout: {
          items: [{ name: "tasks", folder: true, shared: false }],
          current: "*\n!notes/\n",
          problem: "it has rules Kodare did not write",
        },
      }),
    );
    // Not folded: the step says why at once.
    expect(line()).toHaveTextContent("What goes to Git cannot be changed here");
    const group = within(step()).getByRole("group", { name: "Share in Git" });
    expect(within(group).getByText(/Kodare cannot change/).textContent).toContain(
      "rules Kodare did not write",
    );
    expect(
      within(group).queryByRole("button", { name: /^Share (\d+|nothing) in Git$/ }),
    ).toBeNull();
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

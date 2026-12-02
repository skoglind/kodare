// The Settings view of a settings file in the Documents panel (TASK-000030, REQ-DOC-24): opens first for settings
// files, edits the tab's text, Save writes it, Reset drops the change. The parser on its own: settingsFile.test.ts.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import * as D from "../../state/documents";
import { setup } from "./documentsPanel.testkit";

const ENV =
  "# The port\nPORT=8080\nDEBUG=false\nAPI_TOKEN=s3cret # keep\n\n[db]\nhost = localhost\n";

describe("Settings view (TASK-000030)", () => {
  it("settings files open as Settings and offer Settings / Edit / Diff", () => {
    expect(D.modesOfName(".env")).toEqual(["settings", "edit", "diff"]);
    expect(D.modesOfName("php.ini")).toEqual(["settings", "edit", "diff"]);
    expect(D.defaultMode(".editorconfig")).toBe("settings");
    expect(D.textModeFor("a.conf")).toBe("edit");
  });

  it("shows the settings, edits the text, Save writes it and Reset drops it", async () => {
    const { store, ipc, disk } = setup({ ".env": ENV });
    act(() => store.getState().open(".env"));
    const view = await screen.findByRole("region", { name: "Settings in .env" });
    expect(within(view).getByRole("status")).toHaveTextContent("4 settings");
    expect(within(view).getByText("The port")).toBeInTheDocument();
    expect(within(view).getByRole("heading", { name: "[db]" })).toBeInTheDocument();
    const save = within(view).getByRole("button", { name: "Save" });
    const reset = within(view).getByRole("button", { name: "Reset" });
    expect(save).toBeDisabled();

    // A secret is masked until shown.
    const token = within(view).getByLabelText("API_TOKEN");
    expect(token).toHaveAttribute("type", "password");
    fireEvent.click(within(view).getByRole("button", { name: "Show" }));
    expect(within(view).getByLabelText("API_TOKEN")).toHaveAttribute("type", "text");

    // On/off is a checkbox; a value is a field. Both edit the tab's text at once.
    fireEvent.click(within(view).getByRole("checkbox", { name: "DEBUG" }));
    fireEvent.change(within(view).getByLabelText("db › host"), { target: { value: "db.local" } });
    const doc = () => store.getState().docs.find((d) => d.title === ".env")!;
    await waitFor(() => expect(D.isDirty(doc())).toBe(true));
    expect(save).toBeEnabled();
    fireEvent.click(reset);
    await waitFor(() => expect(D.isDirty(doc())).toBe(false));
    expect(within(view).getByRole("checkbox", { name: "DEBUG" })).not.toBeChecked();

    fireEvent.change(within(view).getByLabelText("PORT"), { target: { value: "9090" } });
    fireEvent.click(within(view).getByRole("checkbox", { name: "DEBUG" }));
    fireEvent.click(within(view).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(ipc.fsWriteFile).toHaveBeenCalled());
    expect(disk[".env"]).toBe(
      "# The port\nPORT=9090\nDEBUG=true\nAPI_TOKEN=s3cret # keep\n\n[db]\nhost = localhost\n",
    );
  });

  it("filters by name, value or description", async () => {
    const { store } = setup({ ".env": ENV });
    act(() => store.getState().open(".env"));
    const view = await screen.findByRole("region", { name: "Settings in .env" });
    fireEvent.change(within(view).getByLabelText("Filter"), { target: { value: "port" } });
    expect(within(view).getByRole("status")).toHaveTextContent("1 of 4");
    expect(within(view).queryByLabelText("DEBUG")).toBeNull();
    // A secret's value is not searched.
    fireEvent.change(within(view).getByLabelText("Filter"), { target: { value: "s3cret" } });
    expect(within(view).getByRole("status")).toHaveTextContent("0 of 4");
  });

  it("offers Restore backup… (REQ-DOC-24, REQ-DOC-25)", async () => {
    const { store } = setup({ ".env": ENV });
    act(() => store.getState().open(".env"));
    const view = await screen.findByRole("region", { name: "Settings in .env" });
    fireEvent.click(within(view).getByRole("button", { name: "Restore backup…" }));
    expect(
      await screen.findByRole("dialog", { name: "Restore a backup of .env" }),
    ).toBeInTheDocument();
  });

  it("a file without settings points to Edit", async () => {
    const { store } = setup({ "empty.ini": "# only a comment\n" });
    act(() => store.getState().open("empty.ini"));
    expect(await screen.findByText(/No settings found in empty.ini/)).toBeInTheDocument();
  });
});

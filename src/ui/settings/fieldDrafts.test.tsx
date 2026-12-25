import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { createDocumentsStore } from "../../state/documentsStore";
import { runDocumentCommand } from "../documents/documentCommands";
import { leaveSettingsField } from "../focusReturn";
import { Field } from "./fields";
import { fieldDrafts, fieldDraftsOf } from "./fieldDrafts";

describe("Settings field drafts", () => {
  afterEach(() => fieldDrafts.setState({ drafts: {} }));

  function setup(onSave = vi.fn()) {
    const view = render(
      <div data-project-id="p1">
        <div data-settings-tab="project">
          <Field label="Agents shown at most" value="10" onSave={onSave} />
        </div>
      </div>,
    );
    return { onSave, view, input: screen.getByRole("textbox", { name: "Agents shown at most" }) };
  }

  it.each(["another tab", "a new document", "closing"])(
    "a value typed is saved when the keyboard leaves its tab by %s",
    (way) => {
      const docs = createDocumentsStore("p1", {} as never, vi.fn(), {
        leaving: leaveSettingsField,
      });
      docs.getState().newUntitled();
      docs.getState().openView("settings");
      const { onSave, input } = setup();
      act(() => input.focus());
      fireEvent.change(input, { target: { value: "25" } });
      act(() => {
        if (way === "another tab") runDocumentCommand(docs, "nextDocument");
        else if (way === "a new document") docs.getState().newUntitled();
        else void docs.getState().requestClose([docs.getState().activeId!]);
      });
      expect(onSave).toHaveBeenCalledOnce();
      expect(onSave).toHaveBeenCalledWith("25");
    },
  );

  it("commit tells whether the write was kept: false when it was refused", async () => {
    const refused = setup(vi.fn(() => Promise.resolve({ kind: "failed" as const, message: "no" })));
    fireEvent.change(refused.input, { target: { value: "25" } });
    let kept: boolean | undefined;
    await act(async () => {
      kept = await fieldDraftsOf("p1")[0]![1].commit();
    });
    expect(kept).toBe(false);
    refused.view.unmount();
    const saved = setup(vi.fn(() => Promise.resolve({ kind: "saved" as const })));
    fireEvent.change(saved.input, { target: { value: "25" } });
    await act(async () => {
      kept = await fieldDraftsOf("p1")[0]![1].commit();
    });
    expect(kept).toBe(true);
  });

  it("text typed while a save runs stays when the saved value arrives", async () => {
    let done!: () => void;
    function Host() {
      const [value, setValue] = useState("10");
      return (
        <Field
          label="Agents shown at most"
          value={value}
          onSave={(v) =>
            new Promise<{ kind: "saved" }>((resolve) => {
              done = () => {
                setValue(v);
                resolve({ kind: "saved" });
              };
            })
          }
        />
      );
    }
    render(<Host />);
    const input = screen.getByRole("textbox", { name: "Agents shown at most" });
    fireEvent.change(input, { target: { value: "25" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.change(input, { target: { value: "250" } });
    await act(async () => done());
    expect(input).toHaveValue("250");
  });
});

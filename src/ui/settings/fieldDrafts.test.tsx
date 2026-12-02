import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Field } from "./GeneralSettings";
import { fieldDrafts, fieldDraftsOf } from "./fieldDrafts";

// T-INV-05, BL-08: a Settings field typed into but not saved is known to the close question.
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

  it("a changed, unsaved value is listed for its project and tab; Save commits it", () => {
    const { onSave, input } = setup();
    expect(fieldDraftsOf("p1")).toEqual([]);
    fireEvent.change(input, { target: { value: "25" } });
    const [[, draft]] = fieldDraftsOf("p1") as [[string, ReturnType<typeof fieldDraftsOf>[0][1]]];
    expect(draft).toMatchObject({ projectId: "p1", tab: "project", label: "Agents shown at most" });
    expect(fieldDraftsOf("p2")).toEqual([]);
    act(() => draft.commit());
    expect(onSave).toHaveBeenCalledWith("25");
  });

  it("is no longer listed when put back, saved by Enter, or unmounted", () => {
    const { input, view } = setup();
    fireEvent.change(input, { target: { value: "25" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(fieldDraftsOf("p1")).toEqual([]);
    fireEvent.change(input, { target: { value: "30" } });
    expect(fieldDraftsOf("p1")).toHaveLength(1);
    view.unmount();
    expect(fieldDraftsOf("p1")).toEqual([]);
  });

  it("Show focuses the field", () => {
    const { input } = setup();
    fireEvent.change(input, { target: { value: "25" } });
    (document.activeElement as HTMLElement | null)?.blur();
    act(() => fieldDraftsOf("p1")[0]![1].focus());
    expect(input).toHaveFocus();
  });
});

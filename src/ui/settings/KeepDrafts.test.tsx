import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { KeepDrafts } from "./GeneralSettings";

// T-INV-03, DOC-27: turning drafts off deletes every project's drafts, so it asks first; turning them on does not.
describe("KeepDrafts", () => {
  const box = () =>
    screen.getByRole("checkbox", { name: "Keep drafts of unsaved documents for crash recovery" });

  it("turning drafts off asks first, Cancel focused; Cancel keeps them on", () => {
    const onSave = vi.fn();
    render(<KeepDrafts value={true} onSave={onSave} />);
    fireEvent.click(box());
    expect(onSave).not.toHaveBeenCalled();
    const ask = screen.getByRole("group", { name: "Turn off drafts" });
    expect(ask).toHaveTextContent("deletes the kept drafts of every project");
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onSave).not.toHaveBeenCalled();
    expect(box()).toBeChecked();
    fireEvent.click(box());
    fireEvent.click(screen.getByRole("button", { name: "Turn off and delete drafts" }));
    expect(onSave).toHaveBeenCalledWith(false);
    expect(screen.queryByRole("group", { name: "Turn off drafts" })).toBeNull();
  });

  it("turning drafts on saves at once", () => {
    const onSave = vi.fn();
    render(<KeepDrafts value={false} onSave={onSave} />);
    fireEvent.click(box());
    expect(onSave).toHaveBeenCalledWith(true);
    expect(screen.queryByRole("group", { name: "Turn off drafts" })).toBeNull();
  });
});

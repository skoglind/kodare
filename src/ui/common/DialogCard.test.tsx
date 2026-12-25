import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ConfirmCard } from "./DialogCard";

describe("ConfirmCard", () => {
  it("Cancel has the focus, Escape and Cancel do the same, a busy action ignores presses but keeps the focus", () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const { rerender } = render(
      <ConfirmCard
        modal
        title="Delete it?"
        confirm="Delete"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    rerender(
      <ConfirmCard
        modal
        title="Delete it?"
        confirm="Delete"
        busy
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );
    const busy = screen.getByRole("button", { name: "Delete" });
    expect(busy).toBeEnabled();
    expect(busy).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(busy);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});

// T-UI-01 — the one dialog card: roles and names, the safest answer's focus, Escape.
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { modalOpen } from "../Dialog";
import { DialogButton, DialogCard } from "./DialogCard";

describe("DialogCard", () => {
  it("in place: a group named by its title and described by its text; the tone and kinds are classes", () => {
    render(
      <DialogCard
        tone="warning"
        title="Run page?"
        actions={<DialogButton kind="success">Run page</DialogButton>}
      >
        <p>It has not run.</p>
      </DialogCard>,
    );
    const card = screen.getByRole("group", { name: "Run page?" });
    expect(card).toHaveAccessibleDescription("It has not run.");
    expect(card).toHaveClass("dialog-card", "dialog-card--warning");
    expect(screen.getByRole("button", { name: "Run page" })).toHaveClass(
      "dialog-card__button--success",
    );
    // A non-blocking card takes no focus by itself and is no modal.
    expect(document.body).toHaveFocus();
    expect(modalOpen()).toBe(false);
  });

  it("a label names it instead of the title (kept names such as Trust this project)", () => {
    render(
      <DialogCard label="Trust this project" title="Trust this project?" actions={null}>
        text
      </DialogCard>,
    );
    expect(screen.getByRole("group", { name: "Trust this project" })).toBeInTheDocument();
  });

  it("Escape answers onEscape; the safest answer can take the focus", () => {
    const cancel = vi.fn();
    const remove = vi.fn();
    render(
      <DialogCard
        tone="danger"
        title="Take ownership?"
        onEscape={cancel}
        actions={
          <>
            <DialogButton kind="danger" onClick={remove}>
              Take ownership
            </DialogButton>
            <DialogButton autoFocus onClick={cancel}>
              Cancel
            </DialogButton>
          </>
        }
      />,
    );
    const no = screen.getByRole("button", { name: "Cancel" });
    expect(no).toHaveFocus();
    expect(no).toHaveClass("dialog-card__button--neutral");
    fireEvent.keyDown(no, { key: "Escape" });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(remove).not.toHaveBeenCalled();
  });

  it("Escape without onEscape is left to the page", () => {
    const outer = vi.fn();
    render(
      <div onKeyDown={outer}>
        <DialogCard title="Notice" actions={<DialogButton>OK</DialogButton>} />
      </div>,
    );
    fireEvent.keyDown(screen.getByRole("button", { name: "OK" }), { key: "Escape" });
    expect(outer).toHaveBeenCalledTimes(1);
  });

  it("centred: in a host that centres it", () => {
    render(
      <DialogCard
        centred
        hostClassName="documents__html-gate"
        title="Run a.html?"
        actions={null}
      />,
    );
    const card = screen.getByRole("group", { name: "Run a.html?" });
    expect(card.parentElement).toHaveClass("dialog-card-host", "documents__html-gate");
  });

  it("modal: an alertdialog with the title and text, Escape cancels, the focus on the safe answer", () => {
    const cancel = vi.fn();
    const { unmount } = render(
      <DialogCard
        modal
        tone="danger"
        title="Close anyway?"
        onEscape={cancel}
        actions={
          <>
            <DialogButton kind="danger">Close anyway</DialogButton>
            <DialogButton autoFocus onClick={cancel}>
              Cancel
            </DialogButton>
          </>
        }
      >
        <p>Closing ends what runs.</p>
      </DialogCard>,
    );
    const dialog = screen.getByRole("alertdialog", { name: "Close anyway?" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAccessibleDescription("Closing ends what runs.");
    expect(dialog).toHaveClass("dialog", "dialog-card", "dialog-card--danger");
    expect(dialog).not.toHaveClass("dialog-card--info");
    expect(modalOpen()).toBe(true);
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(cancel).toHaveBeenCalledTimes(1);
    unmount();
    expect(modalOpen()).toBe(false);
  });
});

// T-M4-06 — the close questions' view (AC-M4-09, -10).
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createCloseFlow } from "../state/closeFlow";
import { CloseDialog } from "./CloseDialog";

function setup() {
  const flow = createCloseFlow({
    projects: () => [],
    documents: () => undefined,
    show: vi.fn(),
    terminals: async () => [],
    notify: vi.fn(),
  });
  render(<CloseDialog flow={flow.store} />);
  return flow.store;
}

describe("CloseDialog", () => {
  it("lists unsaved documents with their projects when the window closes; Save all has the focus", async () => {
    const store = setup();
    const answer = vi.fn();
    act(() =>
      store.setState({
        answer,
        question: {
          kind: "unsaved",
          window: true,
          items: [
            { projectId: "p1", project: "alpha", id: "a.md", title: "a.md" },
            { projectId: "p2", project: "beta", id: "untitled:1", title: "Untitled-1" },
          ],
        },
      }),
    );
    const dialog = screen.getByRole("alertdialog", { name: "Save changes before closing?" });
    const items = within(dialog)
      .getAllByRole("listitem")
      .map((li) => li.textContent);
    expect(items).toEqual(["a.md — alpha", "Untitled-1 — beta"]);
    expect(within(dialog).getByRole("button", { name: "Save all" })).toHaveFocus();
    fireEvent.click(within(dialog).getByRole("button", { name: "Discard" }));
    expect(answer).toHaveBeenCalledWith("discard");
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(answer).toHaveBeenCalledWith("cancel");
    expect(within(dialog).queryByText(/its own confirmation/)).toBeNull();
  });

  it("an unsent decision answer is listed with a note that Save all shows it (T-M7-07)", () => {
    const store = setup();
    act(() =>
      store.setState({
        answer: vi.fn(),
        question: {
          kind: "unsaved",
          window: true,
          items: [
            {
              projectId: "p1",
              project: "alpha",
              id: "inbox-answer:DEC-000003",
              title: "Answer to DEC-000003 (not saved, Decision Inbox window)",
            },
          ],
        },
      }),
    );
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toContain("Not saved yet:");
    expect(dialog.textContent).toContain(
      "A decision's answer is saved only after its own confirmation: Save all shows it instead of closing.",
    );
  });

  it("running jobs for one project: named in the title, Cancel has the focus", () => {
    const store = setup();
    const answer = vi.fn();
    act(() =>
      store.setState({
        answer,
        question: {
          kind: "jobs",
          window: false,
          items: [
            { projectId: "p1", project: "alpha", role: "claude", claude: true },
            { projectId: "p1", project: "alpha", role: "personal", claude: false },
          ],
        },
      }),
    );
    const dialog = screen.getByRole("alertdialog", { name: "Close alpha and end running jobs?" });
    expect(
      within(dialog)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["Claude Code terminal (Claude Code)", "Personal terminal (a running program)"]);
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close anyway" }));
    expect(answer).toHaveBeenCalledWith("close");
  });

  it("the Documents window's terminals: the window named in the title, each project's terminal listed (TASK-000117)", () => {
    const store = setup();
    act(() =>
      store.setState({
        answer: vi.fn(),
        question: {
          kind: "jobs",
          window: true,
          subject: "the Documents window",
          items: [
            { projectId: "p1", project: "alpha", role: "documents", claude: false },
            { projectId: "p2", project: "beta", role: "documents", claude: false },
          ],
        },
      }),
    );
    const dialog = screen.getByRole("alertdialog", {
      name: "Close the Documents window and end running jobs?",
    });
    expect(
      within(dialog)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual([
      "alpha: Documents window terminal (a running program)",
      "beta: Documents window terminal (a running program)",
    ]);
    act(() =>
      store.setState({
        question: {
          kind: "jobs",
          window: true,
          subject: "the Documents window",
          items: [],
          unknown: "no answer",
        },
      }),
    );
    expect(
      screen.getByRole("alertdialog", {
        name: "Close the Documents window without checking for running jobs?",
      }),
    ).toBeInTheDocument();
  });

  it("an idle Claude Code with unsent prompt text is named as such (PR-B-13)", () => {
    const store = setup();
    act(() =>
      store.setState({
        answer: vi.fn(),
        question: {
          kind: "jobs",
          window: false,
          items: [
            { projectId: "p1", project: "alpha", role: "claude", claude: true, unsent: true },
          ],
        },
      }),
    );
    const dialog = screen.getByRole("alertdialog", { name: "Close alpha and end running jobs?" });
    expect(within(dialog).getByRole("listitem")).toHaveTextContent(
      "Claude Code terminal (Claude Code, unsent text in the prompt)",
    );
  });

  it("Cancel gives the focus back to where it was; busy disables the answers (F-T-M4-06-01, -09)", async () => {
    const store = setup();
    const editor = document.createElement("textarea");
    document.body.append(editor);
    editor.focus();
    const answer = vi.fn();
    act(() =>
      store.setState({
        answer,
        question: {
          kind: "unsaved",
          window: false,
          items: [{ projectId: "p1", project: "alpha", id: "a.md", title: "a.md" }],
        },
      }),
    );
    expect(screen.getByRole("button", { name: "Save all" })).toHaveFocus();
    act(() => store.setState({ busy: true }));
    expect(screen.getByRole("button", { name: "Discard" })).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent("Working…");
    act(() => store.setState({ busy: false }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    act(() => store.setState({ question: null }));
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    expect(editor).toHaveFocus();
    editor.remove();
  });

  it("terminals that could not be checked: says so and still offers Close anyway (F-T-M4-06-06)", () => {
    const store = setup();
    act(() =>
      store.setState({
        question: { kind: "jobs", window: true, items: [], unknown: "too many terminals" },
      }),
    );
    const dialog = screen.getByRole("alertdialog", {
      name: "Close Kodare without checking for running jobs?",
    });
    expect(dialog).toHaveTextContent(
      "Could not check the terminals for running jobs: too many terminals.",
    );
    expect(within(dialog).getByRole("button", { name: "Close anyway" })).toBeInTheDocument();
  });

  it("Saving Claude's status: Close now / Cancel, Cancel has the focus; projects listed for the window (T-M4-15)", () => {
    const store = setup();
    const answer = vi.fn();
    act(() =>
      store.setState({
        answer,
        question: {
          kind: "saving",
          window: true,
          items: [
            { projectId: "p1", project: "alpha" },
            { projectId: "p2", project: "beta" },
          ],
        },
      }),
    );
    const dialog = screen.getByRole("alertdialog", { name: "Saving Claude's status…" });
    expect(within(dialog).getByRole("status")).toHaveTextContent("before Kodare closes");
    expect(
      within(dialog)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["alpha", "beta"]);
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close now" }));
    expect(answer).toHaveBeenCalledWith("close");
  });

  it("a status save that timed out or was not asked says so per project; Cancel has the focus (AC-M4-27)", () => {
    const store = setup();
    const answer = vi.fn();
    act(() =>
      store.setState({
        answer,
        question: {
          kind: "saving",
          window: true,
          items: [
            { projectId: "p1", project: "alpha", outcome: "saved" },
            { projectId: "p2", project: "beta", outcome: "timeout" },
            {
              projectId: "p3",
              project: "gamma",
              outcome: "notAsked",
              reason: "Your unsent text is in Claude Code's prompt",
            },
          ],
        },
      }),
    );
    const dialog = screen.getByRole("alertdialog", { name: "Claude's status was not saved" });
    expect(
      within(dialog)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual([
      "alpha: saved",
      "beta: not saved: Claude Code did not finish within 2 minutes",
      "gamma: not asked: Your unsent text is in Claude Code's prompt",
    ]);
    expect(dialog).toHaveTextContent("Nothing more is typed into Claude Code");
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(answer).toHaveBeenCalledWith("cancel");
  });
});

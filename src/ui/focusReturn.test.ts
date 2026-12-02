import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { focusReturnStore, forwardPaneFocus, installFocusReturn } from "./focusReturn";

// T-UX-01, D-194: a pointer click outside text fields, documents and keyboard-driven lists gives the typing focus
// back to the terminal that had it last.

let remove = () => {};
let blocked = false;

/** A project with two terminal panes (each with xterm's input), a widget, a field, a tree and Documents. */
function page(projectId = "p1"): void {
  document.body.innerHTML = `
    <div data-project-id="${projectId}">
      <aside class="panel panel--explorer">
        <button type="button" id="widget">Refresh</button>
        <div id="body">widget body</div>
        <input id="field" />
        <div role="tree" tabindex="0" id="tree"><div id="row">src</div></div>
      </aside>
      <section data-terminal-role="claude" tabindex="0" id="claude">
        <div class="terminal__header" id="claude-header">Claude Code</div>
        <textarea class="xterm-helper-textarea" id="claude-input"></textarea>
      </section>
      <section data-terminal-role="personal" tabindex="0" id="personal">
        <textarea class="xterm-helper-textarea" id="personal-input"></textarea>
      </section>
      <aside class="panel panel--documents"><button type="button" id="doc-button">Edit</button></aside>
      <div role="dialog"><button type="button" id="dialog-button">OK</button></div>
    </div>`;
}

const $ = (id: string) => document.getElementById(id)!;

/** A pointer click (detail 1) or a keyboard activation (detail 0) on the element. */
function click(id: string, detail = 1): void {
  const el = $(id);
  if (el.tabIndex >= 0 || el instanceof HTMLButtonElement) el.focus();
  el.dispatchEvent(new MouseEvent("click", { bubbles: true, detail, button: 0 }));
}

beforeEach(() => {
  page();
  blocked = false;
  remove = installFocusReturn({
    activeProjectId: () => "p1",
    blocked: () => blocked,
    defer: (fn) => fn(),
  });
});

afterEach(() => {
  remove();
  document.body.innerHTML = "";
});

describe("focus return (T-UX-01)", () => {
  it("a click on a widget button gives the focus to the Claude terminal when no terminal had it", () => {
    click("widget");
    expect(document.activeElement).toBe($("claude-input"));
  });

  it("returns to the terminal that had the focus last", () => {
    $("personal-input").focus();
    click("body");
    expect(document.activeElement).toBe($("personal-input"));
  });

  it("falls back to the Claude terminal when the last one is hidden", () => {
    $("personal-input").focus();
    ($("personal") as HTMLElement).hidden = true;
    click("widget");
    expect(document.activeElement).toBe($("claude-input"));
  });

  it("keyboard activation (detail 0) keeps the focus where it is", () => {
    click("widget", 0);
    expect(document.activeElement).toBe($("widget"));
  });

  it.each([
    ["a text field", "field"],
    ["a keyboard-driven tree", "row"],
    ["Documents", "doc-button"],
    ["a dialog", "dialog-button"],
  ])("a click in %s keeps its focus", (_, id) => {
    click(id);
    expect(document.activeElement?.closest("[data-terminal-role]")).toBeNull();
  });

  it("a click that ends a text selection leaves the focus and the selection alone (T-INV-13)", () => {
    const range = document.createRange();
    range.selectNodeContents($("body"));
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    click("body");
    expect(document.activeElement).not.toBe($("claude-input"));
    expect(window.getSelection()!.toString()).toBe("widget body");
    window.getSelection()!.removeAllRanges();
  });

  it("a click whose handler focused a field keeps that focus", () => {
    $("widget").addEventListener("click", () => $("field").focus());
    click("widget");
    expect(document.activeElement).toBe($("field"));
  });

  it("does nothing while a dialog or the palette owns the keyboard", () => {
    blocked = true;
    click("widget");
    expect(document.activeElement).toBe($("widget"));
  });

  it("does nothing when the setting is off (terminal.focusReturn, DEC-000017)", () => {
    focusReturnStore.setState({ enabled: false });
    try {
      click("widget");
      expect(document.activeElement).toBe($("widget"));
    } finally {
      focusReturnStore.setState({ enabled: true });
    }
  });

  it("does nothing after the handler is removed", () => {
    remove();
    click("widget");
    expect(document.activeElement).toBe($("widget"));
  });
});

describe("forwardPaneFocus", () => {
  it("moves the focus from the pane itself into the terminal's input", () => {
    const pane = $("claude");
    pane.addEventListener("focus", (e) =>
      forwardPaneFocus({ target: e.target!, currentTarget: pane }),
    );
    pane.focus();
    expect(document.activeElement).toBe($("claude-input"));
  });

  it("leaves focus inside the pane alone", () => {
    const pane = $("claude");
    const input = $("claude-input");
    forwardPaneFocus({ target: input, currentTarget: pane });
    expect(document.activeElement).not.toBe(input);
  });
});

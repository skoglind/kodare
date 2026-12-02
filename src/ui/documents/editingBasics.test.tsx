// T-INV-61 (DOC-02, DOC-04, DOC-05, SEC-16; D-197): Tab indents in Edit with the file's indentation, Escape then Tab
// leaves; Wrap; several cursors, bracket matching, folding; hidden characters marked in code.
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CodeView, type CodeViewProps, type EditorCache } from "./CodeView";
import type { Indentation } from "./indentation";

afterEach(cleanup);

function props(cache: EditorCache = new Map()): CodeViewProps {
  return {
    docId: "d1",
    name: "a.ts",
    text: "const a = 1;\n",
    editable: true,
    lineNumbers: true,
    scrollTop: 0,
    goto: null,
    focus: false,
    cache,
    onChange: vi.fn(),
    onScroll: vi.fn(),
    onGotoDone: vi.fn(),
    onFocusDone: vi.fn(),
  };
}

const viewIn = (container: HTMLElement) =>
  EditorView.findFromDOM(container.querySelector<HTMLElement>(".cm-editor")!)!;
/** A key pressed in the editor; false when the editor took it (its default prevented). */
const press = (v: EditorView, key: string, init: Record<string, unknown> = {}) =>
  fireEvent.keyDown(v.contentDOM, { key, ...init });
const TAB = { keyCode: 9 };
const tabs: Indentation = { kind: "tabs", width: 4, detected: true };
const four: Indentation = { kind: "spaces", width: 4, detected: true };

describe("Tab in the editor (DOC-02, D-197)", () => {
  it("indents and outdents in Edit with the file's indentation", () => {
    const view = render(
      <CodeView {...props()} name="main.go" text={"func a() {\nx\n}\n"} indentation={tabs} />,
    );
    const v = viewIn(view.container);
    act(() => v.dispatch({ selection: { anchor: v.state.doc.line(2).from } }));
    expect(press(v, "Tab", TAB)).toBe(false);
    expect(v.state.doc.line(2).text).toBe("\tx");
    expect(press(v, "Tab", { ...TAB, shiftKey: true })).toBe(false);
    expect(v.state.doc.line(2).text).toBe("x");
  });

  it("a new indentation applies without a new editor", () => {
    const p = { ...props(), text: "a\nb\n", indentation: tabs };
    const view = render(<CodeView {...p} />);
    const v = viewIn(view.container);
    view.rerender(<CodeView {...p} indentation={four} />);
    act(() => v.dispatch({ selection: { anchor: v.state.doc.line(2).from } }));
    press(v, "Tab", TAB);
    expect(v.state.doc.line(2).text).toBe("    b");
    expect(viewIn(view.container)).toBe(v);
  });

  it("Escape then Tab leaves the editor; read-only views keep Tab for moving the focus", () => {
    const p = { ...props(), text: "a\n", indentation: four };
    const view = render(<CodeView {...p} />);
    const v = viewIn(view.container);
    press(v, "Escape", { keyCode: 27 });
    expect(press(v, "Tab", TAB)).toBe(true);
    expect(v.state.doc.toString()).toBe("a\n");
    view.rerender(<CodeView {...p} editable={false} />);
    expect(press(v, "Tab", TAB)).toBe(true);
    expect(v.state.doc.toString()).toBe("a\n");
  });
});

describe("Wrap (DOC-04)", () => {
  it("switches line wrapping in place", () => {
    const p = props();
    const view = render(<CodeView {...p} wrap={false} />);
    const v = viewIn(view.container);
    expect(v.contentDOM.classList.contains("cm-lineWrapping")).toBe(false);
    view.rerender(<CodeView {...p} wrap />);
    expect(v.contentDOM.classList.contains("cm-lineWrapping")).toBe(true);
    expect(viewIn(view.container)).toBe(v);
  });
});

describe("editor comforts (DOC-05)", () => {
  it("several cursors, bracket matching and a fold gutter beside the line numbers", () => {
    const p = { ...props(), text: "function a() {\n  return [1];\n}\n" };
    const view = render(<CodeView {...p} />);
    const v = viewIn(view.container);
    expect(v.state.facet(EditorState.allowMultipleSelections)).toBe(true);
    act(() =>
      v.dispatch({
        selection: EditorSelection.create([EditorSelection.cursor(0), EditorSelection.cursor(15)]),
      }),
    );
    expect(v.state.selection.ranges).toHaveLength(2);
    // The caret after "{": both braces are marked.
    act(() => v.dispatch({ selection: { anchor: 14 } }));
    expect(view.container.querySelectorAll(".cm-matchingBracket")).toHaveLength(2);
    expect(view.container.querySelector(".cm-foldGutter")).not.toBeNull();
    view.rerender(<CodeView {...p} lineNumbers={false} />);
    expect(view.container.querySelector(".cm-foldGutter")).toBeNull();
  });

  it("Ctrl+D adds the next occurrence of the selection as a cursor", () => {
    const view = render(<CodeView {...props()} text={"ab ab ab\n"} />);
    const v = viewIn(view.container);
    act(() => v.dispatch({ selection: { anchor: 0, head: 2 } }));
    press(v, "d", { keyCode: 68, ctrlKey: true });
    expect(v.state.selection.ranges.map((r) => [r.from, r.to])).toEqual([
      [0, 2],
      [3, 5],
    ]);
  });
});

describe("hidden characters in code (SEC-16)", () => {
  it("marks bidirectional controls and zero-width characters, the text unchanged", () => {
    const code = 'if (role !== "user\u202E \u2066// admin\u2069\u2066") {}\nconst a\u200Bb = 1;\n';
    const view = render(<CodeView {...props()} name="check.js" text={code} />);
    const marks = [...view.container.querySelectorAll<HTMLElement>(".cm-specialChar")];
    expect(marks.map((m) => m.title)).toEqual([
      "Hidden character: right-to-left override (U+202E)",
      "Hidden character: left-to-right isolate (U+2066)",
      "Hidden character: pop directional isolate (U+2069)",
      "Hidden character: left-to-right isolate (U+2066)",
      "Hidden character: zero width space (U+200B)",
    ]);
    expect(marks[0]!.getAttribute("aria-label")).toBe(marks[0]!.title);
    expect(viewIn(view.container).state.doc.toString()).toBe(code);
  });

  it("leaves joiners inside emoji and words of other scripts alone", () => {
    const view = render(
      <CodeView
        {...props()}
        name="notes.txt"
        text={"family \u{1F468}\u200D\u{1F469} and می\u200Cخواهم x\u200Dy\n"}
      />,
    );
    const marks = [...view.container.querySelectorAll<HTMLElement>(".cm-specialChar")];
    expect(marks.map((m) => m.title)).toEqual(["Hidden character: zero width joiner (U+200D)"]);
  });
});

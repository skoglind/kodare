// T-THEME-d (TH-04): CodeMirror's light/dark flag follows the window's theme live, and a kept editor state made in
// the other theme gets the current one when its tab is shown again.
import { language } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyTheme, DEFAULT_LOOK, lookStore, themeStore } from "../appearance";
import { CodeView, plainText, type CodeViewProps, type EditorCache } from "./CodeView";
import { loadGrammar } from "./grammars";

afterEach(() => {
  cleanup();
  applyTheme("dark", document.documentElement, themeStore);
});

function props(cache: EditorCache): CodeViewProps {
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

const dark = (container: HTMLElement) =>
  EditorView.findFromDOM(container.querySelector<HTMLElement>(".cm-editor")!)!.state.facet(
    EditorView.darkTheme,
  );

describe("CodeView follows the theme (T-THEME-d)", () => {
  it("switches CodeMirror's dark flag without a new editor", () => {
    const view = render(<CodeView {...props(new Map())} />);
    const editor = view.container.querySelector(".cm-editor");
    expect(dark(view.container)).toBe(true);
    act(() => applyTheme("light", document.documentElement, themeStore));
    expect(dark(view.container)).toBe(false);
    expect(view.container.querySelector(".cm-editor")).toBe(editor);
    act(() => applyTheme("dark", document.documentElement, themeStore));
    expect(dark(view.container)).toBe(true);
  });

  it("a kept state made in dark opens in light after a switch while its tab was hidden", () => {
    const cache: EditorCache = new Map();
    const first = render(<CodeView {...props(cache)} />);
    first.unmount();
    expect(cache.has("d1")).toBe(true);
    act(() => applyTheme("light", document.documentElement, themeStore));
    const again = render(<CodeView {...props(cache)} />);
    expect(dark(again.container)).toBe(false);
  });
});

describe("CodeView scrolls past the end (TASK-000097)", () => {
  // scrollPastEnd() pads the content's bottom by about the editor's height (1000px until measured; jsdom has no layout).
  const padded = (container: HTMLElement) =>
    container.querySelector<HTMLElement>(".cm-content")!.style.paddingBottom !== "";

  it("pads below the last line when on, not when off, and follows a change without a new editor", () => {
    const view = render(<CodeView {...props(new Map())} scrollPastEnd />);
    const editor = view.container.querySelector(".cm-editor");
    expect(padded(view.container)).toBe(true);
    view.rerender(<CodeView {...props(new Map())} scrollPastEnd={false} />);
    expect(padded(view.container)).toBe(false);
    expect(view.container.querySelector(".cm-editor")).toBe(editor);
    view.rerender(<CodeView {...props(new Map())} scrollPastEnd />);
    expect(padded(view.container)).toBe(true);
  });

  it("absent is off; a kept state takes the current choice when shown again", () => {
    const cache: EditorCache = new Map();
    const first = render(<CodeView {...props(cache)} />);
    expect(padded(first.container)).toBe(false);
    first.unmount();
    const again = render(<CodeView {...props(cache)} scrollPastEnd />);
    expect(padded(again.container)).toBe(true);
  });
});

describe("CodeView follows the editor font (T-INV-73)", () => {
  it("measures its lines again when the font changes, without a new editor", () => {
    const view = render(<CodeView {...props(new Map())} />);
    const editor = EditorView.findFromDOM(
      view.container.querySelector<HTMLElement>(".cm-editor")!,
    )!;
    const measure = vi.spyOn(editor, "requestMeasure");
    try {
      act(() =>
        lookStore.setState({
          look: { ...DEFAULT_LOOK, editor: { fontFamily: "Iosevka", fontSize: 16 } },
        }),
      );
      expect(measure).toHaveBeenCalled();
      expect(view.container.querySelector(".cm-editor")).toBe(editor.dom);
      measure.mockClear();
      // Another part of the look (a new but equal editor font, as each push brings): nothing to measure.
      act(() =>
        lookStore.setState({
          look: {
            ...lookStore.getState().look,
            zoom: 150,
            editor: { fontFamily: "Iosevka", fontSize: 16 },
          },
        }),
      );
      expect(measure).not.toHaveBeenCalled();
    } finally {
      lookStore.setState({ look: DEFAULT_LOOK });
    }
  });
});

const languageName = (container: HTMLElement) =>
  EditorView.findFromDOM(container.querySelector<HTMLElement>(".cm-editor")!)!.state.facet(language)
    ?.name ?? null;

describe("CodeView loads less common grammars on first use (T-INV-62)", () => {
  it("shows the text plain at once, then highlights it in place when the grammar arrives", async () => {
    const view = render(
      <CodeView {...props(new Map())} name="main.go" text={"package main\nfunc main() {}\n"} />,
    );
    const editor = view.container.querySelector(".cm-editor");
    expect(view.container.querySelector(".documents__code")!.getAttribute("data-language")).toBe(
      "go",
    );
    await act(async () => {
      await loadGrammar("go");
    });
    expect(languageName(view.container)).toBe("go");
    expect(view.container.querySelector(".cm-editor")).toBe(editor);
  });

  it("a kept state closed before its grammar arrived gets it when shown again", async () => {
    const cache: EditorCache = new Map();
    const p = { ...props(cache), name: "Main.java", text: "class A {}\n" };
    const first = render(<CodeView {...p} />);
    expect(languageName(first.container)).toBeNull();
    first.unmount();
    await loadGrammar("java");
    const again = render(<CodeView {...p} />);
    expect(languageName(again.container)).toBe("java");
  });

  it("bundled grammars are there at once", () => {
    const view = render(<CodeView {...props(new Map())} name="index.html" text="<p>a</p>\n" />);
    expect(languageName(view.container)).toBe("html");
  });
});

describe("CodeView shows huge text plain (T-INV-71, STAB-20)", () => {
  it("no grammar for a text over 5 MiB or with a line over 200 000 characters", () => {
    const line = "x".repeat(199_999) + "\n";
    expect(plainText("const a = 1;\n")).toBe(false);
    expect(plainText(line.repeat(20))).toBe(false);
    expect(plainText("a\n" + "x".repeat(200_001))).toBe(true);
    expect(plainText("y\n".repeat(3_000_000))).toBe(true);
    const minified = render(
      <CodeView {...props(new Map())} name="app.min.js" text={"var a=1;".repeat(30_000)} />,
    );
    expect(languageName(minified.container)).toBeNull();
    const usual = render(
      <CodeView
        {...props(new Map())}
        docId="d2"
        name="app.js"
        text={"var a=1;\n".repeat(30_000)}
      />,
    );
    expect(languageName(usual.container)).toBe("javascript");
  });
});

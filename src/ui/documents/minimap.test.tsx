// TASK-000096 — the minimap: its geometry, what it draws (only the lines it shows; colours by the syntax, plain past
// the highlighting limit), clicks and drags that scroll the editor, and the switch in CodeView.
import { javascript } from "@codemirror/lang-javascript";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CodeView, type CodeViewProps, type EditorCache } from "./CodeView";
import {
  drawMinimapLines,
  MINIMAP_LINE,
  minimapDragRatio,
  minimapGeometry,
  minimapLineAt,
  type Colors,
  type MinimapPainter,
} from "./minimap";

const COLORS: Colors = ["text", "kw", "str", "num", "cmt", "fn", "type", "prop", "meta"];

/** A painter that records each mark: its colour and its line (from y). */
function painter() {
  const marks: { style: string; line: number; x: number; w: number }[] = [];
  const ctx: MinimapPainter = {
    fillStyle: "",
    fillRect(x, y, w) {
      marks.push({ style: String(ctx.fillStyle), line: y, x, w });
    },
  };
  return { ctx, marks };
}

const lines = (n: number, line = "let x = 1;") => Array.from({ length: n }, () => line).join("\n");

describe("the minimap's geometry", () => {
  it("a short text: no scrolling in the minimap, the visible lines marked", () => {
    const g = minimapGeometry({
      lines: 50,
      height: 600,
      scrollTop: 100,
      maxScroll: 400,
      top: 10,
      bottom: 30,
    });
    expect(g.offset).toBe(0);
    expect(g.boxTop).toBe(10 * MINIMAP_LINE);
    expect(g.boxHeight).toBe(20 * MINIMAP_LINE);
    expect(minimapLineAt(g, 40 * MINIMAP_LINE + 1)).toBe(40);
  });

  it("a long text scrolls in the minimap with the editor: its end shows at the editor's end", () => {
    const s = { lines: 10_000, height: 600, scrollTop: 0, maxScroll: 140_000, top: 0, bottom: 40 };
    expect(minimapGeometry(s).offset).toBe(0);
    const end = minimapGeometry({ ...s, scrollTop: 140_000, top: 9_960, bottom: 10_000 });
    expect(end.offset).toBe(10_000 * MINIMAP_LINE - 600);
    expect(end.boxTop + end.boxHeight).toBeCloseTo(600);
    const half = minimapGeometry({ ...s, scrollTop: 70_000, top: 4_980, bottom: 5_020 });
    expect(half.offset).toBe((10_000 * MINIMAP_LINE - 600) / 2);
    // The mark is never too small to see and grab.
    expect(minimapGeometry({ ...s, bottom: 0.5 }).boxHeight).toBeGreaterThanOrEqual(8);
  });

  it("a drag moves the mark with the pointer: editor pixels per minimap pixel", () => {
    const s = { lines: 10_000, height: 600, scrollTop: 0, maxScroll: 140_000, top: 0, bottom: 40 };
    const g = minimapGeometry(s);
    expect(minimapDragRatio(s, g)).toBeCloseTo(140_000 / (600 - 40 * MINIMAP_LINE));
    const short = { ...s, lines: 100, maxScroll: 1_000, bottom: 40 };
    expect(minimapDragRatio(short, minimapGeometry(short))).toBeCloseTo(
      1_000 / (60 * MINIMAP_LINE),
    );
  });
});

describe("what the minimap draws", () => {
  it("only the lines it shows, a mark per word, spaces and tabs empty", () => {
    const state = EditorState.create({ doc: lines(100_000, "ab cd\tef") });
    const { ctx, marks } = painter();
    const g = minimapGeometry({
      lines: 100_000,
      height: 300,
      scrollTop: 50_000,
      maxScroll: 100_000,
      top: 50_000,
      bottom: 50_020,
    });
    drawMinimapLines(ctx, state, g, 300, COLORS);
    const shown = new Set(marks.map((m) => m.line));
    expect(shown.size).toBeLessThanOrEqual(300 / MINIMAP_LINE + 2);
    expect(marks.length).toBe(shown.size * 3);
    // The tab reaches the next stop (4 columns): "ef" starts at column 8 ("ab cd" is 5 wide).
    const row = marks.filter((m) => m.line === [...shown][1]);
    expect(row.map((m) => m.x)).toEqual(
      [4, 4 + 3 * 0.8, 4 + 8 * 0.8].map((x) => expect.closeTo(x)),
    );
    expect(marks.every((m) => m.style === "text")).toBe(true);
  });

  it("colours by the syntax tree; a long line is cut at the minimap's width", () => {
    const doc = `// note\nconst s = "x";\n${"a".repeat(10_000)}`;
    const created = EditorState.create({ doc, extensions: javascript() });
    expect(ensureSyntaxTree(created, doc.length, 5_000)).not.toBeNull();
    // The language field keeps the tree it was created with (its first, time-boxed parse: on a slow runner only the
    // comment); a transaction takes the finished parse, as a view's next update does (TASK-000023).
    const state = created.update({}).state;
    expect(syntaxTree(state).length).toBe(doc.length);
    const { ctx, marks } = painter();
    drawMinimapLines(ctx, state, minimapGeometry(geometryOf(3)), 600, COLORS);
    const styles = new Set(marks.map((m) => m.style));
    expect(styles).toContain("cmt");
    expect(styles).toContain("kw");
    expect(styles).toContain("str");
    const long = marks.filter((m) => m.line === 2 * MINIMAP_LINE);
    expect(long).toHaveLength(1);
    expect(long[0]!.x + long[0]!.w).toBeLessThanOrEqual(96);
  });

  it("a text without a syntax tree (past the highlighting limit) is drawn plain", () => {
    const state = EditorState.create({ doc: 'const s = "x";' });
    const { ctx, marks } = painter();
    drawMinimapLines(ctx, state, minimapGeometry(geometryOf(1)), 600, COLORS);
    expect(marks.length).toBeGreaterThan(0);
    expect(marks.every((m) => m.style === "text")).toBe(true);
  });
});

/** A scroll state with the whole text visible. */
const geometryOf = (n: number) => ({
  lines: n,
  height: 600,
  scrollTop: 0,
  maxScroll: 0,
  top: 0,
  bottom: n,
});

function props(cache: EditorCache, text = lines(2_000)): CodeViewProps {
  return {
    docId: "d1",
    name: "a.ts",
    text,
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

const minimapOf = (container: HTMLElement) => container.querySelector<HTMLElement>(".cm-minimap");
const viewIn = (container: HTMLElement) =>
  EditorView.findFromDOM(container.querySelector<HTMLElement>(".cm-editor")!)!;
const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/** Gives the scroller a layout (jsdom has none): its height, how far it scrolls, and a scroll position. */
function layout(view: EditorView, height: number) {
  const scroller = view.scrollDOM;
  let top = 0;
  Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => height });
  Object.defineProperty(scroller, "scrollHeight", {
    configurable: true,
    get: () => view.contentHeight + height,
  });
  Object.defineProperty(scroller, "scrollTop", {
    configurable: true,
    get: () => top,
    set: (v: number) => {
      top = Math.max(0, Math.min(view.contentHeight, v));
    },
  });
}

afterEach(() => vi.restoreAllMocks());

describe("the minimap in CodeView", () => {
  it("is in the scroller when on, gone when switched off, without a new editor; absent is off", () => {
    const view = render(<CodeView {...props(new Map())} minimap />);
    const editor = view.container.querySelector(".cm-editor");
    const map = minimapOf(view.container)!;
    expect(map.parentElement).toBe(viewIn(view.container).scrollDOM);
    expect(map).toHaveAttribute("aria-hidden", "true");
    view.rerender(<CodeView {...props(new Map())} minimap={false} />);
    expect(minimapOf(view.container)).toBeNull();
    expect(view.container.querySelector(".cm-editor")).toBe(editor);
    view.rerender(<CodeView {...props(new Map())} minimap />);
    expect(minimapOf(view.container)).not.toBeNull();
    view.unmount();
    expect(minimapOf(render(<CodeView {...props(new Map())} />).container)).toBeNull();
  });

  it("marks the visible part and draws the text in the theme's colours", async () => {
    const fills: string[] = [];
    const ctx = {
      fillStyle: "",
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      globalAlpha: 1,
      fillRect() {
        fills.push(String(ctx.fillStyle));
      },
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      ctx as unknown as CanvasRenderingContext2D,
    );
    const view = render(<CodeView {...props(new Map())} minimap />);
    const v = viewIn(view.container);
    v.dom.style.setProperty("--text", "#010203");
    layout(v, 300);
    v.requestMeasure();
    await act(frame);
    const box = view.container.querySelector<HTMLElement>(".cm-minimap-box")!;
    expect(box.style.top).toBe("0px");
    expect(parseFloat(box.style.height)).toBeGreaterThan(0);
    expect(minimapOf(view.container)!.style.height).toBe("300px");
    expect(fills.length).toBeGreaterThan(0);
    expect(fills).toContain("#010203");
  });

  it("a click centres the line clicked; a drag moves on from there; the caret stays", async () => {
    const view = render(<CodeView {...props(new Map())} minimap />);
    const v = viewIn(view.container);
    layout(v, 300);
    v.requestMeasure();
    await act(frame);
    const map = minimapOf(view.container)!;
    const before = v.state.selection.main.head;
    // Line 60 of 2000 (the minimap does not scroll yet): it comes to the middle of the editor.
    const y = 60 * MINIMAP_LINE + 1;
    fireEvent.pointerDown(map, { button: 0, clientY: y, pointerId: 1 });
    const block = v.lineBlockAt(v.state.doc.line(61).from);
    const centred = block.top + v.documentPadding.top + block.height / 2 - 150;
    expect(v.scrollDOM.scrollTop).toBeCloseTo(centred);
    expect(map).toHaveClass("cm-minimap-dragging");
    fireEvent.pointerMove(map, { clientY: y + 10, pointerId: 1 });
    expect(v.scrollDOM.scrollTop).toBeGreaterThan(centred);
    fireEvent.pointerUp(map, { clientY: y + 10, pointerId: 1 });
    expect(map).not.toHaveClass("cm-minimap-dragging");
    const after = v.scrollDOM.scrollTop;
    fireEvent.pointerMove(map, { clientY: y + 50, pointerId: 1 });
    expect(v.scrollDOM.scrollTop).toBe(after);
    expect(v.state.selection.main.head).toBe(before);
  });

  it("a click on the visible part's mark does not jump: the drag starts where the editor is", async () => {
    const view = render(<CodeView {...props(new Map())} minimap />);
    const v = viewIn(view.container);
    layout(v, 300);
    v.requestMeasure();
    await act(frame);
    const map = minimapOf(view.container)!;
    fireEvent.pointerDown(map, { button: 0, clientY: 2, pointerId: 1 });
    expect(v.scrollDOM.scrollTop).toBe(0);
    fireEvent.pointerUp(map, { pointerId: 1 });
  });
});

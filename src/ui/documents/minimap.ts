// Our own: no maintained CodeMirror minimap draws only the lines it shows. It lives in the editor's
// scroller, sticky at the right edge as the gutters are at the left, so wrapped lines leave room
// for it and the wheel over it scrolls the editor.
import { syntaxTree } from "@codemirror/language";
import type { EditorState, Extension } from "@codemirror/state";
import { EditorView, ViewPlugin, type PluginValue, type ViewUpdate } from "@codemirror/view";
import { highlightTree, tagHighlighter, tags } from "@lezer/highlight";

/** CSS pixels. */
const MINIMAP_WIDTH = 96;
/** CSS pixels per line of the text. */
const MINIMAP_LINE = 3;
/** A character's mark in CSS pixels, and the left margin. */
const CHAR_H = 2;
const CHAR_W = 0.8;
const PAD_X = 4;
/** A longer line is cut: a minified file reads only this much of each line. */
const COLUMNS = Math.floor((MINIMAP_WIDTH - 2 * PAD_X) / CHAR_W);
/** A long file with a short window: the mark stays large enough to grab. */
const BOX_MIN = 8;

const TOKENS = [
  "keyword",
  "string",
  "number",
  "comment",
  "function",
  "type",
  "property",
  "meta",
] as const;
const highlighter = tagHighlighter([
  {
    tag: [tags.keyword, tags.modifier, tags.controlKeyword, tags.operatorKeyword, tags.tagName],
    class: "keyword",
  },
  {
    tag: [tags.string, tags.special(tags.string), tags.regexp, tags.attributeValue, tags.inserted],
    class: "string",
  },
  { tag: [tags.number, tags.bool, tags.null, tags.atom, tags.deleted], class: "number" },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], class: "comment" },
  {
    tag: [
      tags.function(tags.variableName),
      tags.function(tags.propertyName),
      tags.heading,
      tags.standard(tags.variableName),
    ],
    class: "function",
  },
  { tag: [tags.typeName, tags.className, tags.namespace, tags.changed], class: "type" },
  { tag: [tags.propertyName, tags.attributeName, tags.link, tags.url], class: "property" },
  { tag: [tags.meta, tags.processingInstruction], class: "meta" },
]);

interface MinimapScroll {
  lines: number;
  /** The scroller's visible height too, in CSS pixels. */
  height: number;
  scrollTop: number;
  /** scrollHeight − clientHeight */
  maxScroll: number;
  /** 0-based, with the part of the line scrolled past as a fraction. */
  top: number;
  bottom: number;
}

interface MinimapGeometry {
  offset: number;
  boxTop: number;
  boxHeight: number;
}

/** A text taller than the minimap scrolls in it in proportion to the editor, as in VS Code. */
function minimapGeometry(s: MinimapScroll): MinimapGeometry {
  const content = s.lines * MINIMAP_LINE;
  const share = s.maxScroll > 0 ? Math.min(1, Math.max(0, s.scrollTop / s.maxScroll)) : 0;
  const offset = content > s.height ? share * (content - s.height) : 0;
  return {
    offset,
    boxTop: s.top * MINIMAP_LINE - offset,
    boxHeight: Math.max(BOX_MIN, (s.bottom - s.top) * MINIMAP_LINE),
  };
}

/** 0-based. */
const minimapLineAt = (g: MinimapGeometry, y: number): number =>
  Math.max(0, Math.floor((y + g.offset) / MINIMAP_LINE));

/** The mark follows the pointer. */
function minimapDragRatio(s: MinimapScroll, g: MinimapGeometry): number {
  const track = Math.min(s.height, s.lines * MINIMAP_LINE) - g.boxHeight;
  return s.maxScroll / Math.max(1, track);
}

interface Measured extends MinimapScroll {
  /** Null: the theme did not change, the kept ones hold. */
  colors: Colors | null;
}

/** The text's colour, then one per token of `TOKENS`. */
type Colors = string[];

function readColors(view: EditorView): Colors {
  const style = getComputedStyle(view.dom);
  const token = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  const text = token("--text", style.color);
  return [text, ...TOKENS.map((t) => token(`--syn-${t}`, text))];
}

/** The part of a canvas's 2D context the minimap uses (a fake one in tests). */
interface MinimapPainter {
  fillStyle: string | CanvasGradient | CanvasPattern;
  fillRect(x: number, y: number, w: number, h: number): void;
}

/**
 * Only the lines shown are read, and of each only the columns drawn: the cost does not grow with
 * the file.
 */
function drawMinimapLines(
  ctx: MinimapPainter,
  state: EditorState,
  g: MinimapGeometry,
  height: number,
  colors: Colors,
) {
  const doc = state.doc;
  const tree = syntaxTree(state);
  const tab = state.tabSize;
  const first = Math.max(0, Math.floor(g.offset / MINIMAP_LINE));
  const last = Math.min(doc.lines - 1, Math.ceil((g.offset + height) / MINIMAP_LINE));
  const plain = colors[0] ?? "";
  let style = "";
  for (let n = first; n <= last; n++) {
    const line = doc.line(n + 1);
    const end = Math.min(line.to, line.from + COLUMNS);
    if (end === line.from) continue;
    const text = doc.sliceString(line.from, end);
    const kind = new Uint8Array(text.length);
    if (tree.length > line.from)
      highlightTree(
        tree,
        highlighter,
        (from, to, classes) => {
          const at = TOKENS.indexOf(classes.split(" ")[0] as (typeof TOKENS)[number]) + 1;
          for (let i = Math.max(from, line.from); i < Math.min(to, end); i++)
            kind[i - line.from] = at;
        },
        line.from,
        end,
      );
    const y = n * MINIMAP_LINE - g.offset;
    let col = 0;
    let runStart = -1;
    let runKind = 0;
    const flush = (until: number) => {
      if (runStart < 0) return;
      const next = colors[runKind] ?? plain;
      if (next !== style) ctx.fillStyle = style = next;
      ctx.fillRect(PAD_X + runStart * CHAR_W, y, (until - runStart) * CHAR_W, CHAR_H);
      runStart = -1;
    };
    for (let i = 0; i < text.length && col < COLUMNS; i++) {
      const c = text.charCodeAt(i);
      if (c === 9 || c === 32) {
        flush(col);
        col = c === 9 ? (Math.floor(col / tab) + 1) * tab : col + 1;
        continue;
      }
      const k = kind[i] ?? 0;
      if (runStart >= 0 && k !== runKind) flush(col);
      if (runStart < 0) {
        runStart = col;
        runKind = k;
      }
      col++;
    }
    flush(Math.min(col, COLUMNS));
  }
}

class Minimap implements PluginValue {
  readonly dom: HTMLDivElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly box: HTMLDivElement;
  private colors: Colors | null = null;
  private scroll: MinimapScroll | null = null;
  private geometry: MinimapGeometry | null = null;
  private drag: { y: number; top: number; ratio: number } | null = null;
  private readonly measure: {
    key: unknown;
    read(view: EditorView): Measured;
    write(m: Measured): void;
  };

  constructor(private readonly view: EditorView) {
    this.dom = document.createElement("div");
    this.dom.className = "cm-minimap";
    // For the mouse; the keyboard and screen readers have the text itself.
    this.dom.setAttribute("aria-hidden", "true");
    this.canvas = document.createElement("canvas");
    this.canvas.className = "cm-minimap-canvas";
    this.box = document.createElement("div");
    this.box.className = "cm-minimap-box";
    this.dom.append(this.canvas, this.box);
    view.scrollDOM.appendChild(this.dom);
    this.measure = {
      key: this,
      read: (v) => this.read(v),
      write: (m) => this.write(m),
    };
    view.scrollDOM.addEventListener("scroll", this.onScroll);
    this.dom.addEventListener("pointerdown", this.onDown);
    this.dom.addEventListener("pointermove", this.onMove);
    this.dom.addEventListener("pointerup", this.onUp);
    this.dom.addEventListener("pointercancel", this.onUp);
    // CodeMirror would place the caret or start a selection.
    this.dom.addEventListener("mousedown", this.stop);
    this.request();
  }

  update(u: ViewUpdate) {
    const themed = u.startState.facet(EditorView.darkTheme) !== u.state.facet(EditorView.darkTheme);
    if (themed) this.colors = null;
    if (
      themed ||
      u.docChanged ||
      u.viewportChanged ||
      u.geometryChanged ||
      u.heightChanged ||
      u.startState.tabSize !== u.state.tabSize ||
      syntaxTree(u.startState) !== syntaxTree(u.state)
    )
      this.request();
  }

  destroy() {
    this.view.scrollDOM.removeEventListener("scroll", this.onScroll);
    this.dom.remove();
  }

  private request() {
    this.view.requestMeasure(this.measure);
  }

  private readonly onScroll = () => this.request();

  private read(view: EditorView): Measured {
    const scroller = view.scrollDOM;
    const height = scroller.clientHeight;
    const scrollTop = scroller.scrollTop;
    const doc = view.state.doc;
    const pad = view.documentPadding.top;
    const lineAt = (y: number) => {
      const block = view.lineBlockAtHeight(y);
      const part = block.height > 0 ? (y - block.top) / block.height : 0;
      return doc.lineAt(block.from).number - 1 + Math.min(1, Math.max(0, part));
    };
    return {
      lines: doc.lines,
      height,
      scrollTop,
      maxScroll: Math.max(0, scroller.scrollHeight - height),
      top: lineAt(scrollTop - pad),
      bottom: lineAt(scrollTop + height - pad),
      colors: this.colors ? null : readColors(view),
    };
  }

  private write(m: Measured) {
    if (m.colors) this.colors = m.colors;
    this.scroll = m;
    const g = minimapGeometry(m);
    this.geometry = g;
    this.dom.style.height = `${m.height}px`;
    this.box.style.top = `${g.boxTop}px`;
    this.box.style.height = `${g.boxHeight}px`;
    this.draw(m, g);
  }

  private draw(m: MinimapScroll, g: MinimapGeometry) {
    const ratio = window.devicePixelRatio || 1;
    const width = Math.round(MINIMAP_WIDTH * ratio);
    const height = Math.round(m.height * ratio);
    if (this.canvas.width !== width) this.canvas.width = width;
    if (this.canvas.height !== height) this.canvas.height = height;
    this.canvas.style.height = `${m.height}px`;
    const ctx = this.canvas.getContext("2d");
    if (!ctx || !this.colors) return;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, MINIMAP_WIDTH, m.height);
    ctx.globalAlpha = 0.75;
    drawMinimapLines(ctx, this.view.state, g, m.height, this.colors);
  }

  private readonly stop = (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
  };

  private yOf(e: PointerEvent): number {
    return e.clientY - this.dom.getBoundingClientRect().top;
  }

  private readonly onDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    this.stop(e);
    const s = this.scroll;
    const g = this.geometry;
    if (!s || !g) return;
    const y = this.yOf(e);
    const scroller = this.view.scrollDOM;
    // Outside the mark: the line clicked comes to the middle, and the drag goes on from there.
    if (y < g.boxTop || y > g.boxTop + g.boxHeight) this.center(minimapLineAt(g, y));
    this.drag = { y, top: scroller.scrollTop, ratio: minimapDragRatio(s, g) };
    this.dom.classList.add("cm-minimap-dragging");
    try {
      this.dom.setPointerCapture(e.pointerId);
    } catch {
      // No such pointer (a synthetic event): the drag ends with the button anyway.
    }
  };

  private readonly onMove = (e: PointerEvent) => {
    if (!this.drag) return;
    this.stop(e);
    this.view.scrollDOM.scrollTop = this.drag.top + (this.yOf(e) - this.drag.y) * this.drag.ratio;
  };

  private readonly onUp = (e: PointerEvent) => {
    if (!this.drag) return;
    this.drag = null;
    this.dom.classList.remove("cm-minimap-dragging");
    try {
      this.dom.releasePointerCapture(e.pointerId);
    } catch {
      // Not captured.
    }
  };

  /** `n` is 0-based. */
  private center(n: number) {
    const view = this.view;
    const doc = view.state.doc;
    const line = doc.line(Math.min(doc.lines, Math.max(1, n + 1)));
    const block = view.lineBlockAt(line.from);
    const scroller = view.scrollDOM;
    scroller.scrollTop =
      block.top + view.documentPadding.top + block.height / 2 - scroller.clientHeight / 2;
  }
}

const plugin = ViewPlugin.fromClass(Minimap);

const theme = EditorView.baseTheme({
  ".cm-minimap": {
    position: "sticky",
    top: 0,
    insetInlineEnd: 0,
    flex: `0 0 ${MINIMAP_WIDTH}px`,
    width: `${MINIMAP_WIDTH}px`,
    alignSelf: "flex-start",
    overflow: "hidden",
    zIndex: 201,
    boxSizing: "border-box",
    backgroundColor: "var(--panel)",
    borderInlineStart: "1px solid var(--border)",
    cursor: "default",
    userSelect: "none",
    touchAction: "none",
  },
  ".cm-minimap-canvas": {
    display: "block",
    width: `${MINIMAP_WIDTH}px`,
  },
  ".cm-minimap-box": {
    position: "absolute",
    left: 0,
    right: 0,
    backgroundColor: "color-mix(in srgb, var(--text) 10%, transparent)",
    borderTop: "1px solid color-mix(in srgb, var(--text) 18%, transparent)",
    borderBottom: "1px solid color-mix(in srgb, var(--text) 18%, transparent)",
    boxSizing: "border-box",
    pointerEvents: "none",
  },
  ".cm-minimap:hover .cm-minimap-box": {
    backgroundColor: "color-mix(in srgb, var(--text) 16%, transparent)",
  },
  ".cm-minimap-dragging .cm-minimap-box": {
    backgroundColor: "color-mix(in srgb, var(--accent) 24%, transparent)",
  },
});

export function minimap(): Extension {
  return [plugin, theme];
}

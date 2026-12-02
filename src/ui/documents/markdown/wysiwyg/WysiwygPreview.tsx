// Writing in the Markdown preview (T-CHG-10, D-087): the preview of an editable document is a ProseMirror editor
// over the document's text (model.ts). Typing, Enter, Backspace, Tab in lists and Ctrl+B / I / E work as in a word
// processor; each change is written back into the documents store as Markdown (only the edited blocks change), so the
// tab's unsaved mark, Ctrl+S and Edit mode see the same text. Tables are edited cell by cell; Markdown shorthands
// create blocks (structure.ts, T-INV-66). Blocks the editor does not model (Mermaid, HTML blocks, front matter,
// footnote definitions, …) show rendered and read-only; inline HTML tags show as written. Links open with Ctrl+click
// (a plain click places the caret). Nothing here renders raw HTML: the editor's DOM comes from its schema; the raw
// blocks go through the preview's sanitizer (render.ts).
// Raw blocks cannot be deleted or typed over here (F-M13-R-02): Backspace / Delete next to one selects it.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { baseKeymap } from "prosemirror-commands";
import { history } from "prosemirror-history";
import { keymap } from "prosemirror-keymap";
import type { Node as PMNode } from "prosemirror-model";
import { EditorState, TextSelection, type Transaction } from "prosemirror-state";
import { EditorView, type NodeView } from "prosemirror-view";
import { shownPath } from "../../../../state/wirePath";
import { toIpcError } from "../../../../ipc/errors";
import { alertKind } from "../extensions";
import { IMAGE_MAX_BYTES, IMAGE_MAX_COUNT, IMAGE_READS, mimeOf } from "../images";
import { classifyImage, classifyLink } from "../links";
import { MAX_DIAGRAMS, renderDiagrams } from "../mermaid";
import { useOutline, type OutlineEntry } from "../Outline";
import { WYSIWYG_CSS } from "../previewStyle";
import { renderMarkdown, slugger } from "../render";
import { KEYS, protectRaw } from "./editing";
import { hiddenCharMarks } from "./hiddenChars";
import { parseSource, schema, serializeDoc, type Parsed } from "./model";
import { structureRules } from "./structure";

export interface WysiwygPreviewProps {
  projectId: string;
  title: string;
  path: string | null;
  text: string;
  /** The document's new text after an edit in the preview. */
  onChange(text: string): void;
  readImage(projectId: string, path: string): Promise<ArrayBuffer>;
  openUrl(url: string): Promise<void>;
  /** A project file to open; `anchor`: the heading it should show (T-INV-66). */
  openDocument(path: string, anchor?: string | null): void;
  notify(text: string): void;
  scrollTop?: number;
  onScroll?(line: number): void;
  /** A heading to show once open (by its id, as `#usage` links name it; T-INV-66). */
  anchor?: string | null;
  /** The heading of `anchor` was shown (`found`) or is not in the document. */
  onAnchorDone?(found: boolean): void;
}

type Latest = { current: WysiwygPreviewProps };

/** An opening `mermaid` fence line (also inside a list or quote): a raw block's diagrams, counted without rendering. */
const MERMAID_FENCE = /^[ \t>*+\-\d.)]*(?:`{3,}|~{3,})[ \t]*mermaid\b/gim;
const fencesIn = (source: string): number => source.match(MERMAID_FENCE)?.length ?? 0;

/**
 * One editor's diagrams (F-M13-S-01): the cap counts the whole document in order — a raw block's first diagram is
 * numbered by the fences in the blocks before it — and the blocks draw one after another, not all at once.
 */
class Diagrams {
  private before = new WeakMap<PMNode, Map<number, number>>();
  private queue: Promise<void> = Promise.resolve();

  /** The document-wide number of the first diagram of the top-level block at `pos`. */
  firstAt(doc: PMNode, pos: number): number {
    let map = this.before.get(doc);
    if (!map) {
      map = new Map();
      let count = 0;
      doc.forEach((child, offset) => {
        map!.set(offset, count);
        if (child.type.name === "raw") count += fencesIn(String(child.attrs.source));
      });
      this.before.set(doc, map);
    }
    return map.get(pos) ?? MAX_DIAGRAMS;
  }

  draw(container: HTMLElement, sources: string[], first: number): void {
    if (sources.length === 0) return;
    this.queue = this.queue.then(() =>
      container.isConnected ? renderDiagrams(container, sources, first) : undefined,
    );
  }
}

/** A block the editor does not model: the preview's sanitized rendering, not editable here. */
function rawView(
  node: PMNode,
  view: EditorView,
  getPos: () => number | undefined,
  latest: Latest,
  diagrams: Diagrams,
  images: Images,
): NodeView {
  const dom = document.createElement("div");
  dom.className = "md-raw";
  dom.setAttribute("contenteditable", "false");
  dom.title = "Shown as written; change it in Edit";
  // ProseMirror passes no events of a node view that stops them to `handleDOMEvents`: WebKit's own menu on a link
  // or image here would bypass `open_url` (F-M13-S-03).
  dom.addEventListener("contextmenu", (event) => {
    if ((event.target as Element | null)?.closest?.("a, img")) event.preventDefault();
  });
  const show = (n: PMNode) => {
    const source = String(n.attrs.source);
    // A block that uses reference links renders with the document's definitions.
    const refs = String(n.attrs.refs);
    // The main-document profile (BL-06): no ids, clobbering checks, own classes only. Footnote definitions among the
    // appended ones are blocks of their own here, so they are not shown again (`notes`).
    const rendered = renderMarkdown(refs ? `${source}\n\n${refs}\n` : source, latest.current.path, {
      page: true,
      notes: refs === "",
    });
    if (rendered.html.trim() === "") {
      // Link reference definitions and HTML comments render as nothing: shown as written.
      const pre = document.createElement("pre");
      pre.className = "md-raw-source";
      pre.textContent = source.replace(/(\r?\n)+$/, "");
      dom.replaceChildren(pre);
      return;
    }
    // A fence whose grammar was still loading (T-INV-62): shown again once it has arrived, unless changed meanwhile.
    void rendered.pending?.then(() => {
      if (
        dom.isConnected &&
        String(node.attrs.source) === source &&
        String(node.attrs.refs) === refs
      )
        show(node);
    });
    // Sanitized by render.ts (`sanitizeForPage`: the main page holds this, so no ids come with it).
    dom.innerHTML = rendered.html;
    // Project images (a table's, an HTML `<img>`'s; DOC-19) load as the editor's own do.
    for (const img of dom.querySelectorAll<HTMLImageElement>("img[data-src-path]")) {
      const path = img.dataset.srcPath!;
      images.get(path).then(
        (url) => {
          img.src = url;
        },
        (e: unknown) =>
          img.replaceWith(note(`[image not shown: ${shownPath(path)}: ${toIpcError(e).message}]`)),
      );
    }
    const pos = getPos();
    diagrams.draw(
      dom,
      rendered.mermaid,
      pos === undefined ? MAX_DIAGRAMS : diagrams.firstAt(view.state.doc, pos),
    );
  };
  show(node);
  return {
    dom,
    update(next) {
      if (next.type !== node.type) return false;
      if (next.attrs.source !== node.attrs.source) show(next);
      node = next;
      return true;
    },
    stopEvent: () => true,
    ignoreMutation: () => true,
  };
}

function note(text: string): HTMLElement {
  const span = document.createElement("span");
  span.className = "md-blocked-image";
  span.textContent = text;
  return span;
}

/** Project images of one editor: each path read once (blob URL shared by its nodes), at most IMAGE_MAX_COUNT different
 * files and IMAGE_MAX_BYTES in all, IMAGE_READS at a time (as the read-only preview, F-M3-S-01); URLs revoked when the
 * editor closes. */
class Images {
  private byPath = new Map<string, Promise<string>>();
  private urls: string[] = [];
  private bytes = 0;
  private reading = 0;
  private waiting: (() => void)[] = [];
  constructor(private latest: Latest) {}

  get(path: string): Promise<string> {
    let url = this.byPath.get(path);
    if (!url) {
      url =
        this.byPath.size >= IMAGE_MAX_COUNT
          ? Promise.reject(new Error(`more than ${IMAGE_MAX_COUNT} images`))
          : this.read(path);
      this.byPath.set(path, url);
    }
    return url;
  }

  private async read(path: string): Promise<string> {
    while (this.reading >= IMAGE_READS) await new Promise<void>((r) => this.waiting.push(r));
    this.reading++;
    try {
      const { projectId } = this.latest.current;
      const bytes = await this.latest.current.readImage(projectId, path);
      if (this.bytes + bytes.byteLength > IMAGE_MAX_BYTES)
        throw new Error("the images of this document exceed 64 MB");
      this.bytes += bytes.byteLength;
      const url = URL.createObjectURL(new Blob([bytes], { type: mimeOf(path) }));
      this.urls.push(url);
      return url;
    } finally {
      this.reading--;
      this.waiting.shift()?.();
    }
  }

  revoke() {
    for (const url of this.urls) URL.revokeObjectURL(url);
    this.urls = [];
  }
}

/** An image: project files through the backend (a blob URL), data: as is, remote ones never requested. */
function imageView(node: PMNode, latest: Latest, images: Images): NodeView {
  const src = classifyImage(latest.current.path, String(node.attrs.src ?? ""));
  if (src.kind === "remote") return { dom: note(`Remote image not loaded: ${src.url}`) };
  if (src.kind === "blocked") return { dom: note(`[image: ${String(node.attrs.alt ?? "")}]`) };
  const img = document.createElement("img");
  img.alt = String(node.attrs.alt ?? "");
  if (src.kind === "data") img.src = src.url;
  else
    images.get(src.path).then(
      (url) => {
        img.src = url;
      },
      (e: unknown) =>
        img.replaceWith(
          note(`[image not shown: ${shownPath(src.path)}: ${toIpcError(e).message}]`),
        ),
    );
  return { dom: img };
}

/** A list item; a task item shows a checkbox that toggles it. */
function listItemView(node: PMNode, view: EditorView, getPos: () => number | undefined): NodeView {
  const dom = document.createElement("li");
  const contentDOM = document.createElement("div");
  let box: HTMLInputElement | null = null;
  const render = (n: PMNode) => {
    dom.className = n.attrs.checked === null ? "" : "task-list-item";
    box?.remove();
    box = null;
    if (n.attrs.checked !== null) {
      box = document.createElement("input");
      box.type = "checkbox";
      box.checked = n.attrs.checked === true;
      box.setAttribute("contenteditable", "false");
      box.addEventListener("mousedown", (e) => e.preventDefault());
      box.addEventListener("click", (e) => {
        e.preventDefault();
        const pos = getPos();
        if (pos === undefined) return;
        view.dispatch(view.state.tr.setNodeAttribute(pos, "checked", !(n.attrs.checked === true)));
      });
      dom.prepend(box);
    }
  };
  dom.append(contentDOM);
  render(node);
  return {
    dom,
    contentDOM,
    update(next) {
      if (next.type !== node.type) return false;
      if (next.attrs.checked !== node.attrs.checked) render(next);
      node = next;
      return true;
    },
    stopEvent: (e) => e.target === box,
    ignoreMutation: (m) => m.target === box || m.target === dom,
  };
}

/** A quote; a GitHub alert (`[!NOTE]` on its first line) is marked as the preview marks it (T-INV-66). Its marker
 * stays editable text. */
function blockquoteView(node: PMNode): NodeView {
  const dom = document.createElement("blockquote");
  const mark = (n: PMNode) => {
    const first = n.firstChild?.type === schema.nodes.paragraph ? n.firstChild : null;
    const text = first?.firstChild?.isText ? first.firstChild.text! : "";
    const next = first?.maybeChild(1);
    const kind = alertKind(next?.type === schema.nodes.soft_break ? `${text}\n` : text);
    dom.className = kind ? `md-alert md-alert-${kind}` : "";
  };
  mark(node);
  return {
    dom,
    contentDOM: dom,
    update(next) {
      if (next.type !== node.type) return false;
      mark(next);
      node = next;
      return true;
    },
    ignoreMutation: (m) => m.type === "attributes" && m.target === dom,
  };
}

/** The editor's headings (in lists and quotes too) and where each starts. */
function headingsOf(doc: PMNode): (OutlineEntry & { pos: number })[] {
  const out: (OutlineEntry & { pos: number })[] = [];
  doc.descendants((n, pos) => {
    if (n.type === schema.nodes.heading)
      out.push({ level: Number(n.attrs.level), text: n.textContent, pos });
    return !n.isTextblock;
  });
  return out;
}

/** The position of the heading whose GitHub-like id (as the read-only preview gives it) is `id`, or null. */
function headingNamed(doc: PMNode, id: string): number | null {
  const slug = slugger();
  const wanted = [id, id.toLowerCase()];
  for (const h of headingsOf(doc)) if (wanted.includes(slug(h.text))) return h.pos;
  return null;
}

/** Shows the heading at `pos`: scrolled to the top, the caret at its start. */
function showHeading(view: EditorView, pos: number, focus: boolean) {
  (view.nodeDOM(pos) as HTMLElement | null)?.scrollIntoView?.({ block: "start" });
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos + 1)));
  if (focus) view.focus();
}

export function WysiwygPreview(props: WysiwygPreviewProps) {
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  latest.current = props;
  const view = useRef<EditorView | null>(null);
  // The text the editor shows (or last wrote): a store text that differs comes from elsewhere and is loaded anew.
  const shown = useRef<string | null>(null);
  const parsed = useRef<Parsed | null>(null);
  const [headings, setHeadings] = useState<(OutlineEntry & { pos: number })[]>([]);

  const stateFor = (text: string): EditorState => {
    parsed.current = parseSource(text);
    shown.current = text;
    return EditorState.create({
      doc: parsed.current.doc,
      plugins: [
        protectRaw,
        structureRules,
        history(),
        keymap(KEYS),
        keymap(baseKeymap),
        hiddenCharMarks,
      ],
    });
  };

  useLayoutEffect(() => {
    const images = new Images(latest);
    const diagrams = new Diagrams();
    const v = new EditorView(host.current!, {
      state: stateFor(latest.current.text),
      attributes: {
        class: "md",
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": `Preview of ${latest.current.title} (editable)`,
        spellcheck: "true",
      },
      nodeViews: {
        raw: (node, ev, getPos) => rawView(node, ev, getPos, latest, diagrams, images),
        image: (node) => imageView(node, latest, images),
        list_item: (node, ev, getPos) => listItemView(node, ev, getPos),
        blockquote: (node) => blockquoteView(node),
      },
      dispatchTransaction(tr: Transaction) {
        const next = v.state.apply(tr);
        v.updateState(next);
        if (!tr.docChanged || !parsed.current) return;
        const text = serializeDoc(next.doc, parsed.current);
        setHeadings(headingsOf(next.doc));
        if (text === shown.current) return;
        shown.current = text;
        latest.current.onChange(text);
      },
      handleDOMEvents: {
        click(view, event) {
          const a = (event.target as Element | null)?.closest?.("a");
          if (!a) return false;
          event.preventDefault(); // the app never navigates
          // A plain click places the caret; Ctrl+click follows the link (as the preview does on a click).
          if (!(event.ctrlKey || event.metaKey)) return false;
          const target = classifyLink(latest.current.path, a.getAttribute("href") ?? "");
          const p = latest.current;
          if (target.kind === "external")
            p.openUrl(target.url).catch((e: unknown) =>
              p.notify(`Could not open the link: ${toIpcError(e).message}`),
            );
          else if (target.kind === "anchor") {
            const pos = headingNamed(view.state.doc, target.id);
            if (pos !== null) showHeading(view, pos, false);
          } else if (target.kind === "file") p.openDocument(target.path, target.anchor);
          else if (target.kind === "blocked")
            p.notify(`Could not follow the link: ${target.reason}`);
          return true;
        },
        // WebKit's own menu on a link or image would bypass `open_url` (F-T-M3-09-01). Text keeps its menu.
        contextmenu(_view, event) {
          if ((event.target as Element | null)?.closest?.("a, img")) event.preventDefault();
          return false;
        },
      },
    });
    view.current = v;
    setHeadings(headingsOf(v.state.doc));
    // The saved first visible line: the last block starting at or before it.
    const line = latest.current.scrollTop ?? 0;
    if (line > 0 && !latest.current.anchor) {
      let target: HTMLElement | null = null;
      v.state.doc.forEach((n, offset) => {
        if (n.attrs.line !== null && Number(n.attrs.line) <= line) {
          const dom = v.nodeDOM(offset);
          if (dom instanceof HTMLElement) target = dom;
        }
      });
      (target as HTMLElement | null)?.scrollIntoView?.({ block: "start" });
    }
    return () => {
      if (timer.current !== undefined) {
        window.clearTimeout(timer.current);
        report.current();
      }
      v.destroy();
      view.current = null;
      images.revoke();
    };
  }, []);

  // A text that changed elsewhere (Edit mode, a reload from disk, an undo there) is loaded anew.
  useEffect(() => {
    const v = view.current;
    if (!v || props.text === shown.current) return;
    v.updateState(stateFor(props.text));
    setHeadings(headingsOf(v.state.doc));
  }, [props.text]);

  // A heading asked for by a link from another document (`this.md#usage`, T-INV-66).
  useEffect(() => {
    const v = view.current;
    const anchor = props.anchor;
    if (!v || !anchor) return;
    const pos = headingNamed(v.state.doc, anchor);
    if (pos !== null) showHeading(v, pos, false);
    latest.current.onAnchorDone?.(pos !== null);
  }, [props.anchor]);

  // The first visible block's source line, reported when scrolling stops — or at once when the view closes with a
  // report still pending (a tab switched right after scrolling, found by the M3 restore E2E).
  const timer = useRef<number | undefined>(undefined);
  const report = useRef(() => {});
  report.current = () => {
    timer.current = undefined;
    const v = view.current;
    const el = host.current;
    if (!v || !el) return;
    if (el.scrollTop <= 0) return latest.current.onScroll?.(0);
    const top = el.getBoundingClientRect().top;
    let line: number | null = null;
    v.state.doc.forEach((n, offset) => {
      if (line !== null || n.attrs.line === null) return;
      const dom = v.nodeDOM(offset);
      if (dom instanceof HTMLElement && dom.getBoundingClientRect().bottom > top)
        line = Number(n.attrs.line);
    });
    if (line !== null) latest.current.onScroll?.(line);
  };
  const onScroll = () => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => report.current(), 200);
  };

  // The outline (shared with the read-only preview): a heading chosen there takes the caret, in the editor.
  const { toggle, nav } = useOutline(headings, (index) => {
    const v = view.current;
    const h = headings[index];
    if (v && h && h.pos < v.state.doc.content.size) showHeading(v, h.pos, true);
  });

  return (
    <div className="md-preview md-wysiwyg">
      <style>{WYSIWYG_CSS}</style>
      {toggle}
      <div className="md-preview__body">
        {nav}
        <div ref={host} className="md-preview__content" onScroll={onScroll} />
      </div>
    </div>
  );
}

// The Markdown preview (REQ-DOC-07, REQ-SEC-05..08; AC-M3-19..22; D-043, B-003): sanitized HTML (render.ts: raw HTML
// reduced to a fixed subset, DOMPurify allowlist) in a shadow root, so the app's styles and the preview's do not mix.
// The app's CSP (`script-src 'self'`, no inline script, no event-handler attributes, no `javascript:`) applies here
// too. Clicks:
// http(s)/mailto open in the system on click only, `#anchors` scroll, relative `.md` links open in Documents (with their
// `#anchor`, T-INV-66).
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { shownPath } from "../../../state/wirePath";
import { toIpcError } from "../../../ipc/errors";
import { scrollReporter } from "../scrollReporter";
import { classifyLink } from "./links";
import { renderDiagrams } from "./mermaid";
import { PREVIEW_CSS } from "./previewStyle";
import { IMAGE_MAX_BYTES, IMAGE_MAX_COUNT, IMAGE_READS, mimeOf } from "./images";
import { useOutline } from "./Outline";
import { renderMarkdown } from "./render";

export interface MarkdownPreviewProps {
  projectId: string;
  title: string;
  /** The document's wire path (null for untitled: relative links and images are not followed). */
  path: string | null;
  text: string;
  readImage(projectId: string, path: string): Promise<ArrayBuffer>;
  openUrl(url: string): Promise<void>;
  /** A project file to open; `anchor`: the heading it should show (`other.md#usage`, T-INV-66). */
  openDocument(path: string, anchor?: string | null): void;
  notify(text: string): void;
  /** The first visible line, 0-based (lines.ts), restored on mount (AC-M3-27, F-M3-Q-01). */
  scrollTop?: number;
  onScroll?(line: number): void;
  /** A task checkbox was clicked: toggle the task on that source line (0-based). Without it they are read-only. */
  onToggleTask?(line: number): void;
  /** A short text inside another view (a comment, D-101): sized to its content, no outline, no own tab stop,
   * background or padding. */
  compact?: boolean;
  /** `mermaid` fences drawn as diagrams (default). False for text written by others — pull requests, Jira — which
   * shows them as code and never loads Mermaid (SEC-02). */
  diagrams?: boolean;
  /** A heading to show once rendered (by its id, as `#usage` links name it; T-INV-66). */
  anchor?: string | null;
  /** The heading of `anchor` was shown (`found`) or is not in the document. */
  onAnchorDone?(found: boolean): void;
}

/** Documents larger than this (characters, about 1 MB) show their preview only when asked. */
export const PREVIEW_MAX_CHARS = 1024 * 1024;
const EMPTY_RENDER: ReturnType<typeof renderMarkdown> = { html: "", headings: [], mermaid: [] };

/** Scrolls to the element with `id` and moves the keyboard focus there (F-T-M3-09-11). */
function focusHeading(root: ShadowRoot | null | undefined, id: string) {
  const target = root?.getElementById(id);
  if (!target) return;
  target.setAttribute("tabindex", "-1");
  target.scrollIntoView({ block: "start" });
  target.focus({ preventScroll: true });
}

export function MarkdownPreview(props: MarkdownPreviewProps) {
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  latest.current = props;
  // A large document is not rendered until asked (F-M3-R-01, F-M3-S-02): markdown-it, highlighting and sanitizing run
  // on the UI thread, about a second per megabyte.
  const [renderLarge, setRenderLarge] = useState(false);
  const large = props.text.length > PREVIEW_MAX_CHARS && !renderLarge;
  const tasks = props.onToggleTask !== undefined;
  const diagrams = props.diagrams ?? true;
  // Bumped when a fence's grammar has arrived (loaded on first use, T-INV-62): the text renders again, highlighted.
  const [grammars, setGrammars] = useState(0);
  const rendered = useMemo(
    () => (large ? EMPTY_RENDER : renderMarkdown(props.text, props.path, { tasks, diagrams })),
    // `grammars` is not read: a change only asks for the render again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [large, props.text, props.path, tasks, diagrams, grammars],
  );
  useEffect(() => {
    if (!rendered.pending) return;
    let live = true;
    void rendered.pending.then(() => live && setGrammars((n) => n + 1));
    return () => {
      live = false;
    };
  }, [rendered]);

  // The saved first visible line is applied once (again after the diagrams changed the layout), unless the user
  // scrolled meanwhile.
  const restored = useRef(false);
  const userScrolled = useRef(false);

  /** Scrolls to the last block starting at or before the saved line. */
  const restoreScroll = () => {
    const el = host.current;
    const body = el?.shadowRoot?.querySelector("article.md");
    const line = latest.current.scrollTop ?? 0;
    if (!el || !body || userScrolled.current || line <= 0) return;
    let target: HTMLElement | null = null;
    for (const block of body.querySelectorAll<HTMLElement>("[data-line]")) {
      if (Number(block.dataset.line) <= line) target = block;
      else break;
    }
    if (target) {
      el.scrollTop += target.getBoundingClientRect().top - el.getBoundingClientRect().top;
    }
  };
  // The source line of the first visible block (markdown-it counts lines like CodeMirror, lines.ts), reported a
  // moment after scrolling stops (scrollReporter.ts).
  const reporter = useMemo(
    () =>
      scrollReporter(
        () => {
          const el = host.current;
          if (!el) return null;
          if (el.scrollTop <= 0) return 0;
          const top = el.getBoundingClientRect().top;
          for (const block of el.shadowRoot?.querySelectorAll<HTMLElement>("[data-line]") ?? []) {
            if (block.getBoundingClientRect().bottom > top) return Number(block.dataset.line);
          }
          return null;
        },
        (line) => latest.current.onScroll?.(line),
        props.scrollTop ?? 0,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  useEffect(() => () => reporter.dispose(), [reporter]);
  const onHostScroll = () => {
    userScrolled.current = true;
    reporter.onScroll();
  };

  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return; // a large document waits for "Show preview anyway"
    const root = el.shadowRoot ?? el.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = PREVIEW_CSS;
    const body = document.createElement("article");
    body.className = latest.current.compact ? "md md--compact" : "md";
    // Sanitized by render.ts.
    body.innerHTML = rendered.html;
    root.replaceChildren(style, body);

    const urls: string[] = [];
    let live = true;
    // Project images (F-M3-S-01): each path read once and shared; at most IMAGE_MAX_COUNT different images and
    // IMAGE_MAX_BYTES in all, IMAGE_READS at a time; the rest become notes.
    const byPath = new Map<string, HTMLImageElement[]>();
    for (const img of body.querySelectorAll<HTMLImageElement>("img[data-src-path]")) {
      const path = img.dataset.srcPath!;
      byPath.set(path, [...(byPath.get(path) ?? []), img]);
    }
    const note = (imgs: HTMLImageElement[], text: string) => {
      for (const img of imgs) {
        const span = document.createElement("span");
        span.className = "md-blocked-image";
        span.textContent = text;
        img.replaceWith(span);
      }
    };
    const queue = [...byPath.entries()];
    for (const [path, imgs] of queue.splice(IMAGE_MAX_COUNT)) {
      note(imgs, `[image not shown: more than ${IMAGE_MAX_COUNT} images: ${shownPath(path)}]`);
    }
    let bytesShown = 0;
    const next = async (): Promise<void> => {
      const item = queue.shift();
      if (!item || !live) return;
      const [path, imgs] = item;
      try {
        const bytes = await latest.current.readImage(latest.current.projectId, path);
        if (!live) return;
        if (bytesShown + bytes.byteLength > IMAGE_MAX_BYTES) {
          note(
            imgs,
            `[image not shown: the images of this document exceed 64 MB: ${shownPath(path)}]`,
          );
        } else {
          bytesShown += bytes.byteLength;
          const url = URL.createObjectURL(new Blob([bytes], { type: mimeOf(path) }));
          urls.push(url);
          for (const img of imgs) img.src = url;
        }
      } catch (e) {
        if (!live) return;
        const err = toIpcError(e);
        note(
          imgs,
          err.kind === "NotFound"
            ? `[image not found: ${shownPath(path)}]`
            : `[image not shown: ${shownPath(path)}: ${err.message}]`,
        );
      }
      return next();
    };
    for (let i = 0; i < IMAGE_READS; i++) void next();
    if (!restored.current) {
      restored.current = true;
      restoreScroll();
      void renderDiagrams(body, rendered.mermaid).then(() => live && restoreScroll());
    } else {
      void renderDiagrams(body, rendered.mermaid);
    }

    const onClick = (e: Event) => {
      const box = (e.target as Element | null)?.closest?.("input[data-task-line]");
      if (box) {
        // The text changes and the preview renders it again; the box is not toggled by itself meanwhile.
        e.preventDefault();
        latest.current.onToggleTask?.(Number((box as HTMLElement).dataset.taskLine));
        return;
      }
      const a = (e.target as Element | null)?.closest?.("a");
      if (!a) return;
      e.preventDefault(); // the app never navigates
      const target = classifyLink(latest.current.path, a.getAttribute("href") ?? "");
      switch (target.kind) {
        case "external":
          latest.current
            .openUrl(target.url)
            .catch((err: unknown) =>
              latest.current.notify(`Could not open the link: ${toIpcError(err).message}`),
            );
          return;
        case "anchor":
          focusHeading(root, target.id);
          return;
        case "file":
          latest.current.openDocument(target.path, target.anchor);
          return;
        case "blocked":
          // Nothing is followed, and the user hears why (T-M4-07).
          latest.current.notify(`Could not follow the link: ${target.reason}`);
          return;
      }
    };
    // WebKit's own menu on a link or image offers "Open Link" and downloads, which would bypass `open_url`
    // (F-T-M3-09-01; the backend's navigation guard refuses such navigation as well). Text keeps its menu (Copy).
    const onContextMenu = (e: Event) => {
      if ((e.target as Element | null)?.closest?.("a, img")) e.preventDefault();
    };
    root.addEventListener("click", onClick);
    root.addEventListener("contextmenu", onContextMenu);
    return () => {
      live = false;
      root.removeEventListener("click", onClick);
      root.removeEventListener("contextmenu", onContextMenu);
      for (const url of urls) URL.revokeObjectURL(url);
    };
  }, [rendered]);

  // A heading asked for by a link from another document (`this.md#usage`, T-INV-66): shown once the text is
  // rendered; a missing one is said.
  useEffect(() => {
    const anchor = props.anchor;
    const root = host.current?.shadowRoot;
    if (!anchor || !root || rendered.html === "") return;
    const id = root.getElementById(anchor) ? anchor : anchor.toLowerCase();
    const found = root.getElementById(id) !== null;
    if (found) {
      userScrolled.current = true; // the saved scroll position does not move it away again
      focusHeading(root, id);
    }
    latest.current.onAnchorDone?.(found);
  }, [rendered, props.anchor]);

  const { toggle, nav } = useOutline(props.compact ? [] : rendered.headings, (index) => {
    const h = rendered.headings[index];
    if (h) focusHeading(host.current?.shadowRoot, h.id);
  });

  if (large) {
    return (
      <div className="md-preview">
        <p className="documents__note" role="status">
          {props.title} is large ({(props.text.length / (1024 * 1024)).toFixed(1)} MB); its preview
          is not rendered automatically. Edit shows the text.{" "}
          <button type="button" className="md-preview__render" onClick={() => setRenderLarge(true)}>
            Show preview anyway
          </button>
        </p>
      </div>
    );
  }

  return (
    <div className={props.compact ? "md-preview md-preview--compact" : "md-preview"}>
      {toggle}
      <div className="md-preview__body">
        {nav}
        <div
          ref={host}
          className="md-preview__content"
          role="document"
          aria-label={`Preview of ${props.title}`}
          tabIndex={props.compact ? undefined : 0}
          onScroll={onHostScroll}
        />
      </div>
    </div>
  );
}

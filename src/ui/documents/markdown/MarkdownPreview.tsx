// Sanitized HTML in a shadow root, so the app's styles and the preview's do not mix.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "../../common/Button";
import { isSvg } from "../../../state/documents";
import { isHeavySvg } from "../../../state/svg";
import { shownPath } from "../../../state/wirePath";
import { toIpcError } from "../../../ipc/errors";
import { fileSize } from "../../../text/fileSize";
import { scrollReporter } from "../scrollReporter";
import { classifyLink, namesOtherSite } from "../../../state/links";
import { renderDiagrams } from "./mermaid";
import { PREVIEW_CSS } from "./previewStyle";
import { IMAGE_MAX_BYTES, IMAGE_MAX_COUNT, IMAGE_READS, mimeOf } from "./images";
import { useOutline } from "./Outline";
import { renderMarkdown } from "./render";
import type { ItemLinks } from "../../common/ItemLink";
import { linkItems } from "./linkItems";
import { showTargets } from "./linkTargets";
import { openExternal, useOtherSiteQuestion } from "../linkQuestion";
import { scrollStops } from "./scrollStops";
import { mountHtml, useRendered } from "./shadowHtml";

interface MarkdownPreviewProps {
  projectId: string;
  title: string;
  /** Null for untitled: relative links and images are not followed. */
  path: string | null;
  text: string;
  readImage(projectId: string, path: string): Promise<ArrayBuffer>;
  openUrl(url: string): Promise<void>;
  openDocument(path: string, anchor?: string | null): void;
  notify(text: string): void;
  /** 0-based, restored on mount. */
  scrollTop?: number;
  onScroll?(line: number): void;
  /** `line` is 0-based. Without it the checkboxes are read-only. */
  onToggleTask?(line: number): void;
  /** A short text inside another view: sized to its content, no outline, no own tab stop. */
  compact?: boolean;
  /** False for text written by others: shown as code, Mermaid never loaded. */
  diagrams?: boolean;
  /** Tasks and decisions named in the text become links. */
  items?: ItemLinks;
  anchor?: string | null;
  /** `found` false: the heading is not in the document. */
  onAnchorDone?(found: boolean): void;
}

/** About 1 MB. */
const PREVIEW_MAX_CHARS = 1024 * 1024;
const EMPTY_RENDER: ReturnType<typeof renderMarkdown> = { html: "", headings: [], mermaid: [] };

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
  const question = useOtherSiteQuestion(props.openUrl, props.notify);
  const asks = useRef(question.ask);
  asks.current = question.ask;
  // Markdown-it, highlighting and sanitizing run on the UI thread, about a second per megabyte.
  const [renderLarge, setRenderLarge] = useState(false);
  const large = props.text.length > PREVIEW_MAX_CHARS && !renderLarge;
  const tasks = props.onToggleTask !== undefined;
  const diagrams = props.diagrams ?? true;
  const rendered = useRendered(
    () => (large ? EMPTY_RENDER : renderMarkdown(props.text, props.path, { tasks, diagrams })),
    [large, props.text, props.path, tasks, diagrams],
  );

  // Applied once (again after the diagrams changed the layout), unless the user scrolled meanwhile.
  const restored = useRef(false);
  const userScrolled = useRef(false);

  /** The last block starting at or before the saved line. */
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
    // Built once; it reads the latest props through `latest`, and `props.scrollTop` is only the
    // first value.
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
    const mounted = mountHtml(el, {
      css: PREVIEW_CSS,
      className: latest.current.compact ? "md md--compact" : "md",
      html: rendered.html,
      onClick(e, root) {
        const box = (e.target as Element | null)?.closest?.("input[data-task-line]");
        if (box) {
          // The text changes and the preview renders it again; the box is not toggled by itself
          // meanwhile.
          e.preventDefault();
          latest.current.onToggleTask?.(Number((box as HTMLElement).dataset.taskLine));
          return;
        }
        const a = (e.target as Element | null)?.closest?.("a");
        if (!a) return;
        if (a.dataset.item !== undefined) {
          latest.current.items?.open(a.dataset.item);
          return;
        }
        const target = classifyLink(latest.current.path, a.getAttribute("href") ?? "");
        switch (target.kind) {
          case "external":
            if (namesOtherSite(a.textContent, target.url)) asks.current?.(target.url);
            else openExternal(latest.current.openUrl, latest.current.notify, target.url);
            return;
          case "anchor":
            focusHeading(root, target.id);
            return;
          case "file":
            latest.current.openDocument(target.path, target.anchor);
            return;
          case "blocked":
            latest.current.notify(`Could not follow the link: ${target.reason}`);
            return;
        }
      },
    });
    const body = mounted.body;
    showTargets(body, latest.current.path);
    const items = latest.current.items;
    const link = () => items && linkItems(body, items);
    link();
    // The lists may come after the document.
    const unlink = items?.subscribe(link);
    const noStops = scrollStops(body);

    const urls: string[] = [];
    let live = true;
    // Each path is read once and shared; past the limits the images become notes.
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
        if (isSvg(path) && isHeavySvg(new TextDecoder().decode(bytes))) {
          note(imgs, `[image not shown: it may take long to draw: ${shownPath(path)}]`);
        } else if (bytesShown + bytes.byteLength > IMAGE_MAX_BYTES) {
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

    return () => {
      live = false;
      unlink?.();
      noStops();
      mounted.dispose();
      for (const url of urls) URL.revokeObjectURL(url);
    };
  }, [rendered]);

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
          Large file ({fileSize(props.text.length)}){" "}
          <Button onClick={() => setRenderLarge(true)}>Show preview</Button>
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
          data-view-place="keys"
          role="document"
          aria-label={`Preview of ${props.title}`}
          tabIndex={props.compact ? undefined : 0}
          onScroll={onHostScroll}
        />
      </div>
      {question.dialog}
    </div>
  );
}

// Decision text rendered inert (REQ-DEC-17, AC-M7-07, D-183): the Markdown fields of a decision (context, option
// descriptions, rationales, notes, a markdown preview) and code previews go through the preview's renderer
// (markdown/render.ts: markdown-it with raw HTML off, then the DOMPurify allowlist) into a shadow root with the
// preview's styles, as the compact comment previews do (D-101). There is no document path, so no project image or
// relative link resolves: images show as text (a remote one with its URL, never requested), and a click on a link
// never navigates — http(s) and mailto links are handed to `onExternalLink` (which asks before opening), anything else
// only says why it is not followed. Project files are linked through the decision's `context.files`, not its text.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  highlightFence,
  renderMarkdown,
  sanitizeHtml,
  settled,
  type Rendered,
} from "../markdown/render";
import { PREVIEW_CSS } from "../markdown/previewStyle";
import { markHiddenInHtml } from "../specialChars";

const EXTERNAL = /^(https?:\/\/|mailto:)/i;

/** Extra rules for decision text inside the shadow root. */
const DECISION_CSS = `
.md.md--decision { color: var(--decision-text, var(--text)); }
.md--decision.md--code pre.md-code { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.md--decision.md--code { padding: 0; background: transparent; }
`;

export interface DecisionMarkdownProps {
  /** Markdown; or `code` for a code preview (highlighted, never run). */
  text?: string;
  code?: { content: string; language?: string };
  /** The accessible name of the block (a preview: "Preview of JSON"). */
  label?: string;
  /** An http(s) or mailto link was clicked: ask, then open (the caller's confirmation). */
  onExternalLink?(url: string): void;
  /** Says why a link is not followed. */
  notify?(text: string): void;
  /** What `notify` says for a link that is not followed (default: a decision's words; a task says its own). */
  unfollowed?: string;
  className?: string;
}

/** The HTML of a code preview: the editor's highlighting classes, everything escaped, then sanitized again. */
export function codeHtml(
  content: string,
  language?: string,
  pending?: (loading: Promise<unknown>) => void,
): string {
  const lang = language ?? "";
  // Hidden and bidirectional characters as badges, as in rendered Markdown (SEC-16).
  return markHiddenInHtml(
    sanitizeHtml(
      `<pre class="md-code"><code>${highlightFence(content, lang, pending)}</code></pre>`,
    ),
  );
}

/** A code preview with `pending` set while its grammar is still loading (T-INV-62). */
function codeRendered(content: string, language?: string): Rendered {
  const loading: Promise<unknown>[] = [];
  const html = codeHtml(content, language, (p) => loading.push(p));
  return {
    html,
    headings: [],
    mermaid: [],
    ...(loading.length > 0 && { pending: settled(loading) }),
  };
}

export function DecisionMarkdown({
  text,
  code,
  label,
  onExternalLink,
  notify,
  unfollowed,
  className,
}: DecisionMarkdownProps) {
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef({ onExternalLink, notify, unfollowed });
  latest.current = { onExternalLink, notify, unfollowed };
  // Bumped when a grammar loaded on first use has arrived (T-INV-62): rendered again, highlighted.
  const [grammars, setGrammars] = useState(0);
  const rendered = useMemo(
    () =>
      code
        ? codeRendered(code.content, code.language)
        : // A repository can ship decision files: their `mermaid` fences show as code (SEC-02).
          renderMarkdown(text ?? "", null, { diagrams: false }),
    // `grammars` is not read: a change only asks for the render again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [text, code, grammars],
  );
  useEffect(() => {
    if (!rendered.pending) return;
    let live = true;
    void rendered.pending.then(() => live && setGrammars((n) => n + 1));
    return () => {
      live = false;
    };
  }, [rendered]);

  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const root = el.shadowRoot ?? el.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = PREVIEW_CSS + DECISION_CSS;
    const body = document.createElement("article");
    body.className = code ? "md md--compact md--decision md--code" : "md md--compact md--decision";
    // Sanitized by render.ts.
    body.innerHTML = rendered.html;
    root.replaceChildren(style, body);
    const onClick = (e: Event) => {
      const a = (e.target as Element | null)?.closest?.("a");
      if (!a) return;
      e.preventDefault(); // never navigates
      const href = (a.getAttribute("href") ?? "").trim();
      if (EXTERNAL.test(href) && latest.current.onExternalLink) {
        latest.current.onExternalLink(href);
        return;
      }
      latest.current.notify?.(
        latest.current.unfollowed ??
          (href.startsWith("#") || href === ""
            ? "Links inside a decision's text are not followed."
            : "Links inside a decision's text are not followed. The files Claude points to are listed under Files."),
      );
    };
    // WebKit's own menu on a link would offer "Open Link" past the question.
    const onContextMenu = (e: Event) => {
      if ((e.target as Element | null)?.closest?.("a, img")) e.preventDefault();
    };
    root.addEventListener("click", onClick);
    root.addEventListener("contextmenu", onContextMenu);
    return () => {
      root.removeEventListener("click", onClick);
      root.removeEventListener("contextmenu", onContextMenu);
    };
  }, [rendered, code]);

  return (
    <div
      ref={host}
      className={`decision__md${code ? " decision__md--code" : ""}${className ? ` ${className}` : ""}`}
      role={label ? "group" : undefined}
      aria-label={label}
    />
  );
}

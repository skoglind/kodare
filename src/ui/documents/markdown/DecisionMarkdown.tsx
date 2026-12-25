// Decision text is rendered inert: no project image or relative link resolves, and a click on a
// link never navigates; http(s) and mailto links go to `onExternalLink`, which asks first.
import { useLayoutEffect, useRef } from "react";
import { highlightFence, renderMarkdown, sanitizeHtml, settled, type Rendered } from "./render";
import { isExternalUrl } from "../../../state/links";
import { PREVIEW_CSS } from "./previewStyle";
import { mountHtml, useRendered } from "./shadowHtml";
import { markHiddenInHtml } from "../specialChars";
import { linkItems } from "./linkItems";
import { showTargets } from "./linkTargets";
import type { ItemLinks } from "../../common/ItemLink";

const DECISION_CSS = `
.md.md--decision { color: var(--decision-text, var(--text)); }
.md--decision.md--code pre.md-code { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.md--decision.md--code { padding: 0; background: transparent; }
.md--decision ul:has(> li.task-list-item) { padding-left: 0; }
.md--decision li.task-list-item { position: relative; padding-left: 24px; margin: 4px 0; }
.md--decision li.task-list-item input { position: absolute; left: 0; top: 0.2em; margin: 0; }
`;

interface DecisionMarkdownProps {
  text?: string;
  code?: { content: string; language?: string };
  label?: string;
  onExternalLink?(url: string): void;
  notify?(text: string): void;
  unfollowed?: string;
  className?: string;
  /** Tasks, decisions and commits named in the text become links. */
  items?: ItemLinks;
  /** `line` is 0-based. Without it the checkboxes are read-only. */
  onToggleTask?(line: number): void;
}

/** Everything escaped by the highlighter, then sanitized again. */
function codeHtml(
  content: string,
  language?: string,
  pending?: (loading: Promise<unknown>) => void,
): string {
  const lang = language ?? "";
  return markHiddenInHtml(
    sanitizeHtml(
      `<pre class="md-code"><code>${highlightFence(content, lang, pending)}</code></pre>`,
    ),
  );
}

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
  items,
  onToggleTask,
}: DecisionMarkdownProps) {
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef({ onExternalLink, notify, unfollowed, items, onToggleTask });
  latest.current = { onExternalLink, notify, unfollowed, items, onToggleTask };
  const tasks = onToggleTask !== undefined;
  const linked = items !== undefined;
  const rendered = useRendered(
    () =>
      code
        ? codeRendered(code.content, code.language)
        : // A repository can ship decision files: their `mermaid` fences show as code.
          renderMarkdown(text ?? "", null, { diagrams: false, tasks }),
    [text, code, tasks],
  );

  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const mounted = mountHtml(el, {
      css: PREVIEW_CSS + DECISION_CSS,
      className: code ? "md md--compact md--decision md--code" : "md md--compact md--decision",
      html: rendered.html,
      onClick(e) {
        const target = e.target as HTMLElement | null;
        const line = target?.dataset?.taskLine;
        if (line !== undefined) {
          // The box shows what the file says, once it is written.
          e.preventDefault();
          latest.current.onToggleTask?.(Number(line));
          return;
        }
        const a = target?.closest?.("a");
        if (!a) return;
        if (a.dataset.item !== undefined) {
          latest.current.items?.open(a.dataset.item);
          return;
        }
        const href = (a.getAttribute("href") ?? "").trim();
        if (isExternalUrl(href) && latest.current.onExternalLink) {
          latest.current.onExternalLink(href);
          return;
        }
        latest.current.notify?.(
          latest.current.unfollowed ??
            (href.startsWith("#") || href === ""
              ? "Links in the text are not followed"
              : "Links in the text are not followed: see Files"),
        );
      },
    });
    showTargets(mounted.body, null);
    if (linked && latest.current.items) linkItems(mounted.body, latest.current.items);
    return mounted.dispose;
  }, [rendered, code, linked]);

  return (
    <div
      ref={host}
      className={`decision__md${code ? " decision__md--code" : ""}${className ? ` ${className}` : ""}`}
      role={label ? "group" : undefined}
      aria-label={label}
    />
  );
}

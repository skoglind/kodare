// WebKitGTK (2.54) tells a screen reader nothing when a live region changes; of a field in one it
// tells the value that is set. So what the page's live regions say is also put in such a field, out
// of sight. Linux only: WebView2 and WKWebView tell the regions themselves.

const REGION = "[role='status'], [role='alert'], [aria-live]:not([aria-live='off'])";
/** Its output changes all the time. */
const TERMINAL = ".xterm";
const SILENT = "[aria-hidden='true'], [hidden], button, script, style";
const INLINE = new Set(["A", "B", "BDI", "CODE", "EM", "I", "KBD", "MARK", "SPAN", "STRONG"]);
/** What comes within it is one message: WebKit tells only the last value of several at once. */
const GATHER_MS = 150;
/** A field just moved is not in the accessibility tree yet. */
const MOVED_MS = 200;

function textOf(node: Node): string {
  if (node instanceof Text) return node.data;
  if (!(node instanceof Element) || node.matches(SILENT)) return "";
  const text = [...node.childNodes].map(textOf).join("");
  return INLINE.has(node.tagName) && !node.classList.contains("visually-hidden")
    ? text
    : ` ${text} `;
}

/** Read out with the control when it got the focus. */
const describesFocus = (part: Element): boolean =>
  (part.ownerDocument.activeElement?.getAttribute("aria-describedby") ?? "")
    .split(/\s+/)
    .some((id) => id !== "" && part.contains(part.ownerDocument.getElementById(id)));

/** The parts of the page that a change gives something new to say. */
function changed(records: MutationRecord[]): Set<Element> {
  const parts = new Set<Element>();
  for (const { target, addedNodes, type } of records) {
    const el = target instanceof Element ? target : target.parentElement;
    if (el?.closest(TERMINAL)) continue;
    const region = el?.closest(REGION);
    if (region) {
      const added = [...addedNodes];
      if (type === "characterData" || added.some((n) => n instanceof Text)) parts.add(region);
      else for (const n of added) if (n instanceof Element) parts.add(n);
      continue;
    }
    for (const n of addedNodes) {
      if (!(n instanceof Element)) continue;
      // A status that comes with a whole view is no news; one that comes alone is.
      if (n.matches(REGION)) parts.add(n);
      else for (const alert of n.querySelectorAll("[role='alert']")) parts.add(alert);
    }
  }
  return parts;
}

export function speakLiveRegions(doc: Document): () => void {
  const field = doc.createElement("input");
  field.className = "visually-hidden";
  field.readOnly = true;
  field.tabIndex = -1;
  field.dataset.liveSpeech = "";
  field.setAttribute("aria-live", "polite");
  doc.body.prepend(field);

  const waiting = new Set<Element>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const say = () => {
    // The rest of the page is not in the accessibility tree while a modal dialog is open.
    const host = [...doc.querySelectorAll("[aria-modal='true']")].at(-1) ?? doc.body;
    if (field.parentElement !== host) {
      // First: a field after a text makes WebKitGTK crash when the screen reader asks for the text's style.
      host.prepend(field);
      timer = setTimeout(say, MOVED_MS);
      return;
    }
    timer = undefined;
    const texts = new Set(
      [...waiting]
        .filter((part) => part.isConnected && !part.closest("[hidden]") && !describesFocus(part))
        .map((part) => textOf(part).replace(/\s+/g, " ").trim()),
    );
    waiting.clear();
    texts.delete("");
    if (texts.size === 0) return;
    const text = [...texts].map((t, n) =>
      n < texts.size - 1 && !/[.!?…:]$/.test(t) ? `${t}.` : t,
    );
    // Emptied first: the same words again are a change too.
    field.value = "";
    field.value = text.join(" ");
  };

  const observer = new MutationObserver((records) => {
    for (const part of changed(records)) waiting.add(part);
    if (waiting.size > 0) timer ??= setTimeout(say, GATHER_MS);
  });
  observer.observe(doc.body, { childList: true, characterData: true, subtree: true });
  return () => {
    observer.disconnect();
    clearTimeout(timer);
    field.remove();
  };
}

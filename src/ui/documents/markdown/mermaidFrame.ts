// Mermaid is a large parser of text that a stranger may have written, so it runs in a frame of its own: an opaque origin
// without Kodare's page, its commands or the network. Text goes in, and a picture comes back as text, which is
// nothing to trust either (`mermaid.ts` cleans it).
import mermaidUrl from "mermaid/dist/mermaid.min.js?url";
import { diagramsUrl } from "../../../state/platform";

/** For one drawing, and for a slow computer to read Mermaid's 3 MB first. */
const DRAW_MS = 30_000;
/** Then the frame goes, and Mermaid's memory with it. */
const IDLE_MS = 30_000;

export type MermaidTheme = "dark" | "default";

interface Frame {
  owner: unknown;
  element: HTMLIFrameElement;
  port: Promise<MessagePort>;
}

let frame: Frame | null = null;
let idle: ReturnType<typeof setTimeout> | undefined;
let frames = 0;

function open(owner: unknown): Frame {
  const element = document.createElement("iframe");
  element.className = "diagram-frame";
  element.title = "Drawing diagrams";
  element.setAttribute("sandbox", "allow-scripts");
  element.referrerPolicy = "no-referrer";
  element.setAttribute("aria-hidden", "true");
  element.tabIndex = -1;
  // Not `display: none`: Mermaid measures its texts. As large as the window, as some diagrams fill what there is.
  element.style.cssText =
    "position:fixed;inset:0;width:100%;height:100%;border:0;visibility:hidden;pointer-events:none;z-index:-1";
  element.src = diagramsUrl();
  const loaded = new Promise((resolve) => {
    element.addEventListener("load", resolve, { once: true });
  });
  document.body.append(element);
  // The frame may load nothing itself, so it is handed Mermaid.
  const script = fetch(mermaidUrl).then((response) => {
    if (!response.ok) throw new Error("Mermaid could not be read");
    return response.text();
  });
  const port = Promise.all([script, loaded]).then(([text]) => {
    const { port1, port2 } = new MessageChannel();
    // Its origin is opaque: there is none to name.
    element.contentWindow?.postMessage(text, "*", [port2]);
    return port1;
  });
  port.catch(() => {
    if (frame?.element === element) closeFrame();
  });
  frames += 1;
  return { owner, element, port };
}

export function closeFrame(): void {
  clearTimeout(idle);
  frame?.port.then(
    (port) => port.close(),
    () => undefined,
  );
  frame?.element.remove();
  frame = null;
}

function answer(port: MessagePort): Promise<string> {
  return new Promise((resolve, reject) => {
    port.onmessage = ({ data }: MessageEvent<{ svg?: unknown; error?: unknown }>) => {
      if (typeof data?.svg === "string") resolve(data.svg);
      else reject(new Error(typeof data?.error === "string" ? data.error : "no drawing came"));
    };
  });
}

/**
 * The SVG as Mermaid wrote it. One at a time. `owner`: whose diagrams these are; another's get a new frame, so one
 * document can do nothing to another's drawings.
 */
export async function drawInFrame(
  owner: unknown,
  theme: MermaidTheme,
  source: string,
): Promise<string> {
  clearTimeout(idle);
  if (frame?.owner !== owner) closeFrame();
  const { port } = (frame ??= open(owner));
  let late: ReturnType<typeof setTimeout> | undefined;
  const tooLong = new Promise<never>((_, reject) => {
    late = setTimeout(() => {
      closeFrame();
      reject(new Error("it took too long"));
    }, DRAW_MS);
  });
  const drawn = port.then((to) => {
    const svg = answer(to);
    to.postMessage({ theme, source, name: `kodare-mermaid-${frames}` });
    return svg;
  });
  try {
    return await Promise.race([drawn, tooLong]);
  } finally {
    clearTimeout(late);
    clearTimeout(idle);
    idle = setTimeout(closeFrame, IDLE_MS);
  }
}

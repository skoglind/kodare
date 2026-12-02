// PDF view (REQ-DOC-23, AC-M4-21, T-M4-14, D-061): pdf.js (pdfjs-dist, Apache-2.0), loaded only when a PDF is first
// shown, its worker bundled with the app (no CDN). Continuous pages; only those near the visible area are rendered
// (a canvas and a text layer for selection and copy); zoom fit-to-width / − / +; the page number follows the scroll.
// The bytes come from the backend like an image's (fs_read_image, the path guard, 50 MB). No search (D-061).
// Each document gets its own pdf.js worker (`workerSrc`), ended with it, so closing one PDF never disturbs another
// (F-T-M4-14-01). Zoom and position are kept per tab while Kodare runs (F-T-M4-14-03); the position is also the tab's
// saved place (its `scrollTop`: page index + fraction), so it comes back after a restart or a reopen (T-INV-67,
// DOC-25). The page number is a field: Enter goes to the page. While the pages have the focus `+` / `-` zoom and `0`
// fits the width, as Ctrl+wheel zooms (zoom.ts).
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type * as Pdfjs from "pdfjs-dist";
import { toIpcError } from "../../ipc/errors";
import { scrollReporter } from "./scrollReporter";
import { tabView } from "./viewState";
import { stepZoom, useCtrlWheelZoom, zoomKeyOf, ZOOM_MAX, ZOOM_MIN } from "./zoom";

type Lib = typeof Pdfjs;
let lib: Promise<Lib> | null = null;

/** pdf.js, once; its worker script is the bundled one. */
function loadPdfjs(): Promise<Lib> {
  lib ??= import("pdfjs-dist").then((pdfjs) => {
    pdfjs.GlobalWorkerOptions.workerSrc = new URL(
      "pdfjs-dist/build/pdf.worker.min.mjs",
      import.meta.url,
    ).href;
    return pdfjs;
  });
  return lib;
}

/** A canvas never holds more pixels than this (16 M: 64 MB); beyond it the page is drawn coarser (F-T-M4-14-04). */
const MAX_CANVAS_PIXELS = 16 * 1024 * 1024;
/** Pages within this distance of the visible area are rendered. */
const RENDER_MARGIN = "800px 0px";
const PAGE_GAP = 12;
/** A width change (panel resize) re-fits the pages only after it settles (F-T-M4-14-09). */
const RESIZE_SETTLE_MS = 150;

interface PageSize {
  width: number;
  height: number;
}
const NO_PAGES: PageSize[] = [];

type Loaded =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; doc: Pdfjs.PDFDocumentProxy; sizes: PageSize[] };

/** The top of page `i` (0-based) at `scale`. */
const topOf = (sizes: PageSize[], scale: number, i: number) => {
  let top = PAGE_GAP;
  for (let k = 0; k < i && k < sizes.length; k++) top += sizes[k]!.height * scale + PAGE_GAP;
  return top;
};

/** The page position (index + fraction into it) at scroll offset `y`. */
function positionAt(sizes: PageSize[], scale: number, y: number): number {
  let top = PAGE_GAP;
  for (let i = 0; i < sizes.length; i++) {
    const h = sizes[i]!.height * scale;
    if (y < top + h + PAGE_GAP) return i + Math.min(1, Math.max(0, (y - top) / h));
    top += h + PAGE_GAP;
  }
  return Math.max(0, sizes.length - 1);
}

export function PdfView({
  projectId,
  tabKey,
  path,
  title,
  version,
  readBytes,
  openExternal,
  savedAt = 0,
  onPlace,
}: {
  projectId: string;
  /** The tab's editor key: its zoom and position are kept per tab (viewState.ts). */
  tabKey: string;
  path: string;
  title: string;
  /** Changes when the file on disk changed: it is read again (F-T-M4-14-02). */
  version: unknown;
  /** The file's bytes (fs_read_image). */
  readBytes(id: string, path: string): Promise<ArrayBuffer>;
  openExternal(): void;
  /** The tab's saved place (page index + fraction; its `scrollTop`), shown when this session kept none. */
  savedAt?: number;
  /** The place, reported a moment after scrolling stops (scrollReporter.ts), for the tab to save. */
  onPlace?(at: number): void;
}) {
  const place = tabView(projectId, tabKey);
  const [loaded, setLoaded] = useState<Loaded>({ status: "loading" });
  /** Null: fit the width. */
  const [zoom, setZoom] = useState<number | null>(() => place.pdf?.zoom ?? null);
  const [width, setWidth] = useState(0);
  const [page, setPage] = useState(1);
  /** The page field while the user types in it; null: it shows the current page. */
  const [pageText, setPageText] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  /** The position to show after the next layout (restored, or kept across a zoom). */
  const pendingAt = useRef<number | null>(
    place.pdf?.at ?? (Number.isFinite(savedAt) && savedAt > 0 ? savedAt : null),
  );
  /** A page just gone to: the page number says it, though a short last page may leave another in the middle. */
  const jumpedTo = useRef<number | null>(null);
  const latestOnPlace = useRef(onPlace);
  latestOnPlace.current = onPlace;
  const reporter = useMemo(
    () =>
      scrollReporter(
        () => place.pdf?.at ?? null,
        (at) => latestOnPlace.current?.(at),
        savedAt,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [place],
  );
  useEffect(() => () => reporter.dispose(), [reporter]);

  useEffect(() => {
    let live = true;
    let task: Pdfjs.PDFDocumentLoadingTask | null = null;
    setLoaded({ status: "loading" });
    Promise.all([loadPdfjs(), readBytes(projectId, path)])
      .then(async ([pdfjs, bytes]) => {
        if (!live) return;
        task = pdfjs.getDocument({ data: new Uint8Array(bytes) });
        const doc = await task.promise;
        const sizes = await Promise.all(
          Array.from({ length: doc.numPages }, (_, i) =>
            doc.getPage(i + 1).then((p) => {
              const vp = p.getViewport({ scale: 1 });
              return { width: vp.width, height: vp.height };
            }),
          ),
        );
        if (live) setLoaded({ status: "ready", doc, sizes });
      })
      .catch((e: unknown) => {
        if (!live) return;
        const name = (e as { name?: string })?.name;
        setLoaded({
          status: "error",
          message:
            name === "PasswordException"
              ? "it is protected with a password"
              : name === "InvalidPDFException"
                ? "it is not a valid PDF (damaged or incomplete)"
                : toIpcError(e).message,
        });
      });
    return () => {
      live = false;
      // Also a failed or abandoned load: its worker ends with it (F-T-M4-14-08).
      void task?.destroy();
    };
  }, [projectId, path, readBytes, version]);

  // The available width, for fit-to-width; a resize applies once it settles.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(() => setWidth(el.clientWidth), RESIZE_SETTLE_MS);
    });
    observer.observe(el);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [loaded.status]);

  const sizes = loaded.status === "ready" ? loaded.sizes : NO_PAGES;
  const widest = sizes.reduce((w, s) => Math.max(w, s.width), 0) || 1;
  const fit =
    width > 0 ? Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, (width - 2 * PAGE_GAP) / widest)) : 1;
  const scale = zoom ?? fit;

  // The page number: the page whose box holds the middle of the visible area; the position is remembered.
  const onScroll = useCallback(() => {
    const el = scroller.current;
    if (!el || sizes.length === 0) return;
    const middle = positionAt(sizes, scale, el.scrollTop + el.clientHeight / 2);
    const jumped = jumpedTo.current;
    jumpedTo.current = null;
    setPage(jumped ?? Math.min(sizes.length, Math.floor(middle) + 1));
    place.pdf = { zoom, at: positionAt(sizes, scale, el.scrollTop) };
  }, [sizes, scale, place, zoom]);

  // After a zoom, a resize or a (re)load: back to the same place in the document (F-T-M4-14-07) — the restored one,
  // or the one shown before the scale changed (its scroll offset is the old scale's).
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || sizes.length === 0) return;
    const at = pendingAt.current ?? place.pdf?.at ?? null;
    if (at !== null) {
      const i = Math.min(Math.floor(at), sizes.length - 1);
      el.scrollTop = topOf(sizes, scale, i) + Math.min(1, at - i) * sizes[i]!.height * scale;
      pendingAt.current = null;
    }
    onScroll();
  }, [sizes, scale]); // eslint-disable-line react-hooks/exhaustive-deps

  const changeZoom = (next: number | null) => {
    const el = scroller.current;
    if (el && sizes.length > 0) pendingAt.current = positionAt(sizes, scale, el.scrollTop);
    setZoom(next);
    place.pdf = { zoom: next, at: pendingAt.current ?? 0 };
  };
  const step = (direction: 1 | -1) => changeZoom(stepZoom(scale, direction));
  useCtrlWheelZoom(scroller, step, sizes.length > 0);

  /** Shows page `n` (1-based, clamped) from its top. */
  const goToPage = (n: number) => {
    const el = scroller.current;
    if (!el || sizes.length === 0 || !Number.isFinite(n)) return;
    const target = Math.min(sizes.length, Math.max(1, Math.round(n)));
    const top = topOf(sizes, scale, target - 1);
    setPage(target);
    if (Math.abs(el.scrollTop - top) >= 1) {
      jumpedTo.current = target;
      el.scrollTop = top;
    }
    place.pdf = { zoom, at: positionAt(sizes, scale, el.scrollTop) };
    reporter.onScroll();
  };

  return (
    <div className="documents__pdf">
      <div className="documents__pdf-bar" role="toolbar" aria-label="PDF">
        {loaded.status === "ready" && (
          <span className="documents__pdf-page">
            <label>
              Page{" "}
              <input
                className="documents__pdf-page-field"
                type="text"
                inputMode="numeric"
                size={Math.max(2, String(loaded.doc.numPages).length)}
                value={pageText ?? String(page)}
                // The field: the page shown, or what is typed; Enter goes there, Escape gives up.
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => setPageText(e.currentTarget.value)}
                onBlur={() => setPageText(null)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    const n = Number.parseInt((pageText ?? "").trim(), 10);
                    if (Number.isFinite(n)) goToPage(n);
                    setPageText(null);
                  } else if (e.key === "Escape" && pageText !== null) {
                    e.preventDefault();
                    e.stopPropagation();
                    setPageText(null);
                  }
                }}
              />
            </label>{" "}
            of {loaded.doc.numPages}
          </span>
        )}
        <button type="button" onClick={() => step(-1)} aria-label="Zoom out">
          −
        </button>
        <span className="documents__pdf-zoom">{Math.round(scale * 100)}%</span>
        <button type="button" onClick={() => step(1)} aria-label="Zoom in">
          +
        </button>
        <button type="button" aria-pressed={zoom === null} onClick={() => changeZoom(null)}>
          Fit width
        </button>
        <button type="button" onClick={openExternal}>
          Open in browser
        </button>
      </div>
      <div
        ref={scroller}
        className="documents__pdf-pages"
        tabIndex={0}
        aria-label={`Pages of ${title}`}
        onScroll={() => {
          onScroll();
          reporter.onScroll();
        }}
        onKeyDown={(e) => {
          const key = zoomKeyOf(e);
          if (key === null || sizes.length === 0) return;
          e.preventDefault();
          if (key === "fit") changeZoom(null);
          else step(key);
        }}
      >
        {loaded.status === "loading" && <p className="documents__note">Loading {title}…</p>}
        {loaded.status === "error" && (
          <p className="documents__note" role="alert">
            {title} cannot be shown: {loaded.message}.
          </p>
        )}
        {loaded.status === "ready" &&
          sizes.map((size, i) => (
            <PdfPage
              key={i}
              doc={loaded.doc}
              number={i + 1}
              size={size}
              scale={scale}
              root={scroller}
            />
          ))}
      </div>
    </div>
  );
}

/** The device pixel ratio, updated when the screen scale changes (F-T-M4-14-09). */
function useDevicePixelRatio(): number {
  const [ratio, setRatio] = useState(() => window.devicePixelRatio || 1);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia(`(resolution: ${ratio}dppx)`);
    const changed = () => setRatio(window.devicePixelRatio || 1);
    query.addEventListener?.("change", changed);
    return () => query.removeEventListener?.("change", changed);
  }, [ratio]);
  return ratio;
}

/** One page: a placeholder of its size, rendered (canvas + text layer) while it is near the visible area. */
function PdfPage({
  doc,
  number,
  size,
  scale,
  root,
}: {
  doc: Pdfjs.PDFDocumentProxy;
  number: number;
  size: PageSize;
  scale: number;
  root: React.RefObject<HTMLDivElement | null>;
}) {
  const box = useRef<HTMLDivElement>(null);
  /** Where pdf.js draws (outside React's children). */
  const host = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [failed, setFailed] = useState(false);
  const deviceRatio = useDevicePixelRatio();
  useEffect(() => {
    const el = box.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => setNear(entries[0]!.isIntersecting), {
      root: root.current,
      rootMargin: RENDER_MARGIN,
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [root]);

  useEffect(() => {
    const el = host.current;
    if (!near || !el) return;
    let cancelled = false;
    let task: Pdfjs.RenderTask | null = null;
    let text: { cancel(): void } | null = null;
    let page: Pdfjs.PDFPageProxy | null = null;
    setFailed(false);
    (async () => {
      const pdfjs = await loadPdfjs();
      page = await doc.getPage(number);
      if (cancelled) return;
      const viewport = page.getViewport({ scale });
      // Sharp on HiDPI screens, but never a canvas larger than MAX_CANVAS_PIXELS.
      const area = viewport.width * viewport.height;
      const ratio = Math.min(deviceRatio, Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, area)));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.floor(viewport.width * ratio));
      canvas.height = Math.max(1, Math.floor(viewport.height * ratio));
      canvas.className = "documents__pdf-canvas";
      const layer = document.createElement("div");
      layer.className = "documents__pdf-text";
      layer.style.setProperty("--total-scale-factor", String(viewport.scale));
      el.replaceChildren(canvas, layer);
      task = page.render({
        canvas,
        viewport,
        transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
      });
      const textLayer = new pdfjs.TextLayer({
        textContentSource: page.streamTextContent(),
        container: layer,
        viewport,
      });
      text = textLayer;
      await Promise.all([task.promise, textLayer.render()]);
    })().catch((e: unknown) => {
      // A cancelled render (scrolled away, zoomed, the document closed) is no failure.
      if (!cancelled && (e as { name?: string })?.name !== "RenderingCancelledException")
        setFailed(true);
    });
    return () => {
      cancelled = true;
      task?.cancel();
      text?.cancel();
      page?.cleanup();
      el.replaceChildren();
    };
  }, [near, doc, number, scale, deviceRatio]);

  return (
    <div
      ref={box}
      className="documents__pdf-sheet"
      data-page={number}
      style={{ width: `${size.width * scale}px`, height: `${size.height * scale}px` }}
    >
      <div ref={host} className="documents__pdf-host" />
      {failed && (
        <p className="documents__note" role="alert">
          Page {number} could not be drawn.
        </p>
      )}
    </div>
  );
}

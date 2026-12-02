// The image view (REQ-DOC-10, T-INV-67, DOC-24): the file's bytes through a `blob:` URL (CSP `img-src blob:`), on a
// checkerboard so transparency shows. The document's bar names the pixel and file size and zooms: Fit (the whole image
// in the panel, never enlarged; the default), 100 %, − / +; while the image area has the focus the arrow and page keys
// scroll it, `+` / `-` zoom and `0` fits, and Ctrl+wheel zooms (zoom.ts). The zoom is kept per tab while Kodare runs
// (viewState.ts). An image without a size of its own (an SVG without width / height) is drawn to the panel's width and
// cannot be zoomed.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { toIpcError } from "../../ipc/errors";
import { tabView } from "./viewState";
import { stepZoom, useCtrlWheelZoom, zoomKeyOf } from "./zoom";

/** The scroll area's padding on each side, in px: `.documents__image` in shell.css. */
const PADDING = 12;
/** From this scale on, pixels are drawn as squares (an icon zoomed in), not smoothed. */
const PIXELATED_FROM = 2;

export interface ImageViewProps {
  projectId: string;
  /** The tab's editor key: its zoom is kept per tab (viewState.ts). */
  tabKey: string;
  path: string;
  title: string;
  mime: string;
  /** The file's size, as shown ("12 KB"). */
  fileSize: string;
  /** Changes when the file is read again (reloaded from disk). */
  version: unknown;
  /** The file's bytes (fs_read_image); a stable function, or the image is read again. */
  readBytes(projectId: string, path: string): Promise<ArrayBuffer>;
  /** The document's mode buttons (an SVG's Image / Edit / Diff), first in the bar. */
  modes?: ReactNode;
}

export function ImageView({
  projectId,
  tabKey,
  path,
  title,
  mime,
  fileSize,
  version,
  readBytes,
  modes,
}: ImageViewProps) {
  const place = tabView(projectId, tabKey);
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The image's own size in pixels once it is decoded; null before, or when it has none. */
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  /** Null: fit the panel. */
  const [zoom, setZoomState] = useState<number | null>(() => place.imageZoom ?? null);
  const [room, setRoom] = useState({ width: 0, height: 0 });
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let created: string | null = null;
    let live = true;
    setError(null);
    readBytes(projectId, path).then(
      (bytes) => {
        if (!live) return;
        created = URL.createObjectURL(new Blob([bytes], { type: mime }));
        setUrl(created);
      },
      (e: unknown) => live && setError(toIpcError(e).message),
    );
    return () => {
      live = false;
      if (created) URL.revokeObjectURL(created);
    };
    // A new content object (reloaded from disk, T-M4-04) reads the image again.
  }, [projectId, path, mime, readBytes, version]);

  // The room for the image, for Fit.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () =>
      setRoom({
        width: Math.max(0, el.clientWidth - 2 * PADDING),
        height: Math.max(0, el.clientHeight - 2 * PADDING),
      });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [error]);

  const fit =
    natural && room.width > 0 && room.height > 0
      ? Math.min(1, room.width / natural.width, room.height / natural.height)
      : 1;
  const scale = zoom ?? fit;
  const setZoom = (next: number | null) => {
    place.imageZoom = next ?? undefined;
    setZoomState(next);
  };
  const step = (direction: 1 | -1) => setZoom(stepZoom(scale, direction));
  useCtrlWheelZoom(scroller, step, natural !== null);

  if (error)
    return (
      <p className="documents__note" role="alert">
        Could not show the image: {error}
      </p>
    );
  return (
    <div className="documents__image-view">
      <div className="documents__bar">
        {modes}
        <div className="documents__options" role="group" aria-label="Image">
          <span className="documents__image-size">
            {natural ? `${natural.width} × ${natural.height} px · ` : ""}
            {fileSize}
          </span>
          <button type="button" aria-label="Zoom out" disabled={!natural} onClick={() => step(-1)}>
            −
          </button>
          <span className="documents__image-zoom">
            {natural ? `${Math.round(scale * 100)}%` : "—"}
          </span>
          <button type="button" aria-label="Zoom in" disabled={!natural} onClick={() => step(1)}>
            +
          </button>
          <button
            type="button"
            aria-pressed={zoom === null}
            disabled={!natural}
            title="The whole image in the panel"
            onClick={() => setZoom(null)}
          >
            Fit
          </button>
          <button
            type="button"
            aria-pressed={zoom === 1}
            disabled={!natural}
            title="One image pixel to one screen pixel"
            onClick={() => setZoom(1)}
          >
            100%
          </button>
        </div>
      </div>
      <div
        ref={scroller}
        className="documents__image"
        role="region"
        aria-label={`Image of ${title}`}
        tabIndex={0}
        onKeyDown={(e) => {
          const key = zoomKeyOf(e);
          if (key === null || !natural) return;
          e.preventDefault();
          if (key === "fit") setZoom(null);
          else step(key);
        }}
      >
        {url && (
          <img
            src={url}
            alt={title}
            draggable={false}
            className={
              natural === null
                ? "documents__image-unsized"
                : scale >= PIXELATED_FROM
                  ? "documents__image-pixels"
                  : undefined
            }
            style={
              natural
                ? { width: `${natural.width * scale}px`, height: `${natural.height * scale}px` }
                : undefined
            }
            onLoad={(e) => {
              const img = e.currentTarget;
              setNatural(
                img.naturalWidth > 0 && img.naturalHeight > 0
                  ? { width: img.naturalWidth, height: img.naturalHeight }
                  : null,
              );
            }}
          />
        )}
      </div>
    </div>
  );
}

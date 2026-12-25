// Bytes through a `blob:` URL (CSP `img-src blob:`). An SVG without width / height is drawn to the
// panel's width and cannot be zoomed.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "../common/Button";
import { toIpcError } from "../../ipc/errors";
import { isSvg } from "../../state/documents";
import { isHeavySvg } from "../../state/svg";
import { useTabPref } from "./useTabPref";
import { stepZoom, useCtrlWheelZoom, zoomKeyOf } from "./zoom";
import { ErrorLine } from "../common/loadStates";

/** px on each side: `.documents__image` in documents.css. */
const PADDING = 12;
/** From this scale on, pixels are drawn as squares, not smoothed. */
const PIXELATED_FROM = 2;

interface ImageViewProps {
  projectId: string;
  tabKey: string;
  path: string;
  title: string;
  mime: string;
  fileSize: string;
  /** Changes when the file is read again. */
  version: unknown;
  /** A stable function, or the image is read again. */
  readBytes(projectId: string, path: string): Promise<ArrayBuffer>;
  modes?: ReactNode;
  /** Under the bar. */
  review?: ReactNode;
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
  review,
}: ImageViewProps) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** What the user has asked to see though it is heavy. */
  const [asked, setAsked] = useState<{ path: string; version: unknown } | null>(null);
  const anyway = asked?.path === path && asked.version === version;
  const [heavy, setHeavy] = useState(false);
  const [decoded, setDecoded] = useState<{ width: number; height: number } | null>(null);
  /** Null before it is decoded, when it has no size of its own, or cannot be shown. */
  const natural = error === null ? decoded : null;
  /** Null: fit the panel. */
  const [zoomPref, setZoomPref] = useTabPref(projectId, tabKey, "imageZoom");
  const zoom = zoomPref ?? null;
  const [room, setRoom] = useState({ width: 0, height: 0 });
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let created: string | null = null;
    let live = true;
    readBytes(projectId, path).then(
      (bytes) => {
        if (!live) return;
        const stop = isSvg(path) && !anyway && isHeavySvg(new TextDecoder().decode(bytes));
        setHeavy(stop);
        if (!stop) created = URL.createObjectURL(new Blob([bytes], { type: mime }));
        setUrl(created);
        setError(null);
      },
      (e: unknown) => live && setError(toIpcError(e).message),
    );
    return () => {
      live = false;
      if (created) URL.revokeObjectURL(created);
    };
  }, [projectId, path, mime, readBytes, version, anyway]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () =>
      setRoom({
        width: Math.max(0, el.clientWidth - 2 * PADDING),
        height: Math.max(0, el.clientHeight - 2 * PADDING),
      });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const fit =
    natural && room.width > 0 && room.height > 0
      ? Math.min(1, room.width / natural.width, room.height / natural.height)
      : 1;
  const scale = zoom ?? fit;
  const setZoom = (next: number | null) => setZoomPref(next ?? undefined);
  const step = (direction: 1 | -1) => setZoom(stepZoom(scale, direction));
  useCtrlWheelZoom(scroller, step, natural !== null);

  return (
    <div className="documents__image-view">
      <div className="documents__modebar">
        {modes}
        <div className="documents__options" role="group" aria-label="Image">
          <span className="documents__image-size">
            {natural ? `${natural.width} × ${natural.height} px · ` : ""}
            {fileSize}
          </span>
          <Button kind="icon" aria-label="Zoom out" disabled={!natural} onClick={() => step(-1)}>
            −
          </Button>
          <span className="documents__image-zoom">
            {natural ? `${Math.round(scale * 100)}%` : "—"}
          </span>
          <Button kind="icon" aria-label="Zoom in" disabled={!natural} onClick={() => step(1)}>
            +
          </Button>
          <Button
            kind="quiet"
            aria-pressed={zoom === null}
            disabled={!natural}
            onClick={() => setZoom(null)}
          >
            Fit
          </Button>
          <Button
            kind="quiet"
            aria-pressed={zoom === 1}
            disabled={!natural}
            onClick={() => setZoom(1)}
          >
            100%
          </Button>
        </div>
      </div>
      {review}
      <div
        ref={scroller}
        className="documents__image"
        data-view-place="keys"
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
        {error !== null && (
          <ErrorLine className="documents__note">Could not show the image: {error}</ErrorLine>
        )}
        {heavy && error === null && (
          <p className="documents__note" role="status">
            This picture draws itself many times over. It may take long, and Kodare does not answer
            meanwhile.
            <Button onClick={() => setAsked({ path, version })}>Show it</Button>
          </p>
        )}
        {url && error === null && (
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
              setDecoded(
                img.naturalWidth > 0 && img.naturalHeight > 0
                  ? { width: img.naturalWidth, height: img.naturalHeight }
                  : null,
              );
            }}
            onError={() => setError("the file is damaged or not finished")}
          />
        )}
      </div>
    </div>
  );
}

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { toIpcError } from "../../ipc/errors";
import type { Picture, PictureList } from "../../ipc/types";
import type { NoticeLevel } from "../../state/notices";
import type { Source } from "../../state/sources";
import { absolutePath } from "../../state/explorerActions";
import { shownBaseName } from "../../state/wirePath";
import { stampText } from "../../text/stamp";
import { visible } from "../../text/visible";
import { BinIcon } from "../../ui/common/BinIcon";
import { Button } from "../../ui/common/Button";
import { ContextMenu, rowMenuEvents, useRowMenu, type MenuItem } from "../../ui/ContextMenu";
import { copyWithNotice } from "../../ui/notify";
import { previewRow } from "../../ui/selection";
import {
  defineWidget,
  WIDGET_INFO,
  type WidgetBodyProps,
  type WidgetDefinition,
} from "../../widgets/registry";
import { StateNote } from "../../widgets/StateNote";
import { expectComment } from "./pasted";
import { markAllSeen, newPictures, redraw } from "./seen";
import { keyText } from "../../state/shortcuts";
import { createThumbnails, shrinkInBrowser, type Thumbnail, type Thumbnails } from "./thumbnails";
import { ErrorLine } from "../../ui/common/loadStates";

const BATCH = 60;

export interface PicturesDeps {
  source(projectId: string): Source<PictureList> | null;
  read(projectId: string, path: string): Promise<ArrayBuffer>;
  keep(projectId: string, path: string, keep: boolean): Promise<void>;
  trash(projectId: string, path: string): Promise<void>;
  /** Saves the clipboard's picture; its path. */
  paste(projectId: string): Promise<string>;
  showInFileManager(projectId: string, path: string): Promise<void>;
  copy(text: string): Promise<void>;
  notify(text: string, level?: NoticeLevel): void;
  rootOf(projectId: string): string | null;
  thumbnails?: Thumbnails;
}

const VERDICTS = { approved: "✓ Approved", rejected: "✗ Rejected", sent: "→ Sent" } as const;

const NOT_SHOWN = { svg: "SVG", large: "Too large", broken: "Cannot be shown" } as const;

function Thumb({
  projectId,
  picture,
  thumbnails,
}: {
  projectId: string;
  picture: Picture;
  thumbnails: Thumbnails;
}) {
  const place = useRef<HTMLSpanElement>(null);
  const [thumbnail, setThumbnail] = useState<Thumbnail | null>(null);
  const { path, savedAt, size } = picture;
  useEffect(() => {
    const el = place.current;
    if (!el) return;
    let asked: AbortController | null = null;
    let gone = false;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.at(-1)?.isIntersecting) {
        asked?.abort();
        asked = null;
        return;
      }
      if (asked) return;
      const mine = (asked = new AbortController());
      thumbnails
        .load(projectId, { path, savedAt, size, kept: false, review: null }, mine.signal)
        .catch((): Thumbnail => ({ kind: "broken" }))
        .then((t) => {
          if (gone || !t) return;
          observer.disconnect();
          setThumbnail(t);
        });
    });
    observer.observe(el);
    return () => {
      gone = true;
      asked?.abort();
      observer.disconnect();
    };
  }, [projectId, path, savedAt, size, thumbnails]);
  return (
    <span className="pictures__thumb" ref={place}>
      {thumbnail?.kind === "shown" ? (
        <img
          src={thumbnail.url}
          alt=""
          draggable={false}
          onError={() => setThumbnail({ kind: "broken" })}
        />
      ) : (
        thumbnail && <span className="pictures__none">{NOT_SHOWN[thumbnail.kind]}</span>
      )}
    </span>
  );
}

/** The tile an arrow leads to; up and down go by where the tiles are. */
function tileForKey(key: string, tiles: readonly HTMLElement[], at: number): number | null {
  if (key === "ArrowRight") return Math.min(at + 1, tiles.length - 1);
  if (key === "ArrowLeft") return Math.max(at - 1, 0);
  if (key === "Home") return 0;
  if (key === "End") return tiles.length - 1;
  if (key !== "ArrowDown" && key !== "ArrowUp") return null;
  const step = key === "ArrowDown" ? 1 : -1;
  const from = tiles[at]!.getBoundingClientRect();
  let best: { i: number; top: number; off: number } | null = null;
  for (let i = at + step; tiles[i]; i += step) {
    const box = tiles[i]!.getBoundingClientRect();
    if (Math.abs(box.top - from.top) < 1) continue;
    if (best && Math.abs(box.top - best.top) >= 1) break;
    const off = Math.abs(box.left - from.left);
    if (!best || off < best.off) best = { i, top: box.top, off };
  }
  return best?.i ?? at;
}

function dayName(stamp: string, now: Date): string {
  const day = stamp.slice(0, 10);
  if (day === stampText(now.getTime()).slice(0, 10)) return "Today";
  const before = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  return day === stampText(before.getTime()).slice(0, 10) ? "Yesterday" : day;
}

export function picturesWidget(deps: PicturesDeps): WidgetDefinition {
  const thumbnails =
    deps.thumbnails ?? createThumbnails({ read: deps.read, shrink: shrinkInBrowser });

  const fail = (what: string) => (e: unknown) =>
    deps.notify(`Could not ${what}: ${toIpcError(e).message}`, "error");

  const pasting = new Set<string>();
  const paste = (projectId: string, openFile: (path: string) => void) => {
    if (pasting.has(projectId)) return;
    pasting.add(projectId);
    void deps
      .paste(projectId)
      .then((path) => {
        expectComment(projectId, path);
        deps.source(projectId)?.trigger();
        openFile(path);
      }, fail("paste"))
      .finally(() => pasting.delete(projectId));
  };

  function PicturesBody({ projectId, data, openFile }: WidgetBodyProps<PictureList>) {
    const { pictures, more, problem } = data;
    const [limit, setLimit] = useState(BATCH);
    const [current, setCurrent] = useState<string | null>(null);
    const box = useRef<HTMLDivElement>(null);
    /** Where the focus goes once the list has changed: its tile is gone, or not there yet. */
    const refocus = useRef<number | null>(null);
    const { menu, open, close } = useRowMenu<Picture>();
    const fresh = new Set(newPictures(projectId, pictures).map((p) => p.path));
    const shown = pictures.slice(0, limit);
    const at = Math.max(
      0,
      shown.findIndex((p) => p.path === current),
    );
    const days = useMemo(() => {
      const now = new Date();
      const groups: { day: string; tiles: { p: Picture; i: number; stamp: string }[] }[] = [];
      pictures.slice(0, limit).forEach((p, i) => {
        const stamp = stampText(p.savedAt);
        const day = dayName(stamp, now);
        const last = groups.at(-1);
        if (last?.day === day) last.tiles.push({ p, i, stamp });
        else groups.push({ day, tiles: [{ p, i, stamp }] });
      });
      return groups;
    }, [pictures, limit]);

    const tiles = () => [...(box.current?.querySelectorAll<HTMLElement>(".pictures__tile") ?? [])];
    useLayoutEffect(() => {
      const to = refocus.current;
      if (to === null) return;
      refocus.current = null;
      const all = tiles();
      all[Math.min(to, all.length - 1)]?.focus();
    }, [pictures, limit]);

    const refresh = () => deps.source(projectId)?.trigger();

    const toTrash = (p: Picture) => {
      const name = shownBaseName(p.path);
      void deps.trash(projectId, p.path).then(
        () => {
          const i = shown.findIndex((q) => q.path === p.path);
          const focused = document.activeElement;
          if (focused === document.body || box.current?.contains(focused)) refocus.current = i;
          deps.notify(`Moved ${name} to the trash`, "info");
        },
        fail(`move ${name} to the trash`),
      );
    };

    const menuOf = (p: Picture): MenuItem[] => {
      const name = shownBaseName(p.path);
      const root = deps.rootOf(projectId);
      return [
        { label: "Open", onSelect: () => openFile(p.path, { keep: true }) },
        ...(root === null
          ? []
          : [
              {
                label: "Copy path",
                onSelect: () => copyWithNotice(deps, absolutePath(root, p.path), "the path"),
              },
            ]),
        {
          label: "Show in file manager",
          onSelect: () =>
            void deps
              .showInFileManager(projectId, p.path)
              .catch(fail(`show ${name} in the file manager`)),
        },
        {
          label: "Keep",
          checked: p.kept,
          onSelect: () =>
            void deps
              .keep(projectId, p.path, !p.kept)
              .catch(fail(p.kept ? `unmark ${name}` : `keep ${name}`))
              .finally(refresh),
        },
        {
          label: "Move to trash",
          icon: "remove",
          onSelect: () => toTrash(p),
        },
      ];
    };

    const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, i: number, p: Picture) => {
      if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
      if (e.key === "Delete") {
        e.preventDefault();
        toTrash(p);
        return;
      }
      const all = tiles();
      const to = tileForKey(e.key, all, i);
      if (to === null) return;
      e.preventDefault();
      all[to]?.focus();
    };

    return (
      <div
        className="pictures"
        ref={box}
        onKeyDown={(e) => {
          if (e.key.toLowerCase() !== "v" || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey)
            return;
          e.preventDefault();
          if (!e.repeat) paste(projectId, openFile);
        }}
      >
        {problem && (
          <ErrorLine className="widget__note">{`None are removed: ${visible(problem)}`}</ErrorLine>
        )}
        {pictures.length === 0 && !problem && <StateNote text="No pictures yet" />}
        {fresh.size > 0 && (
          <Button
            onClick={() => {
              markAllSeen(projectId, pictures);
              const source = deps.source(projectId);
              if (source) redraw(source);
              tiles()[at]?.focus();
            }}
          >
            Mark all as seen
          </Button>
        )}
        {days.map(({ day, tiles: ofDay }) => (
          <section key={day} aria-label={day}>
            <h4 className="pictures__day">{day}</h4>
            <ul className="pictures__grid" aria-label={`Pictures, ${day}`}>
              {ofDay.map(({ p, i, stamp }) => (
                <li key={p.path} {...rowMenuEvents((x, y, back) => open(p, x, y, back))}>
                  <button
                    type="button"
                    className="pictures__tile"
                    tabIndex={i === at ? 0 : -1}
                    title={`${shownBaseName(p.path)}\n${stamp}`}
                    onFocus={() => setCurrent(p.path)}
                    onKeyDown={(e) => onKeyDown(e, i, p)}
                    {...previewRow((keep) => openFile(p.path, { keep }))}
                  >
                    <Thumb projectId={projectId} picture={p} thumbnails={thumbnails} />
                    <span className="pictures__name">{shownBaseName(p.path)}</span>
                    <span className="pictures__meta">
                      {fresh.has(p.path) && <span className="pictures__new">New</span>}
                      <span>{stamp.slice(11)}</span>
                      {p.kept && <span>Kept</span>}
                      {p.review && (
                        <span className={`pictures__verdict--${p.review.verdict}`}>
                          {VERDICTS[p.review.verdict]}
                        </span>
                      )}
                    </span>
                  </button>
                  {/* Beside the tile, which is the one Tab stop: there the key is Delete. */}
                  <button
                    type="button"
                    className="pictures__bin"
                    tabIndex={-1}
                    aria-label={`Move ${shownBaseName(p.path)} to the trash`}
                    title="Move to trash (Delete)"
                    onClick={() => toTrash(p)}
                  >
                    <BinIcon />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
        {pictures.length > limit ? (
          <Button
            onClick={() => {
              refocus.current = limit;
              setLimit(limit + BATCH);
            }}
          >
            Show more
          </Button>
        ) : (
          more > 0 && <StateNote text={`${more} older not listed`} />
        )}
        {menu && (
          <ContextMenu
            x={menu.x}
            y={menu.y}
            heading={shownBaseName(menu.item.path)}
            label={`Actions for ${shownBaseName(menu.item.path)}`}
            items={menuOf(menu.item)}
            back={menu.back}
            onClose={close}
          />
        )}
      </div>
    );
  }

  return defineWidget<PictureList>({
    id: "pictures",
    title: WIDGET_INFO.pictures.title,
    source: deps.source,
    count: (data, projectId) => newPictures(projectId, data.pictures).length,
    counted: "new",
    // Its own text says it, without a second one.
    isEmpty: () => false,
    emptyText: "",
    menu: ({ projectId, openFile }) => [
      {
        label: "Paste picture",
        hint: keyText("Mod+V"),
        onSelect: () => paste(projectId, openFile),
      },
    ],
    Body: PicturesBody,
  });
}

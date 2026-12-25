// Which pictures the user has not looked at. Kept over a restart in the project's view: everything up to a time, and
// single ones after it.
import type { Picture, PictureList } from "../../ipc/types";
import { isRecord, keep, readKept, type Check } from "../../state/keptView";
import type { Source } from "../../state/sources";

const KEY = "pictures.seen";
const MAX = 1_000;

interface Seen {
  /** In ms. */
  until: number;
  /** `<savedAt>:<path>`: a picture saved anew is new again. */
  also: readonly string[];
}

const NOTHING: Seen = { until: 0, also: [] };

const isSeenRecord: Check<Seen> = (v) =>
  isRecord(v) &&
  typeof v.until === "number" &&
  Number.isFinite(v.until) &&
  Array.isArray(v.also) &&
  v.also.length <= MAX &&
  v.also.every((x) => typeof x === "string")
    ? { until: v.until, also: v.also as string[] }
    : null;

const markOf = (p: Picture): string => `${p.savedAt}:${p.path}`;
const seenOf = (projectId: string): Seen => readKept(projectId, KEY, isSeenRecord) ?? NOTHING;

export function newPictures(projectId: string, pictures: readonly Picture[]): Picture[] {
  const { until, also } = seenOf(projectId);
  const marks = new Set(also);
  return pictures.filter((p) => p.savedAt > until && !marks.has(markOf(p)));
}

/** Returns whether one of them was new. */
function markSeen(projectId: string, list: readonly Picture[], paths: readonly string[]): boolean {
  const now = newPictures(projectId, list).filter((p) => paths.includes(p.path));
  if (now.length === 0) return false;
  const { until, also } = seenOf(projectId);
  // Those of pictures that are gone say nothing any more.
  const there = new Set(list.map(markOf));
  const marks = [...also.filter((m) => there.has(m)), ...now.map(markOf)];
  keep(projectId, KEY, { until, also: marks.slice(-MAX) });
  return true;
}

export function markAllSeen(
  projectId: string,
  list: readonly Picture[],
  now: number = Date.now(),
): void {
  // A file's time may be ahead of the clock: what is saved until then must still be new.
  const past = list.filter((p) => p.savedAt <= now);
  const ahead = list.filter((p) => p.savedAt > now);
  const until = Math.max(seenOf(projectId).until, 0, ...past.map((p) => p.savedAt));
  keep(projectId, KEY, { until, also: ahead.map(markOf).slice(0, MAX) });
}

/** The count and the marks are drawn from the source's data. */
export const redraw = (source: Source<PictureList>): void =>
  source.store.setState((s) => (s.data ? { data: { ...s.data } } : s));

/** `path`: of the file the user looks at. */
export function lookAt(projectId: string, source: Source<PictureList>, path: string | null): void {
  const list = source.store.getState().data?.pictures;
  if (path !== null && list && markSeen(projectId, list, [path])) redraw(source);
}

/** At the start, after the rest of it, then as long as Kodare is open. */
const FIRST_SWEEP_MS = 60_000;
const SWEEP_MS = 6 * 60 * 60_000;

/**
 * A picture that is open in Documents has been seen, also one saved anew meanwhile. Old ones are removed now and then;
 * the backend decides which, and logs a failure.
 */
export function followPictures(session: {
  id: string;
  source: Source<PictureList>;
  activeFiles: { add(listener: (path: string | null) => void): unknown };
  onDispose(cleanup: () => void): void;
  sweep(projectId: string): Promise<number>;
}): void {
  const { id, source } = session;
  let active: string | null = null;
  const look = () => lookAt(id, source, active);
  session.activeFiles.add((path) => {
    active = path;
    look();
  });
  session.onDispose(source.store.subscribe(look));
  let closed = false;
  let timer = setTimeout(function sweep() {
    session
      .sweep(id)
      .catch(() => undefined)
      .then(() => {
        if (!closed) timer = setTimeout(sweep, SWEEP_MS);
      });
  }, FIRST_SWEEP_MS);
  session.onDispose(() => {
    closed = true;
    clearTimeout(timer);
  });
}

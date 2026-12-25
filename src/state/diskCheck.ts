import type { Ipc } from "../ipc/commands";
import { reasonAbout, toIpcError } from "../ipc/errors";
import { ROOT_KINDS, type RootKind } from "../ipc/types";
import * as D from "./documents";
import { exactPath, isWithin } from "./wirePath";

/**
 * By uid: false when the file could not be read (the notice says why). A tab already being read is
 * not in it.
 */
export type Checked = ReadonlyMap<number, boolean>;

interface DiskCheckDeps {
  projectId: string;
  ipc: Pick<Ipc, "fsReadFile">;
  model(): D.DocumentsModel;
  apply(m: D.DocumentsModel): void;
  flush(key: string): void;
  notify(text: string): void;
}

interface DiskCheck {
  /** Absent `root`: the project. */
  check(paths: readonly string[], root?: RootKind): Promise<Checked>;
  /** A failure already said is said again. */
  recheck(ids?: readonly string[]): Promise<Checked>;
  /** The tab holds another version or file now: a check still running is about the old one. */
  invalidate(uid: number): void;
  applySync(uid: number, next: (m: D.DocumentsModel, id: string) => D.DocumentsModel): void;
  showReloaded(uid: number): void;
}

export function createDiskCheck({
  projectId,
  ipc,
  model,
  apply,
  flush,
  notify,
}: DiskCheckDeps): DiskCheck {
  // The newest check per tab wins.
  const checks = new Map<number, number>();
  let nextCheck = 1;
  // One read per tab at a time, and at most one more after it: a growing log is not read in full
  // for every 150 ms batch.
  const reading = new Set<number>();
  const readAgain = new Set<number>();
  // A file that stays unreadable is reported once.
  const checkFailures = new Map<number, string>();
  const RELOADED_MS = 2000;
  const reloadTimers = new Map<number, ReturnType<typeof setTimeout>>();
  const showReloaded = (uid: number) => {
    clearTimeout(reloadTimers.get(uid));
    reloadTimers.set(
      uid,
      setTimeout(() => {
        reloadTimers.delete(uid);
        const still = model().docs.find((d) => d.uid === uid);
        if (still) apply(D.reloadShown(model(), still.id));
      }, RELOADED_MS),
    );
  };
  const applySync = (uid: number, next: (m: D.DocumentsModel, id: string) => D.DocumentsModel) => {
    const now = model().docs.find((d) => d.uid === uid);
    if (!now) return;
    const before = now.sync.kind;
    apply(next(model(), now.id));
    const after = model().docs.find((d) => d.uid === uid);
    if (after?.sync.kind === "reloaded" && (before !== "reloaded" || after !== now))
      showReloaded(uid);
  };
  // A file that keeps growing (a log) is read twice within a second at most, a big one once.
  const BIG_FILE = 1024 * 1024;
  const WITHIN_MS = 1000;
  /** Per tab, when its last reads began. */
  const begun = new Map<number, number[]>();
  const waiting = new Set<number>();
  const pauseFor = (doc: D.Doc): number => {
    const most = (D.baselineOf(doc)?.size ?? 0) < BIG_FILE ? 2 : 1;
    const last = begun.get(doc.uid)?.slice(-most) ?? [];
    return last.length < most ? 0 : Math.max(0, last[0]! + WITHIN_MS - Date.now());
  };
  const readLater = (doc: D.Doc, ms: number): Promise<Checked> => {
    waiting.add(doc.uid);
    return new Promise((resolve) =>
      setTimeout(() => {
        waiting.delete(doc.uid);
        const now = model().docs.find((d) => d.uid === doc.uid);
        const read = now?.kind === "file" && now.path !== null;
        resolve(read ? checkDisk([now.path!], now.root) : new Map());
      }, ms),
    );
  };
  /** `asked`: the answer is waited for, so the file is read at once. */
  const checkDisk = (
    paths: readonly string[],
    root: RootKind = "project",
    asked = false,
  ): Promise<Checked> => {
    const reads: Promise<Checked>[] = [];
    for (const doc of model().docs) {
      if (doc.kind !== "file" || doc.path === null || doc.root !== root) continue;
      // A reported folder (moved away, deleted) covers the tabs inside it.
      if (!paths.some((p) => isWithin(doc.path!, p))) continue;
      if (doc.load.status !== "loaded") continue; // not read yet: it reads when shown
      if (reading.has(doc.uid)) {
        readAgain.add(doc.uid);
        continue;
      }
      if (!asked) {
        if (waiting.has(doc.uid)) continue;
        const pause = pauseFor(doc);
        if (pause > 0) {
          reads.push(readLater(doc, pause));
          continue;
        }
      }
      reading.add(doc.uid);
      begun.set(doc.uid, [...(begun.get(doc.uid) ?? []).slice(-1), Date.now()]);
      const check = nextCheck++;
      checks.set(doc.uid, check);
      // Renamed or switched between image and text meanwhile: the read is about something else.
      const current = () => {
        const now = model().docs.find((d) => d.uid === doc.uid);
        const same =
          now &&
          checks.get(doc.uid) === check &&
          now.path === doc.path &&
          D.readsAsText(now) === D.readsAsText(doc);
        return same ? now : undefined;
      };
      // The backend leaves the text off when the file is still that version.
      const known = D.baselineOf(doc)?.sha256 || undefined;
      const run = ipc
        .fsReadFile(
          projectId,
          doc.path,
          D.readsAsText(doc),
          doc.root === "project" ? undefined : doc.root,
          known,
        )
        .then(
          (content): Checked => {
            const now = current();
            if (!now) return new Map();
            if (
              known !== undefined &&
              content.kind === "text" &&
              content.baseline.sha256 === known &&
              D.baselineOf(now)?.sha256 !== known
            ) {
              // Answered without text for a version the tab no longer holds (a save came between):
              // ask again.
              readAgain.add(doc.uid);
              return new Map();
            }
            checkFailures.delete(doc.uid);
            // Keystrokes the view has not handed over yet become edits first.
            flush(D.editorKey(now));
            applySync(doc.uid, (m, id) => D.diskChanged(m, id, content));
            return new Map([[doc.uid, true]]);
          },
          (e: unknown): Checked => {
            const now = current();
            if (!now) return new Map();
            const err = toIpcError(e);
            if (err.kind === "NotFound" || err.kind === "NotADirectory") {
              checkFailures.delete(doc.uid);
              apply(D.diskDeleted(model(), now.id));
              return new Map([[doc.uid, true]]);
            }
            if (checkFailures.get(doc.uid) !== err.kind) {
              // The tab keeps what it shows, and says so.
              checkFailures.set(doc.uid, err.kind);
              notify(
                `Could not check ${now.title} on disk: ${reasonAbout(err.message, exactPath(doc.path ?? ""))}`,
              );
            }
            return new Map([[doc.uid, false]]);
          },
        )
        .finally(() => {
          reading.delete(doc.uid);
          if (!readAgain.delete(doc.uid)) return;
          const now = model().docs.find((d) => d.uid === doc.uid);
          if (now?.kind !== "file" || now.path === null) return;
          return checkDisk([now.path], now.root);
        });
      reads.push(run);
    }
    return Promise.all(reads).then((all) => new Map(all.flatMap((m) => [...m])));
  };

  return {
    check: (paths, root) => checkDisk(paths, root),
    async recheck(ids) {
      const docs = model().docs.filter(
        (d) =>
          d.kind === "file" &&
          d.path !== null &&
          d.load.status === "loaded" &&
          (ids === undefined || ids.includes(d.id)),
      );
      for (const d of docs) {
        // Keystrokes the views hold are edits first: a changed file is a conflict, never typed
        // over.
        flush(D.editorKey(d));
        checkFailures.delete(d.uid);
      }
      const results = await Promise.all(
        ROOT_KINDS.map((root) => {
          const paths = docs.filter((d) => d.root === root).map((d) => d.path!);
          return paths.length > 0
            ? checkDisk(paths, root, true)
            : Promise.resolve<Checked>(new Map());
        }),
      );
      return new Map(results.flatMap((m) => [...m]));
    },
    invalidate: (uid) => void checks.set(uid, nextCheck++),
    applySync,
    showReloaded,
  };
}

// In-app notices about decisions (T-M7-05; REQ-DEC-13; D-161 (b), D-165): besides the pending badges (T-M7-02), one
// non-blocking notice in Kodare's notice area per new pending decision, and the auto-mode countdown with Pause.
//
// - A project's first summary that lists its decisions (after it opens, or after its `decisions/` folder becomes
//   readable) is the baseline: the decisions pending then are known and get no notice, so opening Kodare or a
//   project never floods the notice area. A decision that becomes pending after that gets one notice, once (a
//   dismissed one does not come back; an invalid file that becomes a valid pending decision counts as new).
// - An auto-mode countdown (D-165) that starts for a pending decision shows on that decision's notice ("Claude Code
//   will answer DEC-000012 in 8 s" with Pause), also for a decision that is already known, once per countdown. Any
//   interaction with the notice — a click, a key, focus, Open, dismissing it — pauses the countdown for good.
// - A notice goes by itself when its decision is no longer pending (answered, withdrawn, gone) or its project
//   closes; Open (or a click on its text) opens the decision and removes the notice.
// - Notices of every open project are shown; the view names the project when it is not the active one.
//
// No React here: the notice area (src/ui/DecisionNotices.tsx) renders `items`.
import { createStore, type StoreApi } from "zustand/vanilla";
import type { DecisionEntry } from "../ipc/types";
import { secondsLeft, type DecisionAutoStore } from "./decisionAuto";
import { detailKey, type DecisionsState, type DecisionsStore } from "./decisions";

/** What a notice says about auto mode: counting down, paused by the user, or not answered automatically. */
export type NoticeAuto =
  | { kind: "running"; secondsLeft: number }
  | { kind: "answering" }
  | { kind: "paused" }
  | { kind: "stopped"; message: string };

export interface DecisionNotice {
  /** `detailKey(projectId, decisionId)`. */
  key: string;
  projectId: string;
  decisionId: string;
  title: string | null;
  blocking: boolean;
  /** Only once a countdown ran for it while the notice was shown. */
  auto: NoticeAuto | null;
}

export interface DecisionNoticesServices {
  /** Opens the decision (its project becomes the active one, the decision a Documents tab). */
  open(projectId: string, decisionId: string): void;
  /** A decision became pending after its project's baseline (not a countdown's notice): the desktop notification
   * while Kodare is not focused (D-187 as approved). */
  fresh?(notice: DecisionNotice): void;
}

export interface DecisionNoticesState {
  /** Oldest first. */
  items: readonly DecisionNotice[];
  /** The user did something with the notice (click, key, focus): a running countdown stops for good. */
  interact(key: string): void;
  /** Opens the decision and removes the notice (pauses a countdown first). */
  open(key: string): void;
  /** Removes the notice (pauses a countdown first). */
  dismiss(key: string): void;
  /** Stops following the stores (page teardown, tests). */
  dispose(): void;
}

export type DecisionNoticesStore = StoreApi<DecisionNoticesState>;

interface Known {
  /** Pending decisions that had their notice already, or were pending at the baseline. */
  pending: Set<string>;
  /** Countdowns that had their notice (decision id + the countdown's end). */
  countdowns: Set<string>;
}

export function createDecisionNotices(
  decisions: DecisionsStore,
  auto: DecisionAutoStore | null,
  services: DecisionNoticesServices,
): DecisionNoticesStore {
  /** Per project with a baseline. */
  const known = new Map<string, Known>();
  /** Notice keys whose countdown has been shown (so a paused / stopped state is worth showing). */
  const autoShown = new Set<string>();
  const unsubs: (() => void)[] = [];

  const store = createStore<DecisionNoticesState>()((set, get) => {
    const pauseIfRunning = (n: DecisionNotice) => {
      if (n.auto?.kind === "running") auto?.getState().pause(n.projectId, n.decisionId);
    };
    const remove = (key: string) => {
      autoShown.delete(key);
      if (get().items.some((n) => n.key === key))
        set((s) => ({ items: s.items.filter((n) => n.key !== key) }));
    };
    return {
      items: [],
      interact(key) {
        const n = get().items.find((i) => i.key === key);
        if (n) pauseIfRunning(n);
      },
      open(key) {
        const n = get().items.find((i) => i.key === key);
        if (!n) return;
        pauseIfRunning(n);
        remove(key);
        services.open(n.projectId, n.decisionId);
      },
      dismiss(key) {
        const n = get().items.find((i) => i.key === key);
        if (!n) return;
        pauseIfRunning(n);
        remove(key);
      },
      dispose() {
        unsubs.splice(0).forEach((u) => u());
      },
    };
  });

  const autoOf = (key: string): NoticeAuto | null => {
    if (!auto) return null;
    const a = auto.getState();
    const s = a.states[key];
    if (s?.kind === "running") return { kind: "running", secondsLeft: secondsLeft(s, a.at) ?? 0 };
    if (!autoShown.has(key) || !s) return null;
    if (s.kind === "committing") return { kind: "answering" };
    if (s.kind === "paused") return { kind: "paused" };
    return { kind: "stopped", message: s.message };
  };

  const noticeOf = (projectId: string, e: DecisionEntry): DecisionNotice => {
    const key = detailKey(projectId, e.id);
    return {
      key,
      projectId,
      decisionId: e.id,
      title: e.title,
      blocking: e.priority === "blocking",
      auto: autoOf(key),
    };
  };

  const same = (a: DecisionNotice, b: DecisionNotice) =>
    a.title === b.title &&
    a.blocking === b.blocking &&
    JSON.stringify(a.auto) === JSON.stringify(b.auto);

  /** Brings the notices in line with both stores. */
  const sync = () => {
    const ds: DecisionsState = decisions.getState();
    const a = auto?.getState() ?? null;
    const before = store.getState().items;
    const next: DecisionNotice[] = [];
    const added: DecisionNotice[] = [];
    const fresh: DecisionNotice[] = [];
    const pendingOf = new Map<string, DecisionEntry>();

    for (const projectId of [...known.keys()])
      if (!ds.byProject[projectId]) known.delete(projectId);

    for (const [projectId, p] of Object.entries(ds.byProject)) {
      if (p.kind !== "ready" || p.summary.unavailable) continue;
      const pending = p.summary.entries.filter((e) => e.status === "pending");
      for (const e of pending) pendingOf.set(detailKey(projectId, e.id), e);
      let k = known.get(projectId);
      if (!k) {
        // The baseline: what is pending now is not news.
        k = { pending: new Set(pending.map((e) => e.id)), countdowns: new Set() };
        known.set(projectId, k);
      } else {
        for (const e of pending) {
          if (k.pending.has(e.id)) continue;
          k.pending.add(e.id);
          const n = noticeOf(projectId, e);
          added.push(n);
          fresh.push(n);
        }
      }
      // A countdown that starts gets a notice, once per countdown (already-known decisions included).
      for (const e of pending) {
        const key = detailKey(projectId, e.id);
        const s = a?.states[key];
        if (s?.kind !== "running") continue;
        autoShown.add(key);
        const ck = `${e.id}\n${s.endsAt}`;
        if (k.countdowns.has(ck)) continue;
        k.countdowns.add(ck);
        if (!before.some((n) => n.key === key) && !added.some((n) => n.key === key))
          added.push(noticeOf(projectId, e));
      }
    }

    // Kept notices follow their decision; one no longer pending (or of a closed project) goes.
    for (const n of before) {
      const e = pendingOf.get(n.key);
      if (!e) {
        autoShown.delete(n.key);
        continue;
      }
      const updated = noticeOf(n.projectId, e);
      next.push(same(n, updated) ? n : updated);
    }
    next.push(...added);
    if (next.length !== before.length || next.some((n, i) => n !== before[i]))
      store.setState({ items: next });
    for (const n of fresh) services.fresh?.(n);
  };

  unsubs.push(decisions.subscribe(sync));
  if (auto) unsubs.push(auto.subscribe(sync));
  sync();
  return store;
}

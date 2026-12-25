// A project's first readable summary is the baseline: the decisions pending then get no notice.
// Each later one gets one, once, which goes when the decision is no longer pending or its project
// closes.
import { createStore, type StoreApi } from "zustand/vanilla";
import type { DecisionEntry } from "../../ipc/types";
import { detailKey, type DecisionsState, type DecisionsStore } from "../../state/decisions";

export interface DecisionNotice {
  /** `detailKey(projectId, decisionId)`. */
  key: string;
  projectId: string;
  decisionId: string;
  title: string | null;
  blocking: boolean;
}

interface DecisionNoticesServices {
  open(projectId: string, decisionId: string): void;
  /** Lists the open decisions, that project's first. */
  openAll(projectId: string): void;
  /** After its project's baseline: for the desktop notification while Kodare is not focused. */
  fresh?(notice: DecisionNotice): void;
}

export interface DecisionNoticesState {
  /** Oldest first. */
  items: readonly DecisionNotice[];
  open(key: string): void;
  dismiss(key: string): void;
  /** The user has opened the decision by another way. */
  seen(projectId: string, decisionId: string): void;
  /** What has no card of its own, where the user finds them all. */
  openRest(): void;
  dismissRest(): void;
  dispose(): void;
}

export type DecisionNoticesStore = StoreApi<DecisionNoticesState>;

const CARDS = 2;

/** `cards`: the blocking first, then the oldest. `rest`: told of by one card, never for a single one. */
export function shownNotices(items: readonly DecisionNotice[]) {
  const sorted = [...items].sort((a, b) => Number(b.blocking) - Number(a.blocking));
  const cards = sorted.length <= CARDS + 1 ? sorted.length : CARDS;
  return { cards: sorted.slice(0, cards), rest: sorted.slice(cards) };
}

interface Known {
  /** Had their notice already, or were pending at the baseline. */
  pending: Set<string>;
}

export function createDecisionNotices(
  decisions: DecisionsStore,
  services: DecisionNoticesServices,
): DecisionNoticesStore {
  /** Per project with a baseline. */
  const known = new Map<string, Known>();
  const unsubs: (() => void)[] = [];

  const store = createStore<DecisionNoticesState>()((set, get) => {
    const remove = (key: string) => {
      if (get().items.some((n) => n.key === key))
        set((s) => ({ items: s.items.filter((n) => n.key !== key) }));
    };
    return {
      items: [],
      open(key) {
        const n = get().items.find((i) => i.key === key);
        if (!n) return;
        remove(key);
        services.open(n.projectId, n.decisionId);
      },
      dismiss: remove,
      seen: (projectId, decisionId) => remove(detailKey(projectId, decisionId)),
      openRest() {
        const first = shownNotices(get().items).rest[0];
        get().dismissRest();
        if (first) services.openAll(first.projectId);
      },
      dismissRest: () => set((s) => ({ items: shownNotices(s.items).cards })),
      dispose() {
        unsubs.splice(0).forEach((u) => u());
      },
    };
  });

  const noticeOf = (projectId: string, e: DecisionEntry): DecisionNotice => {
    const key = detailKey(projectId, e.id);
    return {
      key,
      projectId,
      decisionId: e.id,
      title: e.title,
      blocking: e.priority === "blocking",
    };
  };

  const same = (a: DecisionNotice, b: DecisionNotice) =>
    a.title === b.title && a.blocking === b.blocking;

  const sync = () => {
    const ds: DecisionsState = decisions.getState();
    const before = store.getState().items;
    const next: DecisionNotice[] = [];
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
        k = { pending: new Set(pending.map((e) => e.id)) };
        known.set(projectId, k);
      } else {
        for (const e of pending) {
          if (k.pending.has(e.id)) continue;
          k.pending.add(e.id);
          fresh.push(noticeOf(projectId, e));
        }
      }
    }

    for (const n of before) {
      const p = ds.byProject[n.projectId];
      // Not readable for a moment: what waits is not known, and it is not news when it can be read again.
      if (p && (p.kind !== "ready" || p.summary.unavailable)) {
        next.push(n);
        continue;
      }
      const e = pendingOf.get(n.key);
      if (!e) continue;
      const updated = noticeOf(n.projectId, e);
      next.push(same(n, updated) ? n : updated);
    }
    next.push(...fresh);
    if (next.length !== before.length || next.some((n, i) => n !== before[i]))
      store.setState({ items: next });
    for (const n of fresh) services.fresh?.(n);
  };

  unsubs.push(decisions.subscribe(sync));
  sync();
  return store;
}

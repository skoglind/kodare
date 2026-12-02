// T-M7-01: the frontend's decisions store — one channel routed by project, revisions, shown decisions kept current,
// reload, forget, the widget source.
import { describe, expect, it, vi } from "vitest";
import type {
  DecisionDetail,
  DecisionEntry,
  DecisionsSummary,
  DecisionsUpdate,
} from "../ipc/types";
import { IpcError } from "../ipc/types";
import {
  createDecisionsStore,
  decisionTitle,
  decisionView,
  entryOf,
  markerOf,
  validDecisionId,
  type DecisionsServices,
} from "./decisions";

const flush = () => new Promise((r) => setTimeout(r, 0));

const entry = (id: string, extra: Partial<DecisionEntry> = {}): DecisionEntry => ({
  id,
  status: "pending",
  was: null,
  sha256: `sha-${id}`,
  title: `Title ${id}`,
  category: null,
  priority: "normal",
  createdAt: null,
  requiresHuman: false,
  blockedTasks: [],
  unansweredRequired: 1,
  activeVersion: null,
  versions: 0,
  answeredBy: null,
  provenance: null,
  proposal: null,
  editedAfterSeen: false,
  firstSeen: null,
  lastEventAt: null,
  reasons: [],
  warnings: 0,
  recordedAnswersLost: 0,
  used: false,
  archived: false,
  ...extra,
});

const summary = (
  revision: number,
  entries: DecisionEntry[],
  unavailable: DecisionsSummary["unavailable"] = null,
): DecisionsSummary => ({
  revision,
  unavailable,
  counts: {
    pending: entries.filter((e) => e.status === "pending").length,
    blocking: entries.filter((e) => e.status === "pending" && e.priority === "blocking").length,
    answered: entries.filter((e) => e.status === "answered").length,
    superseded: 0,
    withdrawn: 0,
    invalid: entries.filter((e) => e.status === "invalid").length,
    incomplete: 0,
    archived: 0,
  },
  entries,
});

const detail = (id: string, revision: number, extra: Partial<DecisionDetail> = {}) =>
  ({ id, revision, status: "pending", title: `Title ${id}`, ...extra }) as DecisionDetail;

/** An IPC double: `push` delivers an update on the channel; lists and shows answer from `lists` / `details`. */
function double() {
  let deliver: ((u: DecisionsUpdate) => void) | null = null;
  const lists: Record<string, DecisionsSummary> = {};
  const details: Record<string, DecisionDetail | IpcError> = {};
  const services = {
    listen: vi.fn(async (onUpdate: (u: DecisionsUpdate) => void) => {
      deliver = onUpdate;
    }),
    list: vi.fn(async (id: string) => {
      const s = lists[id];
      if (!s) throw new IpcError("UnknownSession", `no project ${id}`);
      return s;
    }),
    show: vi.fn(async (id: string, decisionId: string) => {
      const d = details[`${id}/${decisionId}`];
      if (!d) throw new IpcError("NotFound", `${decisionId} does not exist`);
      if (d instanceof IpcError) throw d;
      return d;
    }),
    now: () => 1000,
  } satisfies DecisionsServices;
  const push = (id: string, s: DecisionsSummary) => deliver?.({ id, summary: s });
  return { services, lists, details, push, listening: () => deliver !== null };
}

describe("decisions store", () => {
  it("routes each update to its project by id; a summary older than the one held is ignored", async () => {
    const d = double();
    d.lists.a = summary(1, [entry("DEC-000001")]);
    d.lists.b = summary(1, []);
    const store = createDecisionsStore(d.services);
    await store.getState().start();
    store.getState().track("a");
    store.getState().track("b");
    expect(store.getState().byProject.a).toEqual({ kind: "loading" });
    await flush();
    expect(store.getState().byProject.a).toMatchObject({ kind: "ready", summary: d.lists.a });

    d.push("b", summary(2, [entry("DEC-000005", { priority: "blocking" })]));
    const b = store.getState().byProject.b;
    expect(b?.kind === "ready" && b.summary.counts.blocking).toBe(1);
    // Project a is untouched.
    expect(store.getState().byProject.a).toMatchObject({ summary: d.lists.a });

    // An older revision (a late list answer, a reordered update) does not take back the newer one.
    d.push("b", summary(1, []));
    expect(store.getState().byProject.b).toBe(b);
  });

  it("the user's Refresh asks for a fresh read of the folder; loading does not (T-INV-07, WB-18)", async () => {
    const d = double();
    d.lists.a = summary(1, []);
    const store = createDecisionsStore(d.services);
    await store.getState().start();
    store.getState().track("a");
    await flush();
    expect(d.services.list).toHaveBeenLastCalledWith("a");
    store.getState().refresh("a");
    await flush();
    expect(d.services.list).toHaveBeenLastCalledWith("a", true);
  });

  it("a list answer that comes after a newer pushed update is not taken", async () => {
    const d = double();
    let answer!: (s: DecisionsSummary) => void;
    d.services.list.mockImplementationOnce(() => new Promise((r) => (answer = r)));
    const store = createDecisionsStore(d.services);
    await store.getState().start();
    store.getState().track("a");
    await flush();
    d.push("a", summary(5, [entry("DEC-000002")]));
    answer(summary(4, [entry("DEC-000001")]));
    await flush();
    const a = store.getState().byProject.a;
    expect(a?.kind === "ready" && a.summary.revision).toBe(5);
  });

  it("a shown decision loads, and loads again when a newer summary arrives (its hash changed or not)", async () => {
    const d = double();
    d.lists.a = summary(1, [entry("DEC-000001")]);
    d.details["a/DEC-000001"] = detail("DEC-000001", 1);
    const store = createDecisionsStore(d.services);
    await store.getState().start();
    store.getState().track("a");
    await flush();
    const stop = store.getState().watchDetail("a", "DEC-000001");
    await flush();
    expect(d.services.show).toHaveBeenCalledTimes(1);
    let v = decisionView(store.getState(), "a", "DEC-000001");
    expect(v.kind === "ready" && v.detail?.revision).toBe(1);

    // The decision file was edited: new hash, new revision.
    d.details["a/DEC-000001"] = detail("DEC-000001", 2, { title: "Edited" });
    d.push("a", summary(2, [entry("DEC-000001", { sha256: "new", title: "Edited" })]));
    await flush();
    expect(d.services.show).toHaveBeenCalledTimes(2);
    v = decisionView(store.getState(), "a", "DEC-000001");
    expect(v.kind === "ready" && v.detail?.title).toBe("Edited");

    // Something only `decision_show` shows changed (a context file went): same hash, newer revision.
    d.details["a/DEC-000001"] = detail("DEC-000001", 3, { missingFiles: ["src/x.ts"] });
    d.push("a", summary(3, [entry("DEC-000001", { sha256: "new", title: "Edited", warnings: 1 })]));
    await flush();
    expect(d.services.show).toHaveBeenCalledTimes(3);

    // Not shown any more: no loads, the detail is dropped.
    stop();
    expect(store.getState().details).toEqual({});
    d.push("a", summary(4, [entry("DEC-000001")]));
    await flush();
    expect(d.services.show).toHaveBeenCalledTimes(3);
  });

  it("updates during a load run one more load after it, not one each", async () => {
    const d = double();
    d.lists.a = summary(1, [entry("DEC-000001")]);
    const answers: ((x: DecisionDetail) => void)[] = [];
    d.services.show.mockImplementation(() => new Promise<DecisionDetail>((r) => answers.push(r)));
    const store = createDecisionsStore(d.services);
    await store.getState().start();
    store.getState().track("a");
    await flush();
    store.getState().watchDetail("a", "DEC-000001");
    await flush();
    d.push("a", summary(2, [entry("DEC-000001")]));
    d.push("a", summary(3, [entry("DEC-000001")]));
    await flush();
    expect(d.services.show).toHaveBeenCalledTimes(1);
    answers[0]!(detail("DEC-000001", 1));
    await flush();
    expect(d.services.show).toHaveBeenCalledTimes(2);
    answers[1]!(detail("DEC-000001", 3));
    await flush();
    expect(d.services.show).toHaveBeenCalledTimes(2);
    const v = decisionView(store.getState(), "a", "DEC-000001");
    expect(v.kind === "ready" && v.detail?.revision).toBe(3);
  });

  it("a decision the summary no longer lists is missing (its tab stays); NotFound too", async () => {
    const d = double();
    d.lists.a = summary(1, [entry("DEC-000001"), entry("DEC-000002")]);
    d.details["a/DEC-000001"] = detail("DEC-000001", 1);
    const store = createDecisionsStore(d.services);
    await store.getState().start();
    store.getState().track("a");
    await flush();
    store.getState().watchDetail("a", "DEC-000001");
    // DEC-000002 is listed but `decision_show` says NotFound (removed between the two).
    store.getState().watchDetail("a", "DEC-000002");
    await flush();
    expect(decisionView(store.getState(), "a", "DEC-000002")).toEqual({ kind: "missing" });

    d.push("a", summary(2, [entry("DEC-000002")]));
    await flush();
    expect(decisionView(store.getState(), "a", "DEC-000001")).toEqual({ kind: "missing" });
    expect(d.services.show).toHaveBeenCalledTimes(3); // DEC-000002 listed again: tried again

    // It comes back (restored from Git): loaded again.
    d.details["a/DEC-000001"] = detail("DEC-000001", 3);
    d.push("a", summary(3, [entry("DEC-000001")]));
    await flush();
    expect(decisionView(store.getState(), "a", "DEC-000001").kind).toBe("ready");
  });

  it("archived decisions are listed on request and a shown one moved to the archive stays shown (T-INV-50)", async () => {
    const d = double();
    const archivedEntry = entry("DEC-000001", { status: "answered", archived: true, used: true });
    const withArchive = (revision: number, entries: DecisionEntry[], archived: number) => {
      const s = summary(revision, entries);
      return { ...s, counts: { ...s.counts, archived } };
    };
    const archivedList = vi.fn(async () => withArchive(2, [archivedEntry], 1));
    const store = createDecisionsStore({ ...d.services, archived: archivedList });
    d.lists.a = summary(1, [entry("DEC-000001", { status: "answered" })]);
    d.details["a/DEC-000001"] = detail("DEC-000001", 1, { status: "answered" });
    await store.getState().start();
    store.getState().track("a");
    await flush();
    store.getState().watchDetail("a", "DEC-000001");
    await flush();
    expect(store.getState().archived.a).toBeUndefined();

    // Kodare archives it: the summary no longer lists it, the archive does; the tab keeps showing it.
    d.details["a/DEC-000001"] = detail("DEC-000001", 2, { status: "answered", archived: true });
    d.push("a", withArchive(2, [], 1));
    await flush();
    expect(archivedList).toHaveBeenCalledTimes(1);
    expect(store.getState().archived.a).toEqual({
      kind: "ready",
      entries: [archivedEntry],
      refreshing: false,
    });
    const v = decisionView(store.getState(), "a", "DEC-000001");
    expect(v.kind === "ready" && v.entry.archived && v.detail?.archived).toBe(true);
    expect(entryOf(store.getState(), "a", "DEC-000001")).toEqual(archivedEntry);

    // A held list follows the archived count.
    d.push("a", withArchive(3, [], 2));
    await flush();
    expect(archivedList).toHaveBeenCalledTimes(2);
    store.getState().loadArchived("a");
    await flush();
    expect(archivedList).toHaveBeenCalledTimes(3);
  });

  it("unavailable states: no decisions folder, AI workspace, unreadable; a failed first list", async () => {
    const d = double();
    d.lists.a = summary(1, [], { reason: "noFolder", detail: null });
    const store = createDecisionsStore(d.services);
    await store.getState().start();
    store.getState().track("a");
    store.getState().track("x"); // the list fails
    await flush();
    store.getState().watchDetail("a", "DEC-000001");
    await flush();
    expect(decisionView(store.getState(), "a", "DEC-000001")).toEqual({
      kind: "unavailable",
      unavailable: { reason: "noFolder", detail: null },
    });
    // Nothing to load while there is no folder.
    expect(d.services.show).not.toHaveBeenCalled();
    d.push("a", summary(2, [], { reason: "unreadable", detail: "Permission denied" }));
    expect(decisionView(store.getState(), "a", "DEC-000001")).toMatchObject({
      kind: "unavailable",
      unavailable: { reason: "unreadable" },
    });
    d.push("a", summary(3, [], { reason: "aiWorkspace", detail: null }));
    expect(decisionView(store.getState(), "a", "DEC-000001")).toMatchObject({
      unavailable: { reason: "aiWorkspace" },
    });
    expect(store.getState().byProject.x).toEqual({ kind: "error", message: "no project x" });
    expect(decisionView(store.getState(), "x", "DEC-000001")).toEqual({
      kind: "error",
      message: "no project x",
    });
    // The folder created (Initialize structure): the decision loads.
    d.details["a/DEC-000001"] = detail("DEC-000001", 4);
    d.push("a", summary(4, [entry("DEC-000001")]));
    await flush();
    expect(decisionView(store.getState(), "a", "DEC-000001").kind).toBe("ready");
  });

  it("a page reload subscribes again and lists every project again; updates before that are not lost", async () => {
    const d = double();
    d.lists.a = summary(1, [entry("DEC-000001")]);
    const first = createDecisionsStore(d.services);
    first.getState().track("a");
    await first.getState().start();
    await first.getState().start(); // once per page
    expect(d.services.listen).toHaveBeenCalledTimes(1);
    expect(first.getState().live).toEqual({ kind: "live" });

    // The page reloads: a new store, the same backend (which dropped the old channel).
    d.lists.a = summary(7, [entry("DEC-000001", { status: "answered" })]);
    d.services.list.mockClear();
    const second = createDecisionsStore(d.services);
    second.getState().track("a");
    await flush();
    await second.getState().start();
    await flush();
    expect(d.services.listen).toHaveBeenCalledTimes(2);
    // Listed when tracked and again once the channel was in place (what changed in between is not lost).
    expect(d.services.list.mock.calls.filter(([id]) => id === "a")).toHaveLength(2);
    const a = second.getState().byProject.a;
    expect(a?.kind === "ready" && a.summary.entries[0]!.status).toBe("answered");
    d.push("a", summary(8, []));
    expect(second.getState().byProject.a).toMatchObject({ summary: { revision: 8 } });
  });

  it("a channel that cannot be set up is said; the summaries still load", async () => {
    const d = double();
    d.lists.a = summary(1, []);
    d.services.listen.mockRejectedValueOnce(new IpcError("Io", "no channel"));
    const store = createDecisionsStore(d.services);
    store.getState().track("a");
    await store.getState().start();
    await flush();
    expect(store.getState().live).toEqual({ kind: "failed", message: "no channel" });
    expect(store.getState().byProject.a?.kind).toBe("ready");
  });

  it("forget drops the project; its late answers and updates are ignored", async () => {
    const d = double();
    let answer!: (s: DecisionsSummary) => void;
    d.services.list.mockImplementationOnce(() => new Promise((r) => (answer = r)));
    const store = createDecisionsStore(d.services);
    await store.getState().start();
    store.getState().track("a");
    await flush();
    const source = store.getState().sourceOf("a");
    store.getState().forget("a");
    answer(summary(1, []));
    d.push("a", summary(2, []));
    await flush();
    expect(store.getState().byProject).toEqual({});
    // The source stopped following the store.
    expect(source.store.getState().data).toBeNull();
  });

  it("the summary as a widget source: loading, data with its time, a failed re-list keeps the data stale", async () => {
    const d = double();
    d.lists.a = summary(1, [entry("DEC-000001")]);
    const store = createDecisionsStore(d.services);
    await store.getState().start();
    store.getState().track("a");
    const source = store.getState().sourceOf("a");
    expect(store.getState().sourceOf("a")).toBe(source);
    expect(source.store.getState()).toMatchObject({ data: null, loading: true });
    const hide = source.show();
    await flush();
    expect(source.store.getState()).toMatchObject({
      data: d.lists.a,
      updatedAt: 1000,
      error: null,
      loading: false,
    });
    d.push("a", summary(2, []));
    expect(source.store.getState().data?.revision).toBe(2);
    // trigger() lists again; a failure keeps the data, marked with the error.
    d.services.list.mockRejectedValueOnce(new IpcError("Io", "disk gone"));
    source.trigger();
    expect(source.store.getState().loading).toBe(true);
    await flush();
    expect(source.store.getState()).toMatchObject({ error: "disk gone", loading: false });
    expect(source.store.getState().data?.revision).toBe(2);
    hide();
  });

  it("ids, titles and markers", () => {
    expect(validDecisionId("DEC-000012")).toBe(true);
    expect(validDecisionId("DEC-000000")).toBe(false);
    expect(validDecisionId("DEC-12")).toBe(false);
    expect(validDecisionId("DEC-000012/../x")).toBe(false);
    expect(decisionTitle("DEC-000012", null)).toBe("DEC-000012");
    expect(decisionTitle("DEC-000012", entry("DEC-000012", { title: "Which DB?" }))).toBe(
      "DEC-000012 · Which DB?",
    );
    expect(markerOf(entry("x"))).toBe("pending");
    expect(markerOf(entry("x", { status: "answered" }))).toBe("answered");
    expect(markerOf(entry("x", { status: "invalid" }))).toBe("invalid");
    expect(markerOf(entry("x", { status: "withdrawn" }))).toBe("closed");
    expect(markerOf(null)).toBeNull();
  });
});

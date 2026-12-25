// The order: what the Documents window did not hand back, unsaved work (with drafts on, a window close asks only about
// what is not kept as one), what runs in the terminals, and only once the close is confirmed Claude Code's status save;
// then the close, which ends it (SIGHUP; nothing like `/exit` is typed). What goes on in the service is neither saved nor
// ended. Cancel at any point keeps everything open and types nothing more into it.
import { agentOf, wordsOf } from "./agents";
import { errorText } from "../ipc/errors";
import { createStore, type StoreApi } from "zustand/vanilla";
import type {
  AgentInfo,
  ClaudeStatus,
  FormWindow,
  OnClose,
  SaveOutcome,
  SessionStatus,
  TerminalRole,
} from "../ipc/types";
import * as D from "./documents";
import type { DocumentsStoreApi } from "./documentsStore";
import { NOTHING_KEPT, type Kept } from "./drafts";

export interface UnsavedItem {
  projectId: string;
  project: string;
  id: string;
  title: string;
}

export interface OtherUnsaved {
  /** Unique among the project's documents and other items. */
  id: string;
  title: string;
  /** False after a conflict or a failed write, which has said why itself. */
  save(): Promise<boolean>;
  show(): void;
  /** Part of the project's form draft. */
  form?: boolean;
  /** Part of the draft of the other window that holds it. */
  window?: FormWindow;
}

/** Claude Code's status save, under way. */
export interface ClaudeSave {
  projectIds: string[];
  /** Settles when every project is saved or was not asked, after two minutes, or on `stop`. */
  done: Promise<SaveOutcome[]>;
  /** For each project as it is saved, while the others are waited for. */
  onSaved(listener: (projectId: string) => void): void;
  stop(): void;
}

/** Whether a draft holds it. */
export const isKept = (o: OtherUnsaved, kept: Kept): boolean =>
  (o.form === true && kept.forms) || (o.window !== undefined && !!kept.windows?.includes(o.window));

export type TerminalOfProject = SessionStatus & { projectId: string; role: TerminalRole };

export interface JobItem {
  projectId: string;
  project: string;
  role: TerminalRole;
  claude: boolean;
  /** It is idle, but its prompt holds text not sent, or may. */
  unsent?: true | "maybe";
}

/**
 * `window`: the whole window closes. `unknown`: why the terminals could not be checked; closing may
 * end running jobs.
 */
/** `outcome` is set once the save has ended without success. */
export interface SavingItem {
  projectId: string;
  project: string;
  outcome?: SaveOutcome["state"];
  reason?: string | null;
}

export type CloseQuestion =
  | { kind: "saving"; window: boolean; items: SavingItem[] }
  | { kind: "unsaved"; window: boolean; items: UnsavedItem[] }
  /** The Documents window did not hand these back. */
  | { kind: "unanswered"; window: boolean; items: UnsavedItem[] }
  | {
      kind: "jobs";
      window: boolean;
      items: JobItem[];
      unknown?: string;
    }
  /** What runs can go on without the window. `remember`: the answer can be kept for these projects. */
  | { kind: "goOn"; window: true; items: JobItem[]; remember: boolean };

export type CloseAnswer = "save" | "discard" | "close" | "cancel" | "keep" | "end";

export interface CloseFlowState {
  question: CloseQuestion | null;
  /**
   * An answer is being carried out: the dialog stays, its buttons disabled, so nothing is typed
   * that the list does not know about.
   */
  busy: boolean;
  /** `remember`: for the projects of a `goOn`. */
  answer(answer: CloseAnswer, remember?: boolean): void;
}

export type CloseFlowStoreApi = StoreApi<CloseFlowState>;

/** Terminals in a service that outlives the window. */
export interface GoOn {
  /** Of each project; null: its terminals end with the window. */
  choices(projectIds: readonly string[]): Promise<ReadonlyMap<string, OnClose> | null>;
  canRemember(projectId: string): boolean;
  /** Says itself what could not be written. */
  remember(projectIds: readonly string[], choice: OnClose): Promise<unknown>;
  /** Before the close, always: only these go on. */
  tell(projectIds: readonly string[]): Promise<unknown>;
}

export interface CloseFlowDeps {
  projects(): readonly { id: string; name: string }[];
  documents(projectId: string): DocumentsStoreApi | undefined;
  other?(projectId: string): readonly OtherUnsaved[];
  show(projectId: string, docId: string): void;
  /** Rejects when they cannot be checked. */
  terminals(projectIds: readonly string[]): Promise<TerminalOfProject[]>;
  unsent?(sessionId: string): boolean;
  /** Asked at a window close only. */
  goOn?: GoOn;
  notify(text: string): void;
  /**
   * Called again after the last answer: the Documents window stays editable while the questions are
   * open. Resolves to what it did not hand back, which may be lost by the close.
   */
  collect?(
    projectIds: readonly string[],
  ): Promise<readonly { projectId: string; id: string; title: string }[]>;
  /** What the next start brings back; asked at a window close only. */
  keep?(projectId: string): Promise<Kept>;
  /**
   * Called only after the user confirmed the close. `stop` ends the wait and any typing not yet
   * done. Null: Claude Code runs in none of them.
   */
  claudeSave?(projectIds: readonly string[]): Promise<ClaudeSave | null>;
}

export interface CloseOptions {
  window: boolean;
  /**
   * Called once, by a window close before any step that waits: the backend's timeout could
   * otherwise close the window in the middle of the flow, without a question.
   */
  onAsk?(): Promise<unknown>;
  /** Gives the backend its timeout back. */
  onAnswered?(): Promise<unknown>;
}

export interface CloseFlow {
  store: CloseFlowStoreApi;
  /**
   * False: keep everything open. While one close is being asked about, another resolves false at once, but for that of
   * the window: it covers the project asked about, whose question is cancelled.
   */
  confirm(projectIds: readonly string[], options: CloseOptions): Promise<boolean>;
  /** A close that does not give way to the window's: another of the window, or an answer being carried out. */
  asking(): boolean;
}

const isIdle = (claude: ClaudeStatus | null | undefined): boolean =>
  claude?.state === "idle" && claude.detail !== "background";

/** Where Kodare does not see the prompt, unless the agent says when the user writes there: then not right after a turn's end. */
function mayHoldText(claude: ClaudeStatus | null | undefined, agent: AgentInfo): boolean {
  return (
    !agent.abilities.seesPrompt &&
    isIdle(claude) &&
    !(wordsOf(agent).saysWriting && claude?.event === "Stop" && claude.detail !== "draft")
  );
}

/**
 * An agent counts, except when it is idle at its prompt with no background tasks. One that Kodare cannot tell anything
 * always counts, as nothing of it would be saved, and one that may have a text in its prompt that is not sent.
 */
export const isRunningJob = (
  foreground: SessionStatus["foreground"],
  claude: ClaudeStatus | null | undefined,
  agent: AgentInfo,
): boolean =>
  foreground === "other" ||
  (foreground === "claude" &&
    !(agent.abilities.told && isIdle(claude) && !mayHoldText(claude, agent)));

const itemKey = (i: { projectId: string; id: string }) => `${i.projectId}\0${i.id}`;

type Checked = { terminals: TerminalOfProject[] } | { unknown: string };

const jobItem = (s: TerminalOfProject, names: ReadonlyMap<string, string>): JobItem => ({
  projectId: s.projectId,
  project: names.get(s.projectId) ?? "",
  role: s.role,
  claude: s.foreground === "claude",
});

const maybeUnsent = (s: TerminalOfProject): Pick<JobItem, "unsent"> =>
  s.foreground === "claude" && mayHoldText(s.claude, agentOf(s.projectId))
    ? { unsent: "maybe" }
    : {};

/** A failed check asks anyway, saying so. */
function jobsQuestion(
  checked: Checked,
  names: ReadonlyMap<string, string>,
  window: boolean,
  unsentOf?: (sessionId: string) => boolean,
): Extract<CloseQuestion, { kind: "jobs" }> | null {
  if ("unknown" in checked) return { kind: "jobs", window, items: [], unknown: checked.unknown };
  const jobs = checked.terminals.flatMap((s): JobItem[] => {
    const agent = agentOf(s.projectId);
    const maybe = maybeUnsent(s);
    if (isRunningJob(s.foreground, s.claude, agent)) return [{ ...jobItem(s, names), ...maybe }];
    const unsent = s.foreground === "claude" && !!unsentOf?.(s.sessionId);
    return unsent ? [{ ...jobItem(s, names), unsent }] : [];
  });
  return jobs.length > 0 ? { kind: "jobs", window, items: jobs } : null;
}

export function createCloseFlow(deps: CloseFlowDeps): CloseFlow {
  let answered: ((answer: CloseAnswer) => void) | null = null;
  let remembered = false;
  const store = createStore<CloseFlowState>()((set, get) => ({
    question: null,
    busy: false,
    answer(answer, remember = false) {
      const done = answered;
      if (!done || get().busy) return;
      answered = null;
      remembered = remember;
      // Save all and Discard keep the dialog until they are carried out.
      if (answer === "save" || answer === "discard") set({ busy: true });
      else set({ question: null, busy: false });
      done(answer);
    },
  }));
  const ask = (question: CloseQuestion) =>
    new Promise<CloseAnswer>((resolve) => {
      answered = resolve;
      store.setState({ question, busy: false });
    });

  const unsaved = (
    projectIds: readonly string[],
    keptOf: ReadonlyMap<string, Kept>,
  ): UnsavedItem[] =>
    deps
      .projects()
      .filter((p) => projectIds.includes(p.id))
      .flatMap((p) => {
        const docs = deps.documents(p.id);
        const kept = keptOf.get(p.id) ?? NOTHING_KEPT;
        docs?.getState().flushEdits();
        const documents = (docs?.getState().docs ?? [])
          .filter((d) => D.holdsUnsaved(d) && !kept.documents.has(d.id))
          .map((d) => ({
            projectId: p.id,
            project: p.name,
            id: d.id,
            title: D.isDirty(d) ? d.title : `${d.title} (deleted on disk)`,
          }));
        const other = (deps.other?.(p.id) ?? [])
          .filter((o) => !isKept(o, kept))
          .map((o) => ({
            projectId: p.id,
            project: p.name,
            id: o.id,
            title: o.title,
          }));
        return [...documents, ...other];
      });

  const saveOne = async (item: UnsavedItem): Promise<boolean> => {
    const other = deps.other?.(item.projectId).find((o) => o.id === item.id);
    if (other) {
      if (await other.save()) return true;
      other.show();
      return false;
    }
    const docs = deps.documents(item.projectId);
    const doc = docs?.getState().docs.find((d) => d.id === item.id);
    if (!docs || !doc || !D.holdsUnsaved(doc)) return true;
    if (doc.kind === "untitled") {
      // The save dialog takes over: the close question steps aside meanwhile.
      store.setState({ question: null });
      deps.show(item.projectId, item.id);
      const result = await docs.getState().save(item.id);
      if (result !== "needsPath") return result === "saved";
      await new Promise<void>((resolve) => {
        const stop = docs.subscribe((s) => {
          if (s.saveAs === null) {
            stop();
            resolve();
          }
        });
        if (docs.getState().saveAs === null) {
          stop();
          resolve();
        }
      });
      // The untitled tab is gone: it became the file's tab.
      return !docs.getState().docs.some((d) => d.id === item.id && D.isDirty(d));
    }
    const result = (await docs.getState().saveMany([item.id])).get(item.id);
    if (result === "saved" || result === "unchanged") return true;
    if (result === "busy")
      deps.notify(`${item.title} is still being saved; close again when it is done`);
    deps.show(item.projectId, item.id);
    return false;
  };

  let running: { window: boolean; ended: Promise<unknown> } | null = null;
  const givesWay = () => running?.window === false && answered !== null;
  const run = async (projectIds: readonly string[], options: CloseOptions): Promise<boolean> => {
    let held = false;
    const hold = async () => {
      if (!held) {
        held = true;
        await options.onAsk?.().catch(() => undefined);
      }
    };
    const askFirst = async (question: CloseQuestion) => {
      await hold();
      return ask(question);
    };
    // When no question turns out to be needed, `onAnswered` below gives the timeout back.
    if (options.window) await hold();
    // Asked again for any that became unsaved while the answer was carried out.
    const discarded = new Set<string>();
    const givenUp = new Set<string>();
    const askUnsaved = async (): Promise<boolean> => {
      for (;;) {
        const left = ((await deps.collect?.(projectIds)) ?? [])
          .filter((i) => !givenUp.has(itemKey(i)))
          .map((i) => ({
            ...i,
            project: deps.projects().find((p) => p.id === i.projectId)?.name ?? "",
          }));
        if (left.length > 0) {
          const answer = await askFirst({
            kind: "unanswered",
            window: options.window,
            items: left,
          });
          if (answer !== "close") return false;
          left.forEach((i) => givenUp.add(itemKey(i)));
        }
        const kept = new Map<string, Kept>();
        if (options.window && deps.keep)
          await Promise.all(
            projectIds.map(async (id) =>
              kept.set(id, (await deps.keep?.(id).catch(() => null)) ?? NOTHING_KEPT),
            ),
          );
        const documents = unsaved(projectIds, kept).filter((i) => !discarded.has(itemKey(i)));
        if (documents.length === 0) return true;
        const answer = await askFirst({
          kind: "unsaved",
          window: options.window,
          items: documents,
        });
        if (answer === "cancel") return false;
        if (answer === "discard") documents.forEach((i) => discarded.add(itemKey(i)));
        else for (const item of documents) if (!(await saveOne(item))) return false;
      }
    };
    if (!(await askUnsaved())) return false;
    // Always asked: the answer also records each terminal's directory.
    const names = new Map(deps.projects().map((p) => [p.id, p.name]));
    const checked = await deps.terminals(projectIds).then(
      (terminals): Checked => ({ terminals }),
      (e: unknown): Checked => ({ unknown: errorText(e) }),
    );
    const choices = options.window
      ? await deps.goOn?.choices(projectIds).catch(() => null)
      : undefined;
    const goesOn = new Set(projectIds.filter((id) => choices?.get(id) === "keep"));
    if (choices && "terminals" in checked) {
      const open = checked.terminals.filter(
        (s) =>
          choices.get(s.projectId) === "ask" &&
          (s.foreground === "claude" || s.foreground === "other"),
      );
      const asked = [...new Set(open.map((s) => s.projectId))];
      if (asked.length > 0) {
        const answer = await askFirst({
          kind: "goOn",
          window: true,
          items: open.map((s) => ({
            ...jobItem(s, names),
            ...maybeUnsent(s),
            ...(s.foreground === "claude" && deps.unsent?.(s.sessionId) ? { unsent: true } : {}),
          })),
          remember: asked.every((id) => deps.goOn!.canRemember(id)),
        });
        if (answer !== "keep" && answer !== "end") return false;
        if (answer === "keep") asked.forEach((id) => goesOn.add(id));
        if (remembered) await deps.goOn!.remember(asked, answer);
      }
    } else {
      const question = jobsQuestion(checked, names, options.window, deps.unsent);
      if (question && (await askFirst(question)) !== "close") return false;
    }
    const ending = projectIds.filter((id) => !goesOn.has(id));
    const save = ending.length > 0 ? await deps.claudeSave?.(ending).catch(() => null) : undefined;
    if (save) {
      const items: SavingItem[] = save.projectIds.map((id) => ({
        projectId: id,
        project: names.get(id) ?? "",
      }));
      // The hold first, so the question is shown at once and never after the save ended.
      await hold();
      save.onSaved((id) => {
        const { question } = store.getState();
        if (question?.kind !== "saving") return;
        const items = question.items.map((i) =>
          i.projectId === id ? { ...i, outcome: "saved" as const } : i,
        );
        store.setState({ question: { ...question, items } });
      });
      const answer = await Promise.race([
        ask({ kind: "saving", window: options.window, items }),
        save.done,
      ]);
      // Nothing more is typed into Claude Code.
      save.stop();
      if (answer === "cancel") return false;
      if (typeof answer !== "string") {
        const failed = answer.filter((o) => o.state !== "saved");
        if (failed.length > 0) {
          // Not written or not asked: the user decides.
          const byId = new Map(answer.map((o) => [o.projectId, o]));
          const shown = items.map((i) => ({
            ...i,
            outcome: byId.get(i.projectId)?.state ?? "notAsked",
            reason: byId.get(i.projectId)?.reason,
          }));
          if ((await ask({ kind: "saving", window: options.window, items: shown })) !== "close")
            return false;
        } else {
          answered = null;
          store.setState({ question: null, busy: false });
        }
      }
    }
    // Text typed in the Documents window while the questions were open.
    if (!(await askUnsaved())) return false;
    if (choices) {
      try {
        await deps.goOn!.tell([...goesOn]);
      } catch (e) {
        deps.notify(`Kodare stays open, as the terminals could not be kept: ${errorText(e)}`);
        return false;
      }
    }
    if (held) await options.onAnswered?.().catch(() => undefined);
    return true;
  };

  return {
    store,
    asking: () => running !== null && !givesWay(),
    async confirm(projectIds, options) {
      if (running) {
        if (!options.window || !givesWay()) return false;
        const { ended } = running;
        store.getState().answer("cancel");
        await ended;
        if (running) return false;
      }
      let end: () => void = () => undefined;
      running = { window: options.window, ended: new Promise<void>((resolve) => (end = resolve)) };
      try {
        return await run(projectIds, options);
      } finally {
        running = null;
        answered = null;
        store.setState({ question: null, busy: false });
        end();
      }
    },
  };
}

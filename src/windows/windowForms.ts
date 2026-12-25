// What is half-written in the Decision Inbox and Tasks windows is kept as drafts, as in the main
// window. This page only writes them: the main window takes them over when it ends, and at the next
// start.
import type { Ipc } from "../ipc/commands";
import { toIpcError } from "../ipc/errors";
import type { KeepAsk } from "../ipc/types";
import { formSource, NO_FORMS, type Forms } from "../session/formSource";
import { createDocumentsStore } from "../state/documentsStore";
import {
  createDraftKeeper,
  FORMS_KEY,
  windowDrafts,
  type DraftKeeper,
  type FormSource,
} from "../state/drafts";

interface WindowFormsDeps {
  ipc: Pick<Ipc, "draftsWrite" | "draftsDelete" | "sideWindowForms" | "sideWindowKept">;
  /** Those it shows; comments count always. */
  kinds: { answers?: Forms; tasks?: Forms };
  notify(text: string): void;
}

export interface WindowForms {
  open(projectId: string): void;
  /** Before the stores forget the project: what they drop then is not the user's doing. */
  close(projectId: string): void;
  follow(snapshot: { keepDrafts: boolean; keepAsked: KeepAsk | null }): void;
  /** Before the window closes. Resolves to the projects whose text would be lost. */
  settle(): Promise<string[]>;
}

interface Entry {
  key: string;
  forms: FormSource;
  keeper: DraftKeeper;
  text: string | null;
  settled: boolean;
  stop(): void;
}

/** These windows open no document. */
const noFile = () => Promise.reject(new Error("this window opens no files"));

export function createWindowForms(deps: WindowFormsDeps): WindowForms {
  const { ipc } = deps;
  const { answers = NO_FORMS, tasks = NO_FORMS } = deps.kinds;
  const entries = new Map<string, Entry>();
  let enabled = false;
  let asked = 0;

  let reported = "[]";
  const report = (): Promise<void> => {
    const drafts = [...entries].flatMap(([projectId, { key, text, settled }]) =>
      text === null ? [] : [{ projectId, key, settled }],
    );
    const now = JSON.stringify(drafts);
    if (now === reported) return Promise.resolve();
    reported = now;
    return ipc.sideWindowForms(drafts).catch(() => {
      reported = "";
    });
  };

  const isKept = async ({ forms, keeper }: Entry): Promise<boolean> =>
    forms.read() === null || (await keeper.keep()).forms;

  /** A comment is never asked about, as in the main window. */
  const isAskedAbout = (projectId: string): boolean =>
    [answers, tasks].some((kind) => Object.keys(kind.getState().keep(projectId)).length > 0);

  const answer = async ({ seq, projectId, discard }: KeepAsk) => {
    const entry = entries.get(projectId);
    let kept = true;
    if (entry && discard) await entry.keeper.discardWritten();
    else if (entry) kept = await isKept(entry);
    await ipc.sideWindowKept(seq, kept);
  };

  return {
    open(projectId) {
      const { keyOf, services } = windowDrafts(ipc);
      const forms = formSource(projectId, answers, tasks);
      const keeper = createDraftKeeper({
        projectId,
        docs: createDocumentsStore(
          projectId,
          { fsReadFile: noFile, fsWriteFile: noFile },
          deps.notify,
        ),
        forms,
        services,
        enabled,
        notify: deps.notify,
      });
      const entry: Entry = {
        key: keyOf(FORMS_KEY),
        forms,
        keeper,
        text: null,
        settled: false,
        stop: () => undefined,
      };
      entry.stop = forms.subscribe(() => {
        const text = forms.read();
        if (text === entry.text) return;
        entry.text = text;
        entry.settled = false;
        void report();
      });
      entries.set(projectId, entry);
    },
    close(projectId) {
      const entry = entries.get(projectId);
      if (!entry) return;
      entry.stop();
      entry.keeper.dispose();
      entries.delete(projectId);
      void report();
    },
    follow({ keepDrafts, keepAsked }) {
      if (keepDrafts !== enabled) {
        enabled = keepDrafts;
        for (const { keeper } of entries.values()) keeper.setEnabled(enabled);
      }
      if (!keepAsked || keepAsked.seq <= asked) return;
      asked = keepAsked.seq;
      answer(keepAsked).catch((e: unknown) =>
        deps.notify(`Kodare could not be told what is kept here: ${toIpcError(e).message}`),
      );
    },
    async settle() {
      const lost: string[] = [];
      for (const [projectId, entry] of entries) {
        entry.settled = (await isKept(entry)) || !isAskedAbout(projectId);
        if (!entry.settled) lost.push(projectId);
      }
      await report();
      return lost;
    },
  };
}

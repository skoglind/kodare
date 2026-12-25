// The half-written answers, task changes and comments of a project, as the one text the draft
// keeper keeps.
import type { StoreApi } from "zustand/vanilla";
import type { ViewId } from "../state/documents";
import type { FormSource } from "../state/drafts";
import { formTexts, formTextsOf, restoreFormTexts } from "../state/formTexts";
import { isRecord } from "../state/keptView";

export type Forms = Pick<
  StoreApi<{
    keep(projectId: string): Readonly<Record<string, unknown>>;
    /** Untrusted. */
    restore(projectId: string, saved: unknown): void;
  }>,
  "getState"
> & { subscribe(changed: () => void): () => void };

/** For the kind that a window does not show. */
export const NO_FORMS: Forms = {
  getState: () => ({ keep: () => ({}), restore: () => undefined }),
  subscribe: () => () => undefined,
};

const fields = (of: unknown): string =>
  Object.entries(isRecord(of) ? of : {})
    .flatMap(([name, value]) => {
      const text = Array.isArray(value) ? value.join(", ") : typeof value === "string" ? value : "";
      return text.trim() === "" ? [] : [`${name}: ${text}`];
    })
    .sort()
    .join("\n");

/** What the user wrote, in words; "" when nothing. What it was based on is left out. */
function written(kept: unknown): string {
  if (typeof kept === "string") return kept;
  if (!isRecord(kept)) return "";
  const questions = Object.entries(isRecord(kept.values) ? kept.values : {}).map(([id, value]) => {
    const text = fields(value);
    return text === "" ? "" : `${id}\n${text}`;
  });
  const note = typeof kept.note === "string" ? kept.note : "";
  return [fields(kept.fields), ...questions, note].filter((t) => t.trim() !== "").join("\n\n");
}

const ITEM = /(?:DEC|TASK)-\d{6}/;

/** A half-written answer, change or comment belongs to the view. */
export function hasBegun(projectId: string, view: ViewId, answers: Forms, tasks: Forms): boolean {
  const id = view.slice(view.indexOf(":") + 1);
  if ([answers, tasks].some((f) => written(f.getState().keep(projectId)[id]) !== "")) return true;
  return Object.keys(formTextsOf(projectId)).some((box) => {
    const of = box.split("\n")[0];
    return of === `view:${view}` || of === `comment:${id}`;
  });
}

export function formSource(projectId: string, answers: Forms, tasks: Forms): FormSource {
  return {
    read(unasked = false) {
      const all = {
        texts: formTextsOf(projectId),
        ...(unasked
          ? {}
          : {
              answers: answers.getState().keep(projectId),
              tasks: tasks.getState().keep(projectId),
            }),
      };
      const some = Object.values(all).some((part) => Object.keys(part).length > 0);
      return some ? JSON.stringify(all) : null;
    },
    restore(text) {
      let saved: unknown;
      try {
        saved = JSON.parse(text);
      } catch {
        saved = null;
      }
      if (!isRecord(saved)) return { ids: [], left: null };
      restoreFormTexts(projectId, saved.texts);
      answers.getState().restore(projectId, saved.answers);
      tasks.getState().restore(projectId, saved.tasks);
      const ids = new Set<string>();
      const left: string[] = [];
      const compare = (what: string, given: unknown, now: Readonly<Record<string, unknown>>) => {
        for (const [name, value] of Object.entries(isRecord(given) ? given : {})) {
          const text = written(value);
          if (text === "") continue;
          const id = ITEM.exec(name)?.[0];
          if (written(now[name]) !== text) left.push(`${what} ${id ?? name}\n\n${text}\n`);
          else if (id) ids.add(id);
        }
      };
      compare("Answer to", saved.answers, answers.getState().keep(projectId));
      compare("Change of", saved.tasks, tasks.getState().keep(projectId));
      compare("Comment on", saved.texts, formTextsOf(projectId));
      return { ids: [...ids], left: left.length > 0 ? left.join("\n") : null };
    },
    subscribe(changed) {
      const stop = [
        formTexts.subscribe(changed),
        answers.subscribe(changed),
        tasks.subscribe(changed),
      ];
      return () => stop.forEach((s) => s());
    },
  };
}

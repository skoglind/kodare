// What Claude Code knows of an answer given in Kodare, as far as this run of Kodare has seen it.
// Rust says what waits, as the Claude widget's "Not told yet", and what was told; about any other
// answer only that Kodare tells it.
import type { UntoldId } from "../../ipc/types";

export type Told = "waiting" | "told" | "skipped" | "willBe";

export interface AnswerTelling {
  /** What `of` says may be another now. */
  subscribe(listener: () => void): () => void;
  /** Null: not known. */
  of(projectId: string, answer: UntoldId & { answeredAt: string | null }): Told | null;
}

interface Queue {
  subscribe(listener: () => void): () => void;
  waiting(projectId: string): UntoldId[];
  told(projectId: string): UntoldId[];
  cancel(projectId: string): void;
}

/** For the Claude widget too: what is skipped there is known here. */
export function createAnswerTelling(
  queue: Queue,
  now: number = Date.now(),
): AnswerTelling & Queue & { forget(projectId: string): void } {
  const thisRun = since(now);
  const skipped = new Set<string>();
  const keyOf = (projectId: string, a: UntoldId) => `${projectId}\n${a.id}\n${a.version}`;
  return {
    of(projectId, answer) {
      const key = keyOf(projectId, answer);
      const same = (a: UntoldId) => a.id === answer.id && a.version === answer.version;
      if (queue.waiting(projectId).some(same)) return "waiting";
      if (queue.told(projectId).some(same)) return "told";
      if (skipped.has(key)) return "skipped";
      return thisRun(answer.answeredAt) ? "willBe" : null;
    },
    subscribe: (listener) => queue.subscribe(listener),
    waiting: (projectId) => queue.waiting(projectId),
    told: (projectId) => queue.told(projectId),
    cancel(projectId) {
      for (const a of queue.waiting(projectId)) skipped.add(keyOf(projectId, a));
      queue.cancel(projectId);
    },
    forget(projectId) {
      for (const key of skipped) if (key.startsWith(`${projectId}\n`)) skipped.delete(key);
    },
  };
}

/** For a window that cannot see the queue. */
export function untoldElsewhere(now: number = Date.now()): AnswerTelling {
  const thisRun = since(now);
  return {
    subscribe: () => () => undefined,
    of: (_, answer) => (thisRun(answer.answeredAt) ? "willBe" : null),
  };
}

/** Answer times are in whole seconds. */
function since(now: number) {
  const start = Math.floor(now / 1000) * 1000;
  return (iso: string | null) => iso !== null && Date.parse(iso) >= start;
}

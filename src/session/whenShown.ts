// A hidden project rests: what changes in it is looked at once, when it is shown.
import type { ProjectStoreApi } from "../state/projectStore";

/** `act` gets what was told since it last ran, each once. */
export function whenShown<T>(
  store: ProjectStoreApi,
  projectId: string,
  act: (told: ReadonlySet<T>) => void,
): { tell(items: Iterable<T>): void; stop(): void } {
  let waiting = new Set<T>();
  const look = () => {
    if (waiting.size === 0 || store.getState().activeId !== projectId) return;
    const told = waiting;
    waiting = new Set();
    act(told);
  };
  const stop = store.subscribe(look);
  return {
    tell(items) {
      for (const item of items) waiting.add(item);
      look();
    },
    stop,
  };
}

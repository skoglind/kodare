import { listed } from "./explorerActions";

interface BatchFailure {
  what: string;
  error: unknown;
  /** Absent when several failed. */
  path?: string;
}

/**
 * An item that throws is recorded and the rest go on. `describe` words the failure for one name, or
 * for "N items" with the list as `detail`.
 */
export async function runBatch<T, R>(
  items: readonly T[],
  op: (item: T) => Promise<R>,
  label: (item: T) => { name: string; path: string },
  describe: (subject: string, detail: string) => string,
): Promise<{ done: R[]; failure: BatchFailure | null }> {
  const done: R[] = [];
  const names: string[] = [];
  let error: unknown = null;
  let path = "";
  for (const item of items) {
    try {
      done.push(await op(item));
    } catch (e) {
      const l = label(item);
      names.push(l.name);
      error = e;
      path = l.path;
    }
  }
  if (names.length === 0) return { done, failure: null };
  if (names.length === 1) return { done, failure: { what: describe(names[0]!, ""), error, path } };
  return {
    done,
    failure: { what: describe(`${names.length} items`, ` (${listed(names)})`), error },
  };
}

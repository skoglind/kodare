// A set of listeners for one kind of event: the per-project channels between the composition root and the panels
// (folder and file changes, reveals, the active file).

export interface Listeners<T> {
  /** Adds `listener`; the returned function removes it. */
  add(listener: (value: T) => void): () => void;
  emit(value: T): void;
  readonly size: number;
  clear(): void;
}

export function createListeners<T>(): Listeners<T> {
  const set = new Set<(value: T) => void>();
  return {
    add(listener) {
      set.add(listener);
      return () => void set.delete(listener);
    },
    emit(value) {
      set.forEach((listener) => listener(value));
    },
    get size() {
      return set.size;
    },
    clear() {
      set.clear();
    },
  };
}

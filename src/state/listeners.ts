export interface Listeners<T> {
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

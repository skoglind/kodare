export const without = <T>(record: Readonly<Record<string, T>>, key: string): Record<string, T> => {
  const { [key]: _, ...rest } = record;
  return rest;
};

/**
 * `next(key)` starts a request and returns its `current()`, which is false once a newer request for
 * the key has started.
 */
export function latestPerKey(): (key: string) => () => boolean {
  const requests = new Map<string, number>();
  return (key) => {
    const n = (requests.get(key) ?? 0) + 1;
    requests.set(key, n);
    return () => requests.get(key) === n;
  };
}

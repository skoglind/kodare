// The newest read wins: a late answer of an older one is dropped. The data stays while a new read
// runs, an error until one succeeds.
import { useCallback, useEffect, useState } from "react";

export interface Read<T> {
  data: T | undefined;
  failed: boolean;
  error: unknown;
  again(): void;
}

export function useRead<T>(
  read: () => Promise<T>,
  deps: readonly unknown[],
  changes?: (listener: () => void) => (() => void) | undefined,
): Read<T> {
  const [state, setState] = useState<{ data: T | undefined; failed: boolean; error: unknown }>({
    data: undefined,
    failed: false,
    error: undefined,
  });
  const [tick, setTick] = useState(0);
  const again = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => changes?.(again), [changes, again]);
  useEffect(() => {
    let live = true;
    read().then(
      (data) => live && setState({ data, failed: false, error: undefined }),
      (error: unknown) => live && setState((s) => ({ data: s.data, failed: true, error })),
    );
    return () => {
      live = false;
    };
    // The caller names what the read depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  return { ...state, again };
}

// A run while busy is ignored. `done` gets the answer also when the component has left.
import { useRef, useState } from "react";
import { errorText } from "../ipc/errors";

export function useAction(textOf: (e: unknown) => string = errorText) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The state is one render behind: a second run in the same event would still see it idle.
  const running = useRef(false);
  const run = <T>(action: () => Promise<T>, done?: (answer: T) => void) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    void action()
      .then(done, (e: unknown) => setError(textOf(e)))
      .finally(() => {
        running.current = false;
        setBusy(false);
      });
  };
  return { busy, error, setError, run };
}

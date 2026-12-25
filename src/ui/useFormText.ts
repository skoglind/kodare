import { useCallback, useSyncExternalStore } from "react";
import { formText, formTexts, setFormText } from "../state/formTexts";

type Next = string | ((now: string) => string);

export function useFormText(projectId: string, box: string): [string, (next: Next) => void] {
  const text = useSyncExternalStore(formTexts.subscribe, () => formText(projectId, box));
  const set = useCallback(
    (next: Next) =>
      setFormText(projectId, box, typeof next === "string" ? next : next(formText(projectId, box))),
    [projectId, box],
  );
  return [text, set];
}

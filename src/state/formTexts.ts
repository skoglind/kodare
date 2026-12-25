// Comments and titles being written: outside their views, which a tab switch unmounts, and kept
// over a restart the way drafts are.
import { createStore } from "zustand/vanilla";
import { isRecord } from "./keptView";

type Texts = Readonly<Record<string, string>>;

/** By project, then by the box's own name. */
export const formTexts = createStore<Readonly<Record<string, Texts>>>(() => ({}));

export const formText = (projectId: string, box: string): string =>
  formTexts.getState()[projectId]?.[box] ?? "";

/** Empty: nothing is being written. */
export function setFormText(projectId: string, box: string, text: string): void {
  if (formText(projectId, box) === text) return;
  const { [box]: _, ...others } = formTexts.getState()[projectId] ?? {};
  formTexts.setState({ [projectId]: text === "" ? others : { ...others, [box]: text } });
}

export function forgetFormTexts(projectId: string): void {
  const { [projectId]: _, ...others } = formTexts.getState();
  formTexts.setState(others, true);
}

export const formTextsOf = (projectId: string): Texts => formTexts.getState()[projectId] ?? {};

/** What the user has written meanwhile stays. */
export function restoreFormTexts(projectId: string, saved: unknown): void {
  if (!isRecord(saved)) return;
  const texts = Object.entries(saved).filter(
    (e): e is [string, string] => typeof e[1] === "string",
  );
  formTexts.setState((s) => ({ [projectId]: { ...Object.fromEntries(texts), ...s[projectId] } }));
}

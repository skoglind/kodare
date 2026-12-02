// Settings fields typed into but not saved yet (T-INV-05, BL-08 / F-M9-A-01): a field saves on blur or Enter, so a
// window or project closed while the caret is still in a changed field would lose the value. Each such field is
// listed here; the close question asks about them with the documents (Save all saves them, Show goes to the field).
// Also the Settings tab a "Show" wants (Project or Global, RV-03 rest).
import { createStore } from "zustand/vanilla";

export type SettingsTab = "project" | "global";

export interface FieldDraft {
  /** The project whose Documents show the Settings view holding the field. */
  projectId: string;
  /** The tab the field is on. */
  tab: SettingsTab;
  label: string;
  /** Saves the typed value (the field's own save). */
  commit(): void;
  /** Puts the caret back into the field. */
  focus(): void;
}

export const fieldDrafts = createStore<{ drafts: Readonly<Record<string, FieldDraft>> }>(() => ({
  drafts: {},
}));

export function setFieldDraft(key: string, draft: FieldDraft | null): void {
  const { [key]: _old, ...rest } = fieldDrafts.getState().drafts;
  fieldDrafts.setState({ drafts: draft ? { ...rest, [key]: draft } : rest });
}

/** The unsaved fields of a project's Settings view. */
export function fieldDraftsOf(projectId: string): [string, FieldDraft][] {
  return Object.entries(fieldDrafts.getState().drafts).filter(([, d]) => d.projectId === projectId);
}

/** A section of the Settings view to scroll to (the heading's id), on tab `tab`; `focus` also moves the keyboard focus
 * to its heading (a statusbar field activated with the keyboard, T-INV-51). */
export interface SettingsSectionRequest {
  tab: SettingsTab;
  id: string;
  focus: boolean;
}

/** The Settings tab a "Show" asked for, per project, and the section to show there; the view switches to the tab,
 * scrolls to the section and clears each request. */
export const settingsTabRequest = createStore<{
  want: Readonly<Record<string, SettingsTab>>;
  section: Readonly<Record<string, SettingsSectionRequest>>;
}>(() => ({ want: {}, section: {} }));

export function requestSettingsTab(
  projectId: string,
  tab: SettingsTab,
  section?: { id: string; focus?: boolean },
): void {
  const s = settingsTabRequest.getState();
  settingsTabRequest.setState({
    want: { ...s.want, [projectId]: tab },
    section: section
      ? { ...s.section, [projectId]: { tab, id: section.id, focus: section.focus ?? false } }
      : s.section,
  });
}

export function clearSettingsTabRequest(projectId: string): void {
  const { [projectId]: _done, ...rest } = settingsTabRequest.getState().want;
  settingsTabRequest.setState({ want: rest });
}

export function clearSettingsSectionRequest(projectId: string): void {
  const { [projectId]: _done, ...rest } = settingsTabRequest.getState().section;
  settingsTabRequest.setState({ section: rest });
}

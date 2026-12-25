// The project's own choice in the Claude widget, and how it stands.
import { useStore } from "zustand";
import type { KeepGoing } from "../../ipc/types";
import type { GlobalSettingsStore } from "../../state/settingsStore";
import { useAgent } from "../../state/agents";
import { whenText } from "../../text/when";
import {
  keepGoingInfo,
  keepGoingOf,
  keepGoingOptions,
  keepGoingText,
} from "../../ui/settings/KeepGoingSection";
import { UNTIL_TRUSTED } from "../../ui/settings/OwnChoice";
import type { ProjectSettingsServices } from "../../ui/settings/ProjectSettings";
import { useTrusted } from "../../ui/useTrusted";
import type { KeepGoingStore } from "./following";
import { OwnRow } from "./OwnRow";

export interface KeepGoingDeps {
  store: KeepGoingStore;
  global: GlobalSettingsStore;
  project: Pick<ProjectSettingsServices, "store" | "write" | "trust">;
}

function standing(view: KeepGoing | undefined, now: Date): string | null {
  if (!view) return null;
  const asked = view.askedAt === null ? null : `Asked ${whenText(view.askedAt, now)}`;
  switch (view.why) {
    case "nothingCame":
      return `${asked}: it waits for you`;
    case "most":
      return `Asked ${view.inRow} times: it waits for you`;
    case "usage":
      return "Not asked: the usage rules hold it";
    case "noTasks":
      return "Not asked: the project has no tasks";
    case "done":
      return "Not asked: no task is left for it";
    default:
      return asked && `${asked} (${view.inRow} in a row)`;
  }
}

export function KeepGoingHere({ projectId, deps }: { projectId: string; deps: KeepGoingDeps }) {
  const { name } = useAgent(projectId);
  const all = useStore(deps.global, (s) => s.settings?.claude.keepGoingAfterMinutes);
  const shared = useStore(deps.project.store, (s) => s.byProject[projectId]?.shared ?? null);
  const trusted = useTrusted(deps.project.trust, projectId);
  const view = useStore(deps.store, (s) => s.byProject[projectId]);
  if (all === undefined || shared === null) return null;
  const own = shared.keepGoingAfterMinutes;
  const standingNow = () => (trusted ? standing(view, new Date()) : UNTIL_TRUSTED);
  return (
    <OwnRow
      projectId={projectId}
      project={deps.project}
      setting="claude.keepGoingAfterMinutes"
      label="Keep going"
      info={keepGoingInfo(name)}
      own={own}
      all={keepGoingText(all)}
      options={keepGoingOptions(own)}
      valueOf={keepGoingOf}
      note={(own ?? all) === "off" ? null : standingNow()}
    />
  );
}

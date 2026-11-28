// The Settings view's project parts (D-103): settings kept in the project's own `.kodare/settings.json`, for the
// project whose Settings tab this is — the GitHub widget's choices. Saved as they change, against the file as last
// read; a file changed on disk meanwhile is refused and said so (as the global settings, AC-M9-03).
import { useEffect, useState } from "react";
import { useStore } from "zustand";
import { toIpcError } from "../../ipc/errors";
import type {
  ProjectSettingPatch,
  ProjectWritableSetting,
  ShareableSetting,
} from "../../ipc/types";
import type { KodareMdDrafts } from "../../state/kodareMdDrafts";
import type { ProjectTrustStore } from "../../state/projectTrust";
import type { AiwsServices } from "../../session/aiwsActions";
import type { DecisionAutoStore } from "../../state/decisionAuto";
import { TRUST_MEANS } from "../documents/TrustNotice";
import { DEFAULT_GITHUB_PREFS, type ProjectSettingsStore } from "../../state/projectSettingsStore";
import { visible } from "../../widgets/git/visible";
import { Check, Field, type SaveState } from "./GeneralSettings";
import type { WidgetKey, WidgetScope } from "./widgetScope";

export interface ProjectSettingsServices {
  store: ProjectSettingsStore;
  /** The project's name, for the heading. */
  name(projectId: string): string;
  /** Writes; resolves when the store shows the written file. */
  write(projectId: string, patch: ProjectSettingPatch[], baseline: string | null): Promise<void>;
  /** The projects' KODARE.md texts (D-107, RV-03); without it the view does not offer it. */
  kodareMd?: KodareMdDrafts;
  /** Whether the user trusts each project (D-135); without it the view does not offer it. */
  trust?: ProjectTrustStore;
  /** The project's AI workspace: status and actions (T-M5-08); without it the section shows the folder field only. */
  aiws?: AiwsServices;
  /** Decisions' auto mode (T-M7-04, D-165): the level and countdown, in Kodare's own config; without it not offered. */
  decisionAuto?: DecisionAutoStore;
  /** Moves shareable keys from `.kodare/settings.json` into `.kodare/config.json` (Q2, D-147); resolves when the store
   * shows the files. Without it the move is not offered. */
  share?(projectId: string, keys: ShareableSetting[], baseline: string | null): Promise<void>;
  /** Adds the `config.json` exception to `.kodare/.gitignore` after the user saw `current` (Q2, D-147). */
  gitignoreShare?(projectId: string, current: string | null): Promise<void>;
}

/**
 * "Trust this project" (D-135, T-TRUST-01): the state, bound to the project's canonical root, and Trust / Revoke —
 * the user's explicit action; the project's own files cannot change it. Revoking brings the gates back at once.
 */
export function ProjectTrustControl({
  projectId,
  trust,
}: {
  projectId: string;
  trust: ProjectTrustStore;
}) {
  const entry = useStore(trust, (s) => s.byProject[projectId]);
  useEffect(() => {
    trust.getState().load(projectId);
  }, [trust, projectId]);
  if (!entry || entry.kind === "loading") return <p className="settings__note">…</p>;
  if (entry.kind === "error")
    return (
      <p className="settings__status settings__status--error" role="alert">
        Could not read whether the project is trusted: {visible(entry.message)}
      </p>
    );
  return (
    <div className="settings__trust">
      <p className="settings__note">{TRUST_MEANS}</p>
      <p className="settings__note" role="status">
        {entry.trusted ? (
          <>
            Trusted at <code>{visible(entry.root)}</code>.
          </>
        ) : (
          <>Not trusted: pages wait for Run page, links and the project's own sites ask first.</>
        )}
      </p>
      <div className="settings__actions">
        <button
          type="button"
          disabled={entry.busy}
          onClick={() => void trust.getState().set(projectId, !entry.trusted)}
        >
          {entry.trusted ? "Revoke trust" : "Trust this project"}
        </button>
        {entry.error && (
          <span className="settings__status settings__status--error" role="alert">
            {visible(entry.error)}
          </span>
        )}
      </div>
    </div>
  );
}

/** The GitHub widget's settings, kept per project (D-103): shown inside the GitHub widget's subgroup. */
export function ProjectGithubSettings({
  projectId,
  services,
}: {
  projectId: string;
  services: ProjectSettingsServices;
}) {
  const entry = useStore(services.store, (s) => s.byProject[projectId]);
  const github = entry?.github ?? DEFAULT_GITHUB_PREFS;
  const [status, setStatus] = useState<{ error: boolean; text: string } | null>(null);
  const put = (key: ProjectWritableSetting, value: boolean) => {
    setStatus({ error: false, text: "Saving…" });
    services
      .write(
        projectId,
        [{ key, value }],
        services.store.getState().byProject[projectId]?.version ?? null,
      )
      .then(
        () => setStatus({ error: false, text: "Saved in the project." }),
        (e: unknown) => {
          const err = toIpcError(e);
          setStatus({
            error: true,
            text:
              err.kind === "Changed"
                ? `${err.message}. The view now shows the file as it is; change the value again.`
                : `Could not save ${key}: ${err.message}`,
          });
        },
      );
  };
  return (
    <div
      className="settings__project"
      aria-label={`GitHub settings of ${services.name(projectId)}`}
    >
      <p className="settings__note">
        For {visible(services.name(projectId))} on this machine (its{" "}
        <code>.kodare/settings.json</code>):
      </p>
      <Check
        label="Show notifications"
        value={github.notifications}
        onSave={(v) => put("workspace.github.notifications", v)}
      />
      <Check
        label="Show the owner in repository names"
        hint="off: hello#7 instead of octo/hello#7"
        value={github.showOwner}
        onSave={(v) => put("workspace.github.showOwner", v)}
      />
      {status && (
        <p
          className={`settings__status${status.error ? " settings__status--error" : ""}`}
          role={status.error ? "alert" : "status"}
        >
          {status.text}
        </p>
      )}
    </div>
  );
}

/**
 * The project's KODARE.md (instructions for AI agents, in the project root) as a text area: read when shown (an edited
 * text is kept instead, RV-03) or reloaded, written with Save against the version read — a file changed on disk
 * meanwhile is not overwritten (ADR-0004); the text stays, and Reload shows the file as it is. The text lives in
 * `drafts` (state/kodareMdDrafts.ts), not here: a tab switch or closing Settings keeps it, and closing the project or
 * the window asks about it.
 */
export function KodareMdEditor({
  projectId,
  drafts,
}: {
  projectId: string;
  drafts: KodareMdDrafts;
}) {
  const state = useStore(drafts, (s) => s.byProject[projectId]);
  useEffect(() => {
    drafts.getState().load(projectId);
  }, [drafts, projectId]);
  if (!state || state.kind === "loading") return <p className="settings__note">…</p>;
  if (state.kind === "error")
    return (
      <p className="settings__status settings__status--error" role="alert">
        Could not read KODARE.md: {visible(state.message)}
      </p>
    );
  const dirty = state.draft !== state.saved;
  const { busy, note } = state;
  return (
    <div className="settings__md">
      {state.baseline === null && state.saved === "" && (
        <p className="settings__note">The project has no KODARE.md yet; Save creates it.</p>
      )}
      <textarea
        className="settings__md-text"
        aria-label="KODARE.md"
        spellCheck={false}
        rows={16}
        value={state.draft}
        disabled={busy}
        onChange={(e) => drafts.getState().edit(projectId, e.target.value)}
      />
      <div className="settings__actions">
        <button
          type="button"
          disabled={busy || !dirty}
          onClick={() => void drafts.getState().save(projectId)}
        >
          Save
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => drafts.getState().load(projectId, true)}
        >
          Reload
        </button>
        {dirty && !note && <span className="settings__status">Not saved.</span>}
        {note && (
          <span
            className={`settings__status${note.error ? " settings__status--error" : ""}`}
            role={note.error ? "alert" : "status"}
          >
            {note.text}
          </span>
        )}
      </div>
    </div>
  );
}

/** The Agents widget's choices (D-109): how many, and finished ones; the project's own in a project's Settings. */
export function AgentsChoices({
  scope,
  onState,
}: {
  scope: WidgetScope;
  onState(s: SaveState): void;
}) {
  const s = scope.settings;
  if (!s) return null;
  const put = (key: WidgetKey, value: unknown) => {
    onState({ kind: "saving" });
    void scope.save([{ key, value }]).then(onState);
  };
  return (
    <>
      <Field
        label="Agents shown at most"
        hint="1–100"
        kind="number"
        min={1}
        max={100}
        value={String(s.workspace.agents.max)}
        onSave={(v) => {
          const n = Number(v);
          if (v.trim() === "" || !Number.isInteger(n))
            onState({ kind: "failed", message: "workspace.agents.max must be a whole number" });
          else put("workspace.agents.max", n);
        }}
      />
      <Check
        label="Show finished agents"
        value={s.workspace.agents.showCompleted}
        onSave={(v) => put("workspace.agents.showCompleted", v)}
      />
    </>
  );
}

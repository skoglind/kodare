// The Settings view's project parts (D-103): settings kept in the project's own `.kodare/settings.json`, for the
// project whose Settings tab this is — the GitHub widget's choices. Saved as they change, against the file as last
// read; a file changed on disk meanwhile is refused and said so (as the global settings, AC-M9-03).
import { useEffect, useState } from "react";
import { useStore } from "zustand";
import type {
  GithubRepos,
  ProjectSettingPatch,
  ProjectWritableSetting,
  ShareableSetting,
} from "../../ipc/types";
import { toIpcError } from "../../ipc/errors";
import type { KodareMdDrafts } from "../../state/kodareMdDrafts";
import type { ProjectTrustStore } from "../../state/projectTrust";
import type { AiwsServices } from "../../session/aiwsActions";
import type { DecisionAutoStore } from "../../state/decisionAuto";
import { TRUST_MEANS } from "../documents/TrustNotice";
import { KodareSection } from "../integration/KodareSection";
import type { ManagedFileServices } from "../integration/ClaudeMdSection";
import type { IntegrationViewServices } from "../integration/IntegrationSection";
import { DEFAULT_GITHUB_PREFS, type ProjectSettingsStore } from "../../state/projectSettingsStore";
import { visible } from "../../widgets/git/visible";
import {
  Check,
  failedMessage,
  Field,
  Note,
  Row,
  type OnState,
  type SaveState,
} from "./GeneralSettings";
import type { WidgetKey, WidgetScope } from "./widgetScope";
import { useStatusNote } from "./statusNote";

export interface ProjectSettingsServices {
  store: ProjectSettingsStore;
  /** The project's name, for the heading. */
  name(projectId: string): string;
  /** Writes; resolves when the store shows the written file. */
  write(projectId: string, patch: ProjectSettingPatch[], baseline: string | null): Promise<void>;
  /** The projects' KODARE.md texts (D-107, RV-03); without it the view does not offer it. */
  kodareMd?: KodareMdDrafts;
  /** Opens the project's KODARE.md in Documents (DEC-000040 `kodare_md`); without it Settings offers no Open. */
  openKodareMd?(projectId: string): Promise<void>;
  /** The project's CLAUDE.md with Kodare's block (TASK-000070); without it the view does not offer it. */
  claudeMd?: ManagedFileServices;
  /** Kodare's parts of the project in one view (TASK-000071, REQ-INT-06); without it the view is not shown. */
  integration?: IntegrationViewServices;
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
  /** Shares exactly `shared` of `.kodare/` in Git in the Kodare layout, after the user saw `current` (TASK-000078). */
  layoutShare?(projectId: string, shared: string[], current: string | null): Promise<void>;
  /** The github.com repositories of the Git repositories under the project (`github_repositories`, TASK-000031);
   * without it the GitHub settings offer no repositories to tick. */
  githubRepositories?(projectId: string): Promise<GithubRepos>;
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
      {/* TASK-000089: the state and its button as one settings row; what trust means behind the "?". */}
      <Row
        label="This project"
        hint={
          entry.trusted
            ? `Trusted at ${visible(entry.root)}`
            : "Not trusted: pages wait for Run page; links and the project's own sites ask first"
        }
        live
        more={TRUST_MEANS}
      >
        <button
          type="button"
          disabled={entry.busy}
          onClick={() => void trust.getState().set(projectId, !entry.trusted)}
        >
          {entry.trusted ? "Revoke trust" : "Trust this project"}
        </button>
      </Row>
      {entry.error && (
        <p className="settings__status settings__status--error" role="alert">
          {visible(entry.error)}
        </p>
      )}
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
  const [status, setStatus] = useStatusNote<{ error: boolean; text: string }>();
  const put = (key: ProjectWritableSetting, value: unknown) => {
    setStatus({ error: false, text: "Saving…" });
    services
      .write(
        projectId,
        [{ key, value }],
        services.store.getState().byProject[projectId]?.version ?? null,
      )
      .then(
        () => setStatus({ error: false, text: "Saved." }),
        (e: unknown) => setStatus({ error: true, text: failedMessage(e) }),
      );
  };
  return (
    <div
      className="settings__project"
      aria-label={`GitHub settings of ${services.name(projectId)}`}
    >
      <p className="settings__note">For {visible(services.name(projectId))} on this machine.</p>
      <Check
        label="Show notifications"
        value={github.notifications}
        onSave={(v) => put("workspace.github.notifications", v)}
      />
      <Check
        label="Show the owner in repository names"
        hint="Off: hello#7 instead of octo/hello#7"
        value={github.showOwner}
        onSave={(v) => put("workspace.github.showOwner", v)}
      />
      {services.githubRepositories && (
        <GithubRepoChoices
          projectId={projectId}
          read={services.githubRepositories}
          ticked={github.repos ?? null}
          onSave={(repos) => put("workspace.github.repos", repos)}
        />
      )}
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

/** The most repositories the GitHub widget asks for in one project (`GITHUB_REPOS_MAX` in the backend). */
export const GITHUB_REPOS_MAX = 5;

const sameRepo = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Where a repository was found, for its hint: "the project folder", "libs/core", … */
function foldersText(folders: string[]): string {
  return folders.map((f) => (f === "" ? "the project folder" : visible(f))).join(", ");
}

/**
 * The repositories the GitHub widget asks for (TASK-000031, `workspace.github.repos`): a checkbox for each github.com
 * repository of the Git repositories found under the project folder, the root's ticked while the key is unset (the
 * widget's default). A tick or untick writes the whole list; "Use the project folder's own" removes the key. A ticked
 * repository no longer found is still listed, to untick. At most [`GITHUB_REPOS_MAX`]: the widget reads each one's
 * notifications every few minutes, and GitHub limits how often.
 */
export function GithubRepoChoices({
  projectId,
  read,
  ticked,
  onSave,
}: {
  projectId: string;
  read(projectId: string): Promise<GithubRepos>;
  /** `workspace.github.repos` as read; null: unset (the root's). */
  ticked: string[] | null;
  onSave(repos: string[] | null): void;
}) {
  const [found, setFound] = useState<GithubRepos | { kind: "error"; message: string } | null>(null);
  const [reads, setReads] = useState(0);
  useEffect(() => {
    let live = true;
    setFound(null);
    read(projectId).then(
      (r) => {
        if (live) setFound(r);
      },
      (e: unknown) => {
        if (live) setFound({ kind: "error", message: toIpcError(e).message });
      },
    );
    return () => {
      live = false;
    };
  }, [read, projectId, reads]);
  const again = (
    <button type="button" onClick={() => setReads((n) => n + 1)}>
      Look again
    </button>
  );
  const heading = <h5 className="settings__subtitle">Repositories</h5>;
  if (found === null)
    return (
      <div className="settings__github-repos">
        {heading}
        <p className="settings__note">Looking for Git repositories under the project folder…</p>
      </div>
    );
  if (found.kind !== "found")
    return (
      <div className="settings__github-repos">
        {heading}
        <p className="settings__status settings__status--error" role="alert">
          {found.kind === "gitMissing"
            ? "Git was not found on PATH: the repositories' remotes cannot be read."
            : `Could not look for repositories: ${visible(found.message)}`}
        </p>
        <div className="settings__actions">{again}</div>
      </div>
    );
  const current = ticked ?? found.repos.filter((r) => r.root).map((r) => r.repo);
  const isTicked = (repo: string) => current.some((t) => sameRepo(t, repo));
  const gone = (ticked ?? []).filter((t) => !found.repos.some((r) => sameRepo(r.repo, t)));
  const full = current.length >= GITHUB_REPOS_MAX;
  const toggle = (repo: string, on: boolean) =>
    onSave(on ? [...current, repo] : current.filter((t) => !sameRepo(t, repo)));
  const box = (repo: string, hint: string) => {
    const on = isTicked(repo);
    return (
      <label key={repo.toLowerCase()} className="settings__row">
        <span className="settings__label">
          {visible(repo)}
          <span className="settings__hint">{hint}</span>
        </span>
        <span className="settings__control">
          <input
            type="checkbox"
            aria-label={`Show ${visible(repo)}`}
            checked={on}
            disabled={!on && full}
            onChange={(e) => toggle(repo, e.target.checked)}
          />
        </span>
      </label>
    );
  };
  return (
    <div className="settings__github-repos">
      {heading}
      <Note
        about="Repositories"
        more={`Each one is asked for its notifications every few minutes, and GitHub limits how often. Found in the Git repositories under the project folder${ticked === null ? "; until you tick others, the project folder's own is shown" : ""}.`}
      >
        The pull requests, issues and notifications of the ticked repositories, at most{" "}
        {GITHUB_REPOS_MAX}.
      </Note>
      {found.repos.length === 0 && gone.length === 0 ? (
        <p className="settings__note">
          No Git repository under the project has a github.com remote.
        </p>
      ) : (
        <div role="group" aria-label="GitHub repositories to show">
          {found.repos.map((r) => box(r.repo, `in ${foldersText(r.folders)}`))}
          {gone.map((t) => box(t, "no longer found under the project: not shown"))}
        </div>
      )}
      {found.truncated && (
        <p className="settings__note">
          The search stopped at its limits (4 folders deep, 24 repositories): a repository further
          down may be missing.
        </p>
      )}
      {found.unreadable > 0 && (
        <p className="settings__note">
          Git could not read the remotes of {found.unreadable}{" "}
          {found.unreadable === 1 ? "repository" : "repositories"}.
        </p>
      )}
      <div className="settings__actions">
        {ticked !== null && (
          <button type="button" onClick={() => onSave(null)}>
            Use the project folder&apos;s own
          </button>
        )}
        {again}
      </div>
    </div>
  );
}

/**
 * The project's KODARE.md (instructions for AI agents, in the project root) in Settings (DEC-000040 `kodare_md`):
 * Kodare's section — its state, and adding or updating it, written at once against the version read (a file changed
 * on disk meanwhile is not overwritten, ADR-0004) — and "Open in Documents" for the rest of the text, which Documents
 * edits (with its backups and search). Read when shown; Check again reads it again.
 */
export function KodareMdSettings({
  projectId,
  drafts,
  open,
}: {
  projectId: string;
  drafts: KodareMdDrafts;
  /** Opens the project's KODARE.md in Documents; without it there is no Open. */
  open?(projectId: string): Promise<void>;
}) {
  const state = useStore(drafts, (s) => s.byProject[projectId]);
  const [failed, setFailed] = useState<string | null>(null);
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
  const missing = state.baseline === null;
  const { busy } = state;
  return (
    <div className="settings__md">
      {missing && (
        <p className="settings__note">
          The project has no KODARE.md yet; adding Kodare&apos;s section creates it.
        </p>
      )}
      <KodareSection projectId={projectId} drafts={drafts} />
      <div className="settings__actions">
        {open && (
          <button
            type="button"
            disabled={busy || missing}
            onClick={() => {
              setFailed(null);
              open(projectId).catch((e: unknown) =>
                setFailed(`Could not open KODARE.md: ${toIpcError(e).message}`),
              );
            }}
          >
            Open in Documents
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => drafts.getState().load(projectId, true)}
        >
          Check again
        </button>
        {failed && (
          <span className="settings__status settings__status--error" role="alert">
            {visible(failed)}
          </span>
        )}
      </div>
    </div>
  );
}

/** The Agents widget's choices (D-109): how many, and finished ones; the project's own in a project's Settings. */
export function AgentsChoices({ scope, onState }: { scope: WidgetScope; onState: OnState }) {
  const s = scope.settings;
  if (!s) return null;
  /** Saves `key`; the outcome is said next to its control (SET-03). */
  const put = (key: WidgetKey, value: unknown): Promise<SaveState> => {
    onState({ kind: "saving" }, key);
    return scope.save([{ key, value }]).then((state) => {
      onState(state, key);
      return state;
    });
  };
  return (
    <>
      <Field
        label="Agents shown at most"
        hint="1–100"
        kind="number"
        min={1}
        max={100}
        at="workspace.agents.max"
        value={String(s.workspace.agents.max)}
        onSave={(v) => {
          const n = Number(v);
          if (v.trim() !== "" && Number.isInteger(n)) return put("workspace.agents.max", n);
          const state: SaveState = { kind: "failed", message: "Not saved: must be a whole number" };
          onState(state, "workspace.agents.max");
          return Promise.resolve(state);
        }}
      />
      <Check
        label="Show finished agents"
        at="workspace.agents.showCompleted"
        value={s.workspace.agents.showCompleted}
        onSave={(v) => void put("workspace.agents.showCompleted", v)}
      />
    </>
  );
}

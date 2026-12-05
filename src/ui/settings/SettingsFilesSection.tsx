// Settings › Advanced › Settings file(s) (SET-05, TASK-000112): where Kodare's settings files are — the global one and,
// in a project's tab, the project's two — one row each, with Open (a project's file, in Documents), Copy (the path)
// and Show in file manager. The keys that run programs stay hand-edited (D-077); this is how their file is found (the
// global one is outside every project, so the Explorer cannot show it, nor Documents open it).
import { useCallback, useEffect, useRef, useState } from "react";
import { toIpcError } from "../../ipc/errors";
import type { SettingsFile, SettingsFileKind, SettingsFiles } from "../../ipc/types";
import { visible } from "../../widgets/git/visible";
import { Note, Sub } from "./GeneralSettings";
import { PathText } from "./PathText";
import { useStatusNote } from "./statusNote";

/** The global file's keys with no control in Settings (D-077, DEC-000040, DEC-000051), each with its default. */
const HAND_KEYS =
  "Changed in this file by hand: the keys that run programs (terminal.shell, claude.path, claude.autoInstall), " +
  "Claude Code start arguments other than --model, --effort, --permission-mode and --verbose (claude.args), " +
  "terminal.prompt, terminal.focusReturn (true), claude.pollSeconds (15) and claude.pollUnfocusedSeconds (the " +
  "Agents widget's refresh), workspace.agents.max (10), jira.refreshMinutes (5; a project's file may set the last " +
  "two too), aiWorkspace.defaultDirectory (unset: new projects get the .kodare/ layout) and integration.autoInstall " +
  "(false). The decisions' auto-mode countdown is countdownSeconds in decisions-auto.json beside this file.";

export interface SettingsFilesServices {
  /** Where the files are: the global one and, with `projectId`, that project's two (`settings_files`). */
  list(projectId?: string): Promise<SettingsFiles>;
  /** Shows one in the system file manager (`settings_reveal`); refused while it does not exist. */
  reveal(which: SettingsFileKind, projectId?: string): Promise<void>;
  /** Puts a text on the system clipboard. */
  copy(text: string): Promise<void>;
  /** Opens a file of the project (a path relative to its root) in Documents; without it there is no Open. */
  open?(projectId: string, path: string): Promise<void>;
}

/** The project files' paths relative to the root (`settings::project_settings_path`, `shared_config_path`). */
const PROJECT_PATHS: Record<"project" | "shared", string> = {
  project: ".kodare/settings.json",
  shared: ".kodare/config.json",
};

const NAMES: Record<SettingsFileKind, string> = {
  global: "Global settings",
  project: "This project, this machine",
  shared: "This project, shared",
};

export function SettingsFilesSection({
  files,
  projectId,
}: {
  files: SettingsFilesServices;
  /** The project whose two files are listed; without it, the global file. */
  projectId?: string;
}) {
  const [list, setList] = useState<SettingsFiles | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useStatusNote<{ at: SettingsFileKind; ok: boolean; text: string }>();
  // Only the newest answer is shown.
  const asked = useRef(0);
  const load = useCallback(() => {
    const n = ++asked.current;
    files.list(projectId).then(
      (l) => {
        if (n !== asked.current) return;
        setList(l);
        setError(null);
      },
      (e: unknown) => n === asked.current && setError(toIpcError(e).message),
    );
  }, [files, projectId]);
  useEffect(load, [load]);
  const kinds: SettingsFileKind[] = projectId === undefined ? ["global"] : ["project", "shared"];
  const act = (at: SettingsFileKind, run: () => Promise<void>, done: string | null) => {
    setNote(null);
    run().then(
      () => {
        if (done !== null) setNote({ at, ok: true, text: done });
        load();
      },
      (e: unknown) => {
        setNote({ at, ok: false, text: toIpcError(e).message });
        load();
      },
    );
  };
  const row = (kind: SettingsFileKind, file: SettingsFile) => {
    const name = NAMES[kind];
    const relative = kind === "global" ? null : PROJECT_PATHS[kind];
    // TASK-000112 (DEC-000051): one row per file, its path shortened in the middle with Copy.
    return (
      <div key={kind} className="settings__row settings__file" role="group" aria-label={name}>
        <span className="settings__label">
          <span className="settings__label-line">{kind === "global" ? "settings.json" : name}</span>
          <span className="settings__hint">
            <PathText path={file.path} name={name} copy={files.copy} />
          </span>
          {!file.exists && (
            <span
              className="settings__hint"
              title="Kodare creates it when a setting there is first changed."
            >
              not created yet
            </span>
          )}
        </span>
        <span className="settings__control">
          {files.open && projectId !== undefined && relative !== null && (
            <button
              type="button"
              aria-label={`Open ${name}`}
              disabled={!file.exists}
              onClick={() => act(kind, () => files.open!(projectId, relative), null)}
            >
              Open
            </button>
          )}
          <button
            type="button"
            aria-label={`Show ${name} in the file manager`}
            disabled={!file.exists}
            onClick={() => act(kind, () => files.reveal(kind, projectId), null)}
          >
            Show in file manager
          </button>
        </span>
        {note?.at === kind && (
          <span
            className={`settings__status settings__row-status${note.ok ? "" : " settings__status--error"}`}
            role={note.ok ? "status" : "alert"}
          >
            {visible(note.text)}
          </span>
        )}
      </div>
    );
  };
  return (
    <Sub
      id={projectId === undefined ? "settings-files" : "settings-project-files"}
      title={projectId === undefined ? "Settings file" : "Settings files"}
    >
      {projectId === undefined ? (
        <Note about="the keys changed by hand" more={HAND_KEYS}>
          Every setting is kept here; a few keys only by hand.
        </Note>
      ) : (
        <p className="settings__note">
          config.json is shared with the project (committed); settings.json stays on this machine.
        </p>
      )}
      {error !== null && (
        <p className="settings__status settings__status--error" role="alert">
          Could not find the settings files: {visible(error)}
        </p>
      )}
      {list === null && error === null && <p className="settings__note">…</p>}
      {list && (
        <div className="settings__files">
          {kinds.map((kind) => {
            const file = list[kind];
            return file ? row(kind, file) : null;
          })}
        </div>
      )}
      {list && kinds.every((k) => list[k] === null) && (
        <p className="settings__note">
          No settings folder is usable (neither XDG_CONFIG_HOME nor HOME).
        </p>
      )}
    </Sub>
  );
}

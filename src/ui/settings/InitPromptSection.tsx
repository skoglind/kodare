// Settings › Global › Advanced › Initialization prompt (TASK-000072, TASK-000112, REQ-INIT-02, AC-M8-10): which
// prompt Kodare gives Claude Code when a project's AI workspace is initialized — the bundled one or the user's own copy
// in Kodare's config folder — with Customize (creates the copy only when it is missing), Show in file manager, Copy
// path and Reset to bundled (the copy is moved aside, never deleted). A newer bundled version is reported, never
// applied to the copy. The prompt is never read from a project (REQ-INIT-03).
import { useCallback, useEffect, useRef, useState } from "react";
import { toIpcError } from "../../ipc/errors";
import type { InitPromptStatus } from "../../ipc/types";
import { visible } from "../../widgets/git/visible";
import { Sub } from "./GeneralSettings";
import { middleEllipsis } from "./PathText";
import { useStatusNote } from "./statusNote";

export interface InitPromptServices {
  status(): Promise<InitPromptStatus>;
  /** Creates the user's copy from the bundled prompt when it is missing. */
  customize(): Promise<InitPromptStatus>;
  /** Moves the user's copy aside; where it was kept (null: there was none). */
  reset(): Promise<string | null>;
  /** Shows the copy in the system file manager. */
  reveal(): Promise<void>;
  /** Puts a text on the system clipboard. */
  copy(text: string): Promise<void>;
  /** Opens the user's copy in Documents of the shown project (TASK-000076, AC-M8-10); without it not offered. */
  open?(): void;
}

type Note = { ok: boolean; text: string };

export function InitPromptSection({ prompt }: { prompt: InitPromptServices }) {
  const [status, setStatus] = useState<InitPromptStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useStatusNote<Note>();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  // Only the newest answer is shown.
  const asked = useRef(0);
  const load = useCallback(() => {
    const n = ++asked.current;
    prompt.status().then(
      (s) => {
        if (n !== asked.current) return;
        setStatus(s);
        setError(null);
      },
      (e: unknown) => n === asked.current && setError(toIpcError(e).message),
    );
  }, [prompt]);
  useEffect(load, [load]);

  const act = <T,>(run: () => Promise<T>, done: (value: T) => string | null) => {
    setNote(null);
    setBusy(true);
    run().then(
      (value) => {
        setBusy(false);
        const text = done(value);
        if (text !== null) setNote({ ok: true, text });
        load();
      },
      (e: unknown) => {
        setBusy(false);
        setNote({ ok: false, text: toIpcError(e).message });
        load();
      },
    );
  };

  const customize = () =>
    act(
      () => prompt.customize(),
      (s) => {
        // AC-M8-10: the copy opens in Documents, saved with a backup like any file.
        if (s.customized) prompt.open?.();
        return `Your copy is ready${s.copyPath ? ` at ${s.copyPath}` : ""}${
          prompt.open ? " and open in Documents" : ""
        }. Kodare uses it from now on.`;
      },
    );
  const reset = () => {
    setConfirming(false);
    act(
      () => prompt.reset(),
      (kept) =>
        kept === null
          ? "There was no copy; the bundled prompt is in use."
          : `The bundled prompt is in use again. Your copy was kept as ${kept}.`,
    );
  };

  return (
    <Sub
      id="settings-init-prompt"
      title="Initialization prompt"
      more={
        "Kodare bundles general instructions; Customize makes your own copy in Kodare's config folder, which is " +
        "used instead from then on and is never replaced by Kodare. The prompt is never read from a project."
      }
    >
      <p className="settings__note">
        What Kodare gives Claude Code when you initialize a project&apos;s AI workspace.
      </p>
      {error !== null && (
        <p className="settings__status settings__status--error" role="alert">
          Could not read the initialization prompt's state: {visible(error)}
        </p>
      )}
      {status === null && error === null && <p className="settings__note">…</p>}
      {status && (
        <>
          <p className="settings__note" data-testid="init-prompt-state">
            {status.customized
              ? `In use: your copy, made from ${
                  status.copyVersion === null
                    ? "an unknown version"
                    : `version ${status.copyVersion}`
                }.`
              : `In use: the bundled prompt, version ${status.bundledVersion}.`}
          </p>
          {status.customized && status.copyPath !== null && (
            <p className="settings__note">
              <code className="settings__path-text" title={visible(status.copyPath)}>
                {middleEllipsis(visible(status.copyPath))}
              </code>
            </p>
          )}
          {status.newerBundled && (
            <p className="settings__status" role="status">
              Kodare now bundles version {status.bundledVersion}. Your copy stays as it is; to start
              from the new version, Reset to bundled (your copy is kept aside) and Customize again.
            </p>
          )}
          {status.problem !== null && (
            <p className="settings__status settings__status--error" role="alert">
              Your copy cannot be used, so initialization is refused until it is fixed or reset:{" "}
              {visible(status.problem)}
            </p>
          )}
          {status.copyPath === null && (
            <p className="settings__note">
              No config folder is usable (neither XDG_CONFIG_HOME nor HOME): the bundled prompt is
              used.
            </p>
          )}
          <div className="settings__actions">
            {!status.customized && status.copyPath !== null && (
              <button type="button" disabled={busy} onClick={customize}>
                Customize
              </button>
            )}
            {status.customized && status.copyPath !== null && (
              <>
                {prompt.open && (
                  <button type="button" disabled={busy} onClick={() => prompt.open?.()}>
                    Open
                  </button>
                )}
                <button
                  type="button"
                  aria-label="Show your initialization prompt in the file manager"
                  disabled={busy}
                  onClick={() =>
                    act(
                      () => prompt.reveal(),
                      () => null,
                    )
                  }
                >
                  Show in file manager
                </button>
                <button
                  type="button"
                  aria-label="Copy the path of your initialization prompt"
                  disabled={busy}
                  onClick={() =>
                    act(
                      () => prompt.copy(status.copyPath!),
                      () => "Path copied.",
                    )
                  }
                >
                  Copy path
                </button>
                {!confirming && (
                  <button type="button" disabled={busy} onClick={() => setConfirming(true)}>
                    Reset to bundled
                  </button>
                )}
              </>
            )}
          </div>
          {confirming && (
            <p className="settings__status" role="group" aria-label="Reset to bundled">
              Use the bundled prompt again? Your copy is moved aside in the same folder, not
              deleted.{" "}
              <button type="button" disabled={busy} onClick={reset}>
                Reset
              </button>{" "}
              <button type="button" onClick={() => setConfirming(false)}>
                Cancel
              </button>
            </p>
          )}
        </>
      )}
      {note && (
        <p
          className={`settings__status${note.ok ? "" : " settings__status--error"}`}
          role={note.ok ? "status" : "alert"}
        >
          {visible(note.text)}
        </p>
      )}
    </Sub>
  );
}

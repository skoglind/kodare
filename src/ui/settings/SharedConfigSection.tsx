// In the Kodare layout nothing of `.kodare/` is in Git until the user ticks it; in the older
// layout, the `config.json` exception to `.kodare/.gitignore` is written after its preview.
import { useId, useState } from "react";
import { useStore } from "zustand";
import { toIpcError } from "../../ipc/errors";
import type { LayoutShareStatus, SharedConfig } from "../../ipc/types";
import { visible } from "../../text/visible";
import { Button } from "../common/Button";
import { BlockPreview } from "../integration/BlockPreview";
import type { ProjectSettingsServices } from "./ProjectSettings";
import { Step } from "./Step";
import { useStatusNote } from "./statusNote";
import { StatusLine } from "./StatusLine";

/** A file changed meanwhile is shown as it is now. */
function refusal(e: unknown): string {
  const err = toIpcError(e);
  return err.kind === "Changed" ? `${err.message}.` : err.message;
}

export function hasShareStep(
  services: ProjectSettingsServices,
  shared: SharedConfig | null,
): boolean {
  if (!shared) return false;
  return shared.layout ? services.layoutShare !== undefined : services.gitignoreShare !== undefined;
}

/**
 * A choice, not a task: folded to its line unless Kodare cannot change the file or Git does not see
 * config.json.
 */
export function ShareStep({
  n,
  projectId,
  services,
}: {
  n: number;
  projectId: string;
  services: ProjectSettingsServices;
}) {
  const shared = useStore(services.store, (s) => s.byProject[projectId]?.shared ?? null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useStatusNote<{ error: boolean; text: string }>();
  const [asking, setAsking] = useState(false);
  const closeAsk = () => setAsking(false);
  if (!shared || !hasShareStep(services, shared)) return null;
  const run = (what: () => Promise<void>, done: string) => {
    setBusy(true);
    setNote(null);
    what()
      .then(
        () => setNote({ error: false, text: done }),
        (e: unknown) => setNote({ error: true, text: refusal(e) }),
      )
      .finally(() => setBusy(false));
  };
  const layout = shared.layout;
  const outcome = note && <StatusLine note={note} />;
  const props = { n, id: "settings-project-share", title: "Share in Git" };
  if (layout && services.layoutShare) {
    const save = services.layoutShare;
    const sharedNow = layout.items.filter((i) => i.shared);
    const state =
      layout.problem !== null
        ? "Cannot be changed here"
        : sharedNow.length === 0
          ? "Nothing shared"
          : sharedNow.map((i) => i.name).join(", ");
    return (
      <Step {...props} state={visible(state)} done={layout.problem === null}>
        <LayoutShare
          key={layout.current ?? ""}
          status={layout}
          busy={busy}
          save={(names) =>
            run(
              () => save(projectId, names, layout.current),
              names.length === 0
                ? "Nothing is shared in Git now."
                : `Shared in Git: ${names.join(", ")}.`,
            )
          }
        />
        {outcome}
      </Step>
    );
  }
  const gitignoreShare = services.gitignoreShare!;
  const gitignore = shared.gitignore;
  const state =
    gitignore.state === "shared"
      ? "config.json"
      : gitignore.state === "offer"
        ? "config.json is not shared"
        : "Cannot be changed here";
  return (
    <Step {...props} state={state} done={gitignore.state === "shared"}>
      {gitignore.state === "offer" && (
        <div className="settings__actions">
          <Button busy={busy} disabled={asking} onClick={() => setAsking(true)}>
            Share config.json…
          </Button>
        </div>
      )}
      {gitignore.state === "offer" && asking && (
        <BlockPreview
          title="Share .kodare/config.json in Git?"
          intro={
            <>
              Kodare {gitignore.current === null ? "creates" : "changes"}{" "}
              <code>.kodare/.gitignore</code>.
            </>
          }
          before={gitignore.current}
          after={gitignore.proposed}
          confirmLabel="Change .gitignore"
          busy={busy}
          onConfirm={() => {
            closeAsk();
            run(() => gitignoreShare(projectId, gitignore.current), "Shared in Git: config.json.");
          }}
          onCancel={closeAsk}
        />
      )}
      {gitignore.state === "unavailable" && (
        <p className="settings__note">
          Kodare cannot change <code>.kodare/.gitignore</code>: {visible(gitignore.reason)}.
        </p>
      )}
      {outcome}
    </Step>
  );
}

/** Where the item's name does not say it. */
const LAYOUT_HINTS: Record<string, string> = {
  "config.json": "project settings",
  workspace: "requirements and plans",
};

function LayoutShare({
  status,
  busy,
  save,
}: {
  status: LayoutShareStatus;
  busy: boolean;
  save: (names: string[]) => void;
}) {
  const hintId = useId();
  const initial = status.items.filter((i) => i.shared).map((i) => i.name);
  const [chosen, setChosen] = useState<string[]>(initial);
  const changed =
    chosen.length !== initial.length || chosen.some((name) => !initial.includes(name));
  const toggle = (name: string, on: boolean) =>
    setChosen((now) => (on ? [...now, name] : now.filter((n) => n !== name)));
  return (
    <div className="settings__layout-share" role="group" aria-label="Share in Git">
      {status.problem !== null ? (
        <p className="settings__note">
          Kodare cannot change <code>.kodare/.gitignore</code>: {visible(status.problem)}.
        </p>
      ) : (
        <>
          {status.items.map((item) => {
            const on = chosen.includes(item.name);
            return (
              <label key={item.name} className="settings__row">
                <span className="settings__label">
                  <code>{item.folder ? `${item.name}/` : item.name}</code>
                  {LAYOUT_HINTS[item.name] && (
                    <span className="settings__hint" id={`${hintId}-${item.name}`}>
                      {LAYOUT_HINTS[item.name]}
                    </span>
                  )}
                </span>
                <span className="settings__control">
                  <input
                    type="checkbox"
                    aria-label={`Share ${item.name} in Git`}
                    aria-describedby={LAYOUT_HINTS[item.name] && `${hintId}-${item.name}`}
                    checked={on}
                    disabled={busy}
                    onChange={(e) => toggle(item.name, e.target.checked)}
                  />
                </span>
              </label>
            );
          })}
          <Button
            busy={busy}
            disabled={!changed}
            onClick={() => save(status.items.map((i) => i.name).filter((n) => chosen.includes(n)))}
          >
            {chosen.length === 0 ? "Share nothing" : `Share ${chosen.length}`}
          </Button>
        </>
      )}
    </div>
  );
}

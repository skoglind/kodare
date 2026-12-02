// Settings › This project › Integration (M8, REQ-INT-06, AC-M8-07; TASK-000071): the state of each of Kodare's parts
// of the project — the AI workspace, KODARE.md, the CLAUDE.md block — in one place, with "Create" for a file that does
// not exist (it holds only Kodare's part, nothing to preview) and "Review" for anything else, which goes to that part's
// own section (its preview and confirmation, AC-M8-06). Reads only, until a button is pressed.
import { useCallback, useEffect, useRef, useState } from "react";
import { focusAfterDialog } from "../Dialog";
import { toIpcError } from "../../ipc/errors";
import { visible } from "../../widgets/git/visible";
import type { InitStatus, RebuildPrompt, RenderedPrompt } from "../../ipc/types";
import type { UpperState } from "../../terminal/claudeWorklog";
import { DialogButton, DialogCard } from "../common/DialogCard";
import { deliveryChoice, initLine, initText, shownInit } from "./initDelivery";
import {
  aiwsText,
  createIfMissing,
  fileText,
  integrationStatus,
  needsAttention,
  type FilePart,
  type IntegrationServices,
  type IntegrationStatus,
} from "./integration";
import { useStatusNote } from "../settings/statusNote";

export interface IntegrationViewServices extends IntegrationServices {
  /** Where KODARE.md and the CLAUDE.md holding Kodare's block are for the project. */
  names(projectId: string): Promise<{ kodareMd: string; claudeMd: string }>;
  /** The initialization (TASK-000073); without it the row is not shown. */
  init?: InitServices;
  /** Renders the rebuild prompt (TASK-000083); with `init`'s send / start it is the rebuild row. */
  rebuild?(projectId: string): Promise<RebuildPrompt>;
}

/** The line that gives Claude Code the rebuild prompt. */
export const rebuildLine = (p: RebuildPrompt): string =>
  `Read ${p.path} in the project root folder and follow the instructions in it.`;

/**
 * "Rebuild into Kodare's layout" (TASK-000083): for a project whose AI workspace is not `.kodare/`. The rendered
 * prompt and the line are shown first; nothing goes to Claude Code without "Send" / "Start" (the prompt has Claude
 * propose every move as a decision before it moves anything).
 */
function RebuildRow({
  projectId,
  init,
  render,
}: {
  projectId: string;
  init: InitServices;
  render(projectId: string): Promise<RebuildPrompt>;
}) {
  const [preview, setPreview] = useState<RebuildPrompt | null>(null);
  // The question is modal (TASK-000085): when it closes, the focus goes back to the button that asked.
  const opener = useRef<HTMLButtonElement>(null);
  const closePreview = () => {
    setPreview(null);
    focusAfterDialog(() => opener.current);
  };
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useStatusNote<{ error: boolean; text: string }>();
  // Why the line could not be given, shown in the question (TASK-000086), not behind it.
  const [failed, setFailed] = useState<string | null>(null);
  const open = () => {
    setBusy(true);
    setNote(null);
    setFailed(null);
    render(projectId)
      .then(setPreview, (e: unknown) =>
        setNote({ error: true, text: `Could not prepare the prompt: ${toIpcError(e).message}` }),
      )
      .finally(() => setBusy(false));
  };
  const deliver = (p: RebuildPrompt, how: "sent" | "started") => {
    const line = rebuildLine(p);
    setBusy(true);
    setNote(null);
    setFailed(null);
    (how === "sent" ? init.send(projectId, line, [p.path]) : init.start(projectId, line, [p.path]))
      .then(
        () => {
          closePreview();
          setNote({
            error: false,
            text: "Claude Code got the rebuild prompt; it asks you to approve its plan as a decision.",
          });
        },
        (e: unknown) => setFailed(toIpcError(e).message),
      )
      .finally(() => setBusy(false));
  };
  const copyLine = (p: RebuildPrompt) => {
    if (!init.copy) return;
    setBusy(true);
    setFailed(null);
    init
      .copy(rebuildLine(p))
      .then(
        () => {
          closePreview();
          setNote({
            error: false,
            text: "The line was copied: paste it into Claude Code's prompt and press Enter.",
          });
        },
        (e: unknown) => setFailed(`Could not copy the line: ${toIpcError(e).message}`),
      )
      .finally(() => setBusy(false));
  };
  const failedLine =
    failed !== null ? (
      <p className="dialog-card__error" role="alert">
        {visible(failed)}
      </p>
    ) : null;
  const choice = deliveryChoice(init.upperState(projectId));
  return (
    <>
      <div className="settings__row">
        <span className="settings__label">
          Kodare&apos;s layout
          <span className="settings__hint">
            Kodare keeps everything of its own in .kodare/; Claude Code can move this project&apos;s
            working material there after you approve its plan
          </span>
        </span>
        <span className="settings__control">
          <DialogButton ref={opener} disabled={busy || preview !== null} onClick={open}>
            Rebuild into Kodare&apos;s layout…
          </DialogButton>
        </span>
      </div>
      {preview && (
        <DialogCard
          modal
          tone="warning"
          title="Ask Claude Code to rebuild the AI workspace?"
          onEscape={closePreview}
          actions={
            <>
              {choice.kind === "send" && (
                <DialogButton
                  kind="accent"
                  disabled={busy}
                  onClick={() => deliver(preview, "sent")}
                >
                  Send to Claude Code
                </DialogButton>
              )}
              {choice.kind === "start" && (
                <DialogButton
                  kind="accent"
                  disabled={busy}
                  onClick={() => deliver(preview, "started")}
                >
                  Start Claude Code with this line
                </DialogButton>
              )}
              {init.copy && (
                <DialogButton disabled={busy} onClick={() => copyLine(preview)}>
                  Copy line
                </DialogButton>
              )}
              <DialogButton disabled={busy} onClick={closePreview}>
                Cancel
              </DialogButton>
            </>
          }
          after={failedLine}
        >
          <p>
            Claude Code is asked to follow <code>{visible(preview.path)}</code>: it plans the moves,
            asks you to approve them as a decision, and moves nothing before your answer.
          </p>
          <pre className="settings__prompt" aria-label="The rebuild prompt">
            {visible(preview.text)}
          </pre>
          <p>The line for Claude Code:</p>
          <pre className="settings__line">{visible(rebuildLine(preview))}</pre>
          {choice.kind === "explain" && <p className="settings__note">{choice.why}</p>}
        </DialogCard>
      )}
      {note && (
        <p
          className={`settings__status${note.error ? " settings__status--error" : ""}`}
          role={note.error ? "alert" : "status"}
        >
          {visible(note.text)}
        </p>
      )}
    </>
  );
}

/** What the initialization row needs (REQ-INIT-05 / -06). */
export interface InitServices {
  status(projectId: string): Promise<InitStatus>;
  /** Renders the prompt into the project (`init_prompt_render`); it also creates the setup decision once. */
  render(projectId: string): Promise<RenderedPrompt>;
  upperState(projectId: string): UpperState;
  /** Types the line into the running Claude Code under the safe-send rules (AC-M8-20). */
  send(projectId: string, line: string, paths: readonly string[]): Promise<void>;
  /** Starts Claude Code in the idle upper shell with the line as its first prompt. */
  start(projectId: string, line: string, paths: readonly string[]): Promise<void>;
  /** Records the delivery: `running`, and the Activity row. */
  delivered(projectId: string, how: "sent" | "started" | "copied"): Promise<InitStatus>;
  /**
   * Puts the line on the clipboard (TASK-000086): when Kodare may not type it (Claude Code asks, has unsent text, …)
   * the user pastes it; without it there is no "Copy line".
   */
  copy?(text: string): Promise<void>;
}

/** The initialization's state and its preview before delivery (AC-M8-13: the exact line, nothing sent before). */
function InitRow({ projectId, init }: { projectId: string; init: InitServices }) {
  const [status, setStatus] = useState<InitStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<RenderedPrompt | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const closePreview = () => {
    setPreview(null);
    focusAfterDialog(() => opener.current);
  };
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useStatusNote<{ error: boolean; text: string }>();
  const load = useCallback(() => {
    init.status(projectId).then(
      (s) => {
        setStatus(s);
        setError(null);
      },
      (e: unknown) => setError(toIpcError(e).message),
    );
  }, [init, projectId]);
  useEffect(load, [load]);
  // What runs in the upper terminal changes on its own (Claude Code starts, ends): read again while shown, so
  // running / interrupted follows it.
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  if (error !== null)
    return (
      <p className="settings__status settings__status--error" role="alert">
        Could not read the initialization status: {visible(error)}
      </p>
    );
  if (status === null) return null;
  const upper = init.upperState(projectId);
  const shown = shownInit(status, upper);
  const open = () => {
    setBusy(true);
    setNote(null);
    setFailed(null);
    init
      .render(projectId)
      .then(setPreview, (e: unknown) =>
        setNote({ error: true, text: `Could not prepare the prompt: ${toIpcError(e).message}` }),
      )
      .finally(() => setBusy(false));
  };
  const deliver = (rendered: RenderedPrompt, how: "sent" | "started" | "copied") => {
    const line = initLine(rendered);
    setBusy(true);
    setNote(null);
    setFailed(null);
    const give =
      how === "sent"
        ? init.send(projectId, line, [rendered.path])
        : how === "started"
          ? init.start(projectId, line, [rendered.path])
          : (init.copy?.(line) ?? Promise.reject(new Error("Kodare cannot copy here.")));
    give
      .then(() => init.delivered(projectId, how))
      .then(
        (s) => {
          setStatus(s);
          closePreview();
          setNote({
            error: false,
            text:
              how === "sent"
                ? "The line was sent to Claude Code."
                : how === "started"
                  ? "Claude Code was started with the line."
                  : "The line was copied: paste it into Claude Code's prompt and press Enter.",
          });
        },
        (e: unknown) => setFailed(toIpcError(e).message),
      )
      .finally(() => setBusy(false));
  };
  const failedLine =
    failed !== null ? (
      <p className="dialog-card__error" role="alert">
        {visible(failed)}
      </p>
    ) : null;
  const copyLine = (rendered: RenderedPrompt) => deliver(rendered, "copied");
  const choice = deliveryChoice(upper);
  return (
    <>
      <div className="settings__row">
        <span className="settings__label">
          Initialization
          <span className="settings__hint">{visible(initText(shown))}</span>
        </span>
        <span className="settings__control">
          <DialogButton
            ref={opener}
            disabled={busy || !status.available || preview !== null}
            onClick={open}
          >
            {shown.kind === "available" || shown.kind === "notInitialized"
              ? "Initialize…"
              : "Run again…"}
          </DialogButton>
        </span>
      </div>
      {preview && (
        <DialogCard
          modal
          tone="info"
          title="Give Claude Code this line?"
          onEscape={closePreview}
          actions={
            <>
              {choice.kind === "send" && (
                <DialogButton
                  kind="accent"
                  disabled={busy}
                  onClick={() => deliver(preview, "sent")}
                >
                  Send to Claude Code
                </DialogButton>
              )}
              {choice.kind === "start" && (
                <DialogButton
                  kind="accent"
                  disabled={busy}
                  onClick={() => deliver(preview, "started")}
                >
                  Start Claude Code with this line
                </DialogButton>
              )}
              {init.copy && (
                <DialogButton disabled={busy} onClick={() => copyLine(preview)}>
                  Copy line
                </DialogButton>
              )}
              <DialogButton disabled={busy} onClick={closePreview}>
                Cancel
              </DialogButton>
            </>
          }
          after={failedLine}
        >
          <p>
            Kodare rendered the initialization prompt into <code>{visible(preview.path)}</code>.
            This line goes to Claude Code in the upper terminal:
          </p>
          <pre className="settings__line">{visible(initLine(preview))}</pre>
          {preview.unknown.length > 0 && (
            <p className="settings__note">
              Placeholders Kodare does not fill, left as written:{" "}
              {preview.unknown.map((u) => `{{${u}}}`).join(", ")}.
            </p>
          )}
          {choice.kind === "start" && (
            <p className="settings__note">
              Claude Code does not run there now: Kodare starts it in a new session with this line
              (nothing is typed into your shell).
            </p>
          )}
          {choice.kind === "explain" && <p className="settings__note">{choice.why}</p>}
        </DialogCard>
      )}
      {note && (
        <p
          className={`settings__status${note.error ? " settings__status--error" : ""}`}
          role={note.error ? "alert" : "status"}
        >
          {visible(note.text)}
        </p>
      )}
    </>
  );
}

type View =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "loaded"; status: IntegrationStatus; names: { kodareMd: string; claudeMd: string } };

/** Scrolls Settings to the section `id` (its heading). */
function goTo(id: string) {
  const heading = document.getElementById(id);
  (heading?.closest("section") ?? heading)?.scrollIntoView?.({ block: "start" });
}

export function IntegrationSection({
  projectId,
  services,
}: {
  projectId: string;
  services: IntegrationViewServices;
}) {
  const [view, setView] = useState<View>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useStatusNote<{ error: boolean; text: string }>();

  const load = useCallback(async () => {
    try {
      const [status, names] = await Promise.all([
        integrationStatus(projectId, services),
        services.names(projectId),
      ]);
      setView({ kind: "loaded", status, names });
    } catch (e) {
      setView({ kind: "error", message: toIpcError(e).message });
    }
  }, [projectId, services]);
  useEffect(() => {
    void load();
  }, [load]);

  if (view.kind === "loading") return <p className="settings__note">…</p>;
  if (view.kind === "error")
    return (
      <p className="settings__status settings__status--error" role="alert">
        Could not read Kodare&apos;s files: {visible(view.message)}
      </p>
    );
  const { status, names } = view;
  const aiws = aiwsText(status.aiws);

  const create = (which: "kodareMd" | "claudeMd") => {
    setBusy(true);
    setNote(null);
    createIfMissing(projectId, services[which])
      .then(
        (made) =>
          setNote(
            made
              ? { error: false, text: `${names[which]} created.` }
              : { error: true, text: `${names[which]} exists now; nothing was written.` },
          ),
        (e: unknown) =>
          setNote({
            error: true,
            text: `Could not create ${names[which]}: ${toIpcError(e).message}`,
          }),
      )
      .finally(() => {
        setBusy(false);
        void load();
      });
  };

  const fileRow = (which: "kodareMd" | "claudeMd", part: FilePart, section: string) => {
    const missing = part.kind === "block" && !part.exists;
    return (
      <div className="settings__row" key={which}>
        <span className="settings__label">
          <code>{names[which]}</code>
          <span className="settings__hint">{visible(fileText(names[which], part))}</span>
        </span>
        <span className="settings__control">
          {missing ? (
            <DialogButton
              kind="accent"
              disabled={busy || status.aiws.state !== "ok"}
              onClick={() => create(which)}
            >
              Create
            </DialogButton>
          ) : needsAttention(part) ? (
            <DialogButton onClick={() => goTo(section)}>Review</DialogButton>
          ) : null}
        </span>
      </div>
    );
  };

  return (
    <div className="settings__integration" role="group" aria-label="Integration status">
      <div className="settings__row">
        <span className="settings__label">
          AI workspace
          <span className="settings__hint">{visible(aiws.text)}</span>
        </span>
        <span className="settings__control">
          <DialogButton onClick={() => goTo("settings-ai-workspace")}>
            {aiws.attention ? "Review" : "Change"}
          </DialogButton>
        </span>
      </div>
      {fileRow("kodareMd", status.kodareMd, "settings-kodare-md")}
      {fileRow("claudeMd", status.claudeMd, "settings-claude-md")}
      {services.init && <InitRow projectId={projectId} init={services.init} />}
      {services.init &&
        services.rebuild &&
        status.aiws.state === "ok" &&
        !(status.aiws.insideRoot && status.aiws.wirePath === ".kodare") && (
          <RebuildRow projectId={projectId} init={services.init} render={services.rebuild} />
        )}
      <DialogButton disabled={busy} onClick={() => void load()}>
        Check again
      </DialogButton>
      {note && (
        <p
          className={`settings__status${note.error ? " settings__status--error" : ""}`}
          role={note.error ? "alert" : "status"}
        >
          {visible(note.text)}
        </p>
      )}
    </div>
  );
}

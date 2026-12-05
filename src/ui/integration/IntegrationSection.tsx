// Settings › This project › Kodare in this project, step "Initialize" (M8, REQ-INIT-05 / -06, AC-M8-13; TASK-000073,
// TASK-000083, TASK-000111): the initialization's state, and Initialize… — the rendered prompt and the exact line shown
// first, nothing given to Claude Code before Send / Start / Copy line. For the older layout (an AI workspace that is not
// `.kodare/`) the step offers Rebuild into Kodare's layout… first, delivered the same way; the Change folder… dialog
// asks the same question (RebuildQuestion).
import { useCallback, useEffect, useRef, useState } from "react";
import { focusAfterDialog } from "../Dialog";
import { toIpcError } from "../../ipc/errors";
import { visible } from "../../widgets/git/visible";
import type { AiwsStatus, InitStatus, RebuildPrompt, RenderedPrompt } from "../../ipc/types";
import type { UpperState } from "../../terminal/claudeWorklog";
import { DialogButton, DialogCard } from "../common/DialogCard";
import { deliveryChoice, initLine, initText, shownInit } from "./initDelivery";
import type { IntegrationServices } from "./integration";
import { useStatusNote } from "../settings/statusNote";
import { Step } from "../settings/Step";

export interface IntegrationViewServices extends IntegrationServices {
  /** Where KODARE.md and the CLAUDE.md holding Kodare's block are for the project. */
  names(projectId: string): Promise<{ kodareMd: string; claudeMd: string }>;
  /** The initialization (TASK-000073); without it the step is not shown. */
  init?: InitServices;
  /** Renders the rebuild prompt (TASK-000083); with `init`'s send / start it is the rebuild row. */
  rebuild?(projectId: string): Promise<RebuildPrompt>;
}

/** The rebuild prompt and how it is delivered: what the step and the Change folder… dialog need to offer it. */
export interface RebuildServices {
  init: InitServices;
  render(projectId: string): Promise<RebuildPrompt>;
}

/** The line that gives Claude Code the rebuild prompt. */
export const rebuildLine = (p: RebuildPrompt): string =>
  `Read ${p.path} in the project root folder and follow the instructions in it.`;

/** Whether `aiws` is the older layout: a usable AI workspace that is not the project's `.kodare/` (TASK-000083). */
export const olderLayout = (aiws: AiwsStatus | null): boolean =>
  aiws !== null && aiws.state === "ok" && !(aiws.insideRoot && aiws.wirePath === ".kodare");

/**
 * The rebuild question (TASK-000083): the rendered prompt and the line are shown; nothing goes to Claude Code without
 * "Send" / "Start" / "Copy line" (the prompt has Claude propose every move as a decision before it moves anything).
 * `onDone` gets what to tell the user; a refused delivery is said in the question, which stays open (TASK-000086).
 */
export function RebuildQuestion({
  projectId,
  init,
  prompt,
  onClose,
  onDone,
}: {
  projectId: string;
  init: InitServices;
  prompt: RebuildPrompt;
  onClose(): void;
  onDone(text: string): void;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const deliver = (how: "sent" | "started") => {
    const line = rebuildLine(prompt);
    setBusy(true);
    setFailed(null);
    (how === "sent"
      ? init.send(projectId, line, [prompt.path])
      : init.start(projectId, line, [prompt.path])
    )
      .then(
        () =>
          onDone(
            "Claude Code got the rebuild prompt; it asks you to approve its plan as a decision.",
          ),
        (e: unknown) => setFailed(toIpcError(e).message),
      )
      .finally(() => setBusy(false));
  };
  const copyLine = () => {
    if (!init.copy) return;
    setBusy(true);
    setFailed(null);
    init
      .copy(rebuildLine(prompt))
      .then(
        () => onDone("The line was copied: paste it into Claude Code's prompt and press Enter."),
        (e: unknown) => setFailed(`Could not copy the line: ${toIpcError(e).message}`),
      )
      .finally(() => setBusy(false));
  };
  const choice = deliveryChoice(init.upperState(projectId));
  return (
    <DialogCard
      modal
      tone="warning"
      title="Ask Claude Code to rebuild the AI workspace?"
      onEscape={onClose}
      actions={
        <>
          {choice.kind === "send" && (
            <DialogButton kind="accent" disabled={busy} onClick={() => deliver("sent")}>
              Send to Claude Code
            </DialogButton>
          )}
          {choice.kind === "start" && (
            <DialogButton kind="accent" disabled={busy} onClick={() => deliver("started")}>
              Start Claude Code with this line
            </DialogButton>
          )}
          {init.copy && (
            <DialogButton disabled={busy} onClick={copyLine}>
              Copy line
            </DialogButton>
          )}
          <DialogButton disabled={busy} onClick={onClose}>
            Cancel
          </DialogButton>
        </>
      }
      after={
        failed !== null ? (
          <p className="dialog-card__error" role="alert">
            {visible(failed)}
          </p>
        ) : null
      }
    >
      <p>
        Claude Code is asked to follow <code>{visible(prompt.path)}</code>: it plans the moves, asks
        you to approve them as a decision, and moves nothing before your answer. When it is done, it
        asks you to switch the AI workspace to <code>.kodare</code> (Change folder…).
      </p>
      <pre className="settings__prompt" aria-label="The rebuild prompt">
        {visible(prompt.text)}
      </pre>
      <p>The line for Claude Code:</p>
      <pre className="settings__line">{visible(rebuildLine(prompt))}</pre>
      {choice.kind === "explain" && <p className="settings__note">{choice.why}</p>}
    </DialogCard>
  );
}

/** Opens the rebuild question: renders the prompt first; a failure is said in `onFailed`. */
export function useRebuildQuestion(projectId: string, rebuild: RebuildServices | undefined) {
  const [prompt, setPrompt] = useState<RebuildPrompt | null>(null);
  const [busy, setBusy] = useState(false);
  const ask = (onFailed: (text: string) => void, then?: () => void) => {
    if (!rebuild) return;
    setBusy(true);
    rebuild
      .render(projectId)
      .then(
        (p) => {
          then?.();
          setPrompt(p);
        },
        (e: unknown) => onFailed(`Could not prepare the prompt: ${toIpcError(e).message}`),
      )
      .finally(() => setBusy(false));
  };
  return { prompt, busy, ask, close: () => setPrompt(null) };
}

/** "Rebuild into Kodare's layout…" (TASK-000083): the older layout's next action. */
function RebuildRow({ projectId, rebuild }: { projectId: string; rebuild: RebuildServices }) {
  // The question is modal (TASK-000085): when it closes, the focus goes back to the button that asked.
  const opener = useRef<HTMLButtonElement>(null);
  const question = useRebuildQuestion(projectId, rebuild);
  const [note, setNote] = useStatusNote<{ error: boolean; text: string }>();
  const close = () => {
    question.close();
    focusAfterDialog(() => opener.current);
  };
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
          <DialogButton
            ref={opener}
            kind="accent"
            disabled={question.busy || question.prompt !== null}
            onClick={() => {
              setNote(null);
              question.ask((text) => setNote({ error: true, text }));
            }}
          >
            Rebuild into Kodare&apos;s layout…
          </DialogButton>
        </span>
      </div>
      {question.prompt && (
        <RebuildQuestion
          projectId={projectId}
          init={rebuild.init}
          prompt={question.prompt}
          onClose={close}
          onDone={(text) => {
            close();
            setNote({ error: false, text });
          }}
        />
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

/** What the initialization step needs (REQ-INIT-05 / -06). */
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

/**
 * The step "Initialize": the initialization's state and its preview before delivery (AC-M8-13: the exact line,
 * nothing sent before); for the older layout, Rebuild into Kodare's layout… first. Done once completed in Kodare's
 * layout. `check` changing reads the status again (the card's Check again).
 */
export function InitStep({
  n,
  projectId,
  init,
  rebuild,
  older,
  check = 0,
}: {
  n: number;
  projectId: string;
  init: InitServices;
  /** The rebuild prompt; offered when `older`. */
  rebuild?: RebuildServices;
  /** The AI workspace is the older layout (not `.kodare/`). */
  older: boolean;
  check?: number;
}) {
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
  useEffect(load, [load, check]);
  // What runs in the upper terminal changes on its own (Claude Code starts, ends): read again while shown, so
  // running / interrupted follows it.
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  const title = "Initialize";
  const id = "settings-project-init";
  if (error !== null)
    return (
      <Step n={n} id={id} title={title} state="The status cannot be read" done={false}>
        <p className="settings__status settings__status--error" role="alert">
          Could not read the initialization status: {visible(error)}
        </p>
      </Step>
    );
  if (status === null) return <Step n={n} id={id} title={title} state="…" done={false} />;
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
  const choice = deliveryChoice(upper);
  const fresh = shown.kind === "available" || shown.kind === "notInitialized";
  return (
    <Step
      n={n}
      id={id}
      title={title}
      state={visible(initText(shown))}
      done={shown.kind === "completed" && !older}
    >
      {older && rebuild && <RebuildRow projectId={projectId} rebuild={rebuild} />}
      <div className="settings__row">
        <span className="settings__label">
          {fresh ? "Claude Code sets up the AI workspace" : "Initialization"}
          <span className="settings__hint">
            {fresh
              ? "It reads the project and fills the AI workspace; you see the prompt and the line first"
              : "Gives Claude Code the initialization prompt again"}
          </span>
        </span>
        <span className="settings__control">
          <DialogButton
            ref={opener}
            kind={fresh && !older ? "accent" : "neutral"}
            disabled={busy || !status.available || preview !== null}
            onClick={open}
          >
            {fresh ? "Initialize…" : "Run again…"}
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
                <DialogButton disabled={busy} onClick={() => deliver(preview, "copied")}>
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
    </Step>
  );
}

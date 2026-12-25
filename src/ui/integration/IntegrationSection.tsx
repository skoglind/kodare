// Nothing is given to Claude Code before Send / Start / Copy line, and the exact line is shown
// first.
import { useCallback, useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import { focusAfterDialog } from "../Dialog";
import { toIpcError } from "../../ipc/errors";
import { useAgent } from "../../state/agents";
import { visible } from "../../text/visible";
import type { AiwsStatus, InitStatus, RenderedPrompt } from "../../ipc/types";
import type { UpperState } from "../../terminal/claudeInput";
import { Button } from "../common/Button";
import { isKodareLayout } from "../../state/aiwsView";
import type { ByAgent, FileNames } from "./agentFiles";
import { DeliverLine } from "./DeliverLine";
import { deliveredText, type DeliveryHow, initLine, initText, shownInit } from "./initDelivery";
import { INIT_SECTION, type IntegrationServices } from "./integration";
import type { SectionUpdate } from "./UpdateInstruction";
import { useStatusNote } from "../settings/statusNote";
import { StatusLine } from "../settings/StatusLine";
import { Step } from "../settings/Step";
import { ErrorLine } from "../common/loadStates";

/** ms; the upper terminal's running state is read again this often while the step shows. */
const RUNNING_POLL_MS = 1000;

export interface IntegrationViewServices extends IntegrationServices {
  /** Where KODARE.md and the agents' own files are. */
  names(projectId: string): Promise<FileNames>;
  /** Without it the step is not shown. */
  init?: InitServices;
  /** The update of KODARE.md's section by Claude Code, delivered with `init`. */
  kodareMdUpdate?: SectionUpdate;
  /** The same for a block in an agent's own file that the user changed. */
  agentMdUpdate?: ByAgent<SectionUpdate>;
}

const NOT_ASKED = createStore<string | null>(() => null);

/** A usable AI workspace that is not the project's `.kodare/`. */
export const olderLayout = (aiws: AiwsStatus | null): boolean =>
  aiws !== null && aiws.state === "ok" && !isKodareLayout(aiws);

export interface InitServices {
  status(projectId: string): Promise<InitStatus>;
  /** Also creates the setup decision, once. */
  render(projectId: string): Promise<RenderedPrompt>;
  upperState(projectId: string): UpperState;
  /** Types the line into the running Claude Code under the safe-send rules. */
  send(projectId: string, line: string, paths: readonly string[]): Promise<void>;
  /** In the idle upper shell, with the line as its first prompt. */
  start(projectId: string, line: string, paths: readonly string[]): Promise<void>;
  /** Records the delivery: `running`, and the Activity row. */
  delivered(projectId: string, how: DeliveryHow): Promise<InitStatus>;
  /**
   * For when Kodare may not type the line (Claude Code asks, has unsent text, …); without it there
   * is no "Copy line".
   */
  copy?(text: string): Promise<void>;
  /** The project whose line is to be shown without a further press, once. */
  asked?: StoreApi<string | null>;
}

/** `check` changing reads the status again. */
export function InitStep({
  n,
  projectId,
  init,
  older,
  later = false,
  check = 0,
}: {
  n: number;
  projectId: string;
  init: InitServices;
  /** Not `.kodare/`. */
  older: boolean;
  /** Something else is to be done first. */
  later?: boolean;
  check?: number;
}) {
  const [status, setStatus] = useState<InitStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<RenderedPrompt | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const closePreview = () => {
    setPreview(null);
    // Also when the question came from the notice after the set-up, which is gone.
    focusAfterDialog(() => opener.current);
  };
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useStatusNote();
  // A later read or a delivery outdates an older read.
  const asked = useRef(0);
  const load = useCallback(() => {
    const n = ++asked.current;
    init.status(projectId).then(
      (s) => {
        if (n !== asked.current) return;
        setStatus(s);
        setError(null);
      },
      (e: unknown) => n === asked.current && setError(toIpcError(e).message),
    );
  }, [init, projectId]);
  useEffect(load, [load, check]);
  // What runs in the upper terminal changes on its own: running / interrupted follows it.
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((t) => t + 1), RUNNING_POLL_MS);
    return () => clearInterval(timer);
  }, []);
  const requests = init.asked ?? NOT_ASKED;
  const openRef = useRef(() => {});
  const openNow = useStore(requests, (id) => id === projectId) && status?.available === true;
  useEffect(() => {
    if (!openNow) return;
    requests.setState(null, true);
    openRef.current();
  }, [openNow, requests]);
  const agent = useAgent(projectId);
  const title = `Let ${agent.name} fill it in`;
  const id = INIT_SECTION;
  if (error !== null)
    return (
      <Step n={n} id={id} title={title} state="Cannot be read" done={false}>
        <ErrorLine>{visible(error)}</ErrorLine>
      </Step>
    );
  if (status === null) return <Step n={n} id={id} title={title} state="…" done={false} />;
  const upper = init.upperState(projectId);
  const shown = shownInit(status, upper, agent);
  const open = () => {
    setBusy(true);
    setNote(null);
    init
      .render(projectId)
      .then(setPreview, (e: unknown) =>
        setNote({ error: true, text: `Could not prepare the prompt: ${toIpcError(e).message}` }),
      )
      .finally(() => setBusy(false));
  };
  openRef.current = open;
  const delivered = (how: DeliveryHow) =>
    init.delivered(projectId, how).then((s) => {
      asked.current++;
      setStatus(s);
      closePreview();
      setNote({ error: false, text: deliveredText(how, projectId) });
    });
  const fresh = shown.kind === "available" || shown.kind === "notInitialized";
  return (
    <Step
      n={n}
      id={id}
      title={title}
      state={visible(initText(shown))}
      done={shown.kind === "completed" && !older}
    >
      <div className="settings__section-state">
        {fresh && (
          <span className="settings__note">
            It reads the project, writes down what it finds and asks you the rest
          </span>
        )}
        <Button
          ref={opener}
          kind={fresh && !older && !later ? "primary" : "normal"}
          busy={busy}
          disabled={!status.available || preview !== null}
          onClick={open}
        >
          {fresh ? "Fill it in…" : "Run again…"}
        </Button>
      </div>
      {preview && (
        <DeliverLine
          tone="info"
          title={`Give ${agent.name} this line?`}
          projectId={projectId}
          init={init}
          line={initLine(preview)}
          path={preview.path}
          onClose={closePreview}
          onDone={delivered}
        >
          {preview.unknown.length > 0 && (
            <p className="settings__note">
              Not filled in: {preview.unknown.map((u) => `{{${u}}}`).join(", ")}.
            </p>
          )}
        </DeliverLine>
      )}
      {note && <StatusLine note={note} />}
    </Step>
  );
}

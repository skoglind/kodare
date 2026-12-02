// The upper pane without its AI tool (T-INV-11; DEC-000013 `claude_install`, D-023 amended): when Claude Code is
// missing, the pane shows no terminal but the Kodare logo and "Choose AI tool". Choosing a tool starts the upper
// terminal with it — and only then may Kodare run the tool's official installer there. Kodare never installs anything
// without that click. Today the list holds Claude Code only; another CLI tool is one more entry from the backend.
import { useEffect, useState, type ReactNode } from "react";
import logoUrl from "../../assets/brand/kodare-paths.svg";
import { toIpcError } from "../ipc/errors";
import type { AiTool, AiToolStatus } from "../ipc/types";
import { DialogButton } from "../ui/common/DialogCard";

/** What choosing a tool does, per tool id (shown before the click: informed consent). */
export const AI_TOOL_NOTES: Readonly<Record<string, { about: string; install: string }>> = {
  claude: {
    about: "Anthropic's coding agent, in this terminal.",
    install:
      "Kodare downloads Anthropic's official installer (https://claude.ai/install.sh) and runs it in this " +
      "terminal, as you (into ~/.local/bin), then starts Claude Code. Ctrl+C cancels it.",
  },
};

export function AiToolPane({
  status,
  onChoose,
  onCheck,
  checking,
  error,
}: {
  status: AiToolStatus;
  /** The user chose `tool`: start the upper terminal with it (`install` when it is missing). */
  onChoose(tool: AiTool, install: boolean): void;
  /** Look for the tools again (installed by hand meanwhile). */
  onCheck(): void;
  checking: boolean;
  error: string | null;
}) {
  const [choosing, setChoosing] = useState(false);
  return (
    <div className="ai-tool" role="group" aria-label="AI tool">
      <img className="ai-tool__logo" src={logoUrl} alt="" width={64} height={64} />
      <p className="ai-tool__text">No AI tool is installed for this terminal.</p>
      {!choosing ? (
        <DialogButton kind="accent" className="ai-tool__choose" onClick={() => setChoosing(true)}>
          Choose AI tool
        </DialogButton>
      ) : (
        <>
          <ul className="ai-tool__list" aria-label="AI tools">
            {status.tools.map((tool) => (
              <ToolItem key={tool.id} tool={tool} onChoose={onChoose} />
            ))}
          </ul>
          <div className="ai-tool__actions">
            <DialogButton disabled={checking} onClick={onCheck}>
              {checking ? "Checking…" : "Check again"}
            </DialogButton>
            <DialogButton onClick={() => setChoosing(false)}>Cancel</DialogButton>
          </div>
        </>
      )}
      {error && (
        <p className="dialog-card__error" role="alert">
          Could not check for the AI tools: {error}
        </p>
      )}
    </div>
  );
}

function ToolItem({ tool, onChoose }: { tool: AiTool; onChoose(t: AiTool, i: boolean): void }) {
  const notes = AI_TOOL_NOTES[tool.id];
  let action: ReactNode;
  if (tool.installed)
    action = (
      <DialogButton kind="success" onClick={() => onChoose(tool, false)}>
        Start
      </DialogButton>
    );
  else if (tool.canInstall)
    action = (
      <DialogButton kind="success" onClick={() => onChoose(tool, true)}>
        Install and start
      </DialogButton>
    );
  return (
    <li className="ai-tool__item">
      <div className="ai-tool__head">
        <span className="ai-tool__name">{tool.name}</span>
        <span className="ai-tool__state">{tool.installed ? "Installed" : "Not installed"}</span>
      </div>
      {notes && <p className="ai-tool__about">{notes.about}</p>}
      {!tool.installed &&
        (tool.canInstall ? (
          notes && <p className="ai-tool__about">{notes.install}</p>
        ) : (
          <p className="ai-tool__about">
            Kodare's installation is turned off (<code>claude.autoInstall</code>). To install it
            yourself, run <code className="selectable">{tool.installCommand}</code> and choose Check
            again.
          </p>
        ))}
      {action}
    </li>
  );
}

type Slot =
  | { kind: "checking" }
  | { kind: "missing"; status: AiToolStatus; checking: boolean; error: string | null }
  | { kind: "terminal"; install: boolean };

/**
 * The upper pane: asks whether its AI tool is there (`check`), then renders the terminal (`terminal(install)`) or the
 * logo with "Choose AI tool". A failed check starts the terminal as before (the launcher explains a missing tool
 * without installing it).
 */
export function AiToolSlot({
  check,
  terminal,
  header,
}: {
  check(): Promise<AiToolStatus>;
  terminal(install: boolean): ReactNode;
  header: ReactNode;
}) {
  const [slot, setSlot] = useState<Slot>({ kind: "checking" });
  useEffect(() => {
    let live = true;
    check().then(
      (status) => {
        if (live)
          setSlot(
            status.state === "missing"
              ? { kind: "missing", status, checking: false, error: null }
              : { kind: "terminal", install: false },
          );
      },
      () => {
        if (live) setSlot({ kind: "terminal", install: false });
      },
    );
    return () => {
      live = false;
    };
    // Checked once per pane: the project's upper terminal.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (slot.kind === "terminal") return <>{terminal(slot.install)}</>;
  if (slot.kind === "checking") return <>{header}</>;
  const again = () => {
    setSlot({ ...slot, checking: true, error: null });
    check().then(
      (status) =>
        setSlot(
          status.state === "missing"
            ? { kind: "missing", status, checking: false, error: null }
            : { kind: "terminal", install: false },
        ),
      (e: unknown) => setSlot({ ...slot, checking: false, error: toIpcError(e).message }),
    );
  };
  return (
    <>
      {header}
      <AiToolPane
        status={slot.status}
        checking={slot.checking}
        error={slot.error}
        onCheck={again}
        onChoose={(_tool, install) => setSlot({ kind: "terminal", install })}
      />
    </>
  );
}

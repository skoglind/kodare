// The upper pane without its AI tool: nothing is ever installed without the user's choice here.
import { useEffect, useRef, useState, type ReactNode } from "react";
import logoUrl from "../../assets/brand/kodare-paths.svg";
import { toIpcError } from "../ipc/errors";
import type { AgentId, AiTool, AiToolStatus } from "../ipc/types";
import { agentInfo } from "../state/agents";
import { CLAUDE_ACCOUNT } from "../text/claudeAccount";
import { Button } from "../ui/common/Button";
import { ErrorLine } from "../ui/common/loadStates";

/** Said before an agent is installed. */
const ACCOUNTS: Partial<Record<AgentId, string>> = {
  claude: CLAUDE_ACCOUNT,
  codex:
    "Codex needs a ChatGPT account or an OpenAI API key and asks you to log in the first time it starts.",
  copilot:
    "Copilot CLI needs a GitHub account with Copilot. Signed in, it syncs its history to that account by default.",
  opencode:
    "opencode works with models from many companies. Until you choose one it uses a free model of its own, at opencode.ai.",
  qwen: "Qwen Code needs an account with a model provider and asks for it the first time it starts.",
  antigravity:
    "Antigravity CLI needs a Google account and asks you to log in the first time it starts.",
};

/** Shown before the click, so the user knows what installing runs. */
function aboutInstall(tool: AiTool): string {
  const url = /https:\/\/\S+/.exec(tool.installCommand)?.[0];
  return `Kodare downloads the official installer${url ? ` (${url})` : ""} and runs it in this terminal, as you.`;
}

export function AiToolPane({
  status,
  onInstall,
  onCheck,
  others,
  onUse,
  checking,
  error,
}: {
  status: AiToolStatus;
  /** Agents that are installed, though another is chosen. */
  others: readonly AgentId[];
  onUse(id: AgentId): void;
  onInstall(): void;
  /** Looks for the tools again (installed by hand meanwhile). */
  onCheck(): void;
  checking: boolean;
  error: string | null;
}) {
  const [choosing, setChoosing] = useState(false);
  // What Kodare never installs leaves nothing to choose: how to install it is said at once.
  const byHand = status.tools.every((tool) => !agentInfo(tool.id).abilities.installs);
  return (
    <div className="ai-tool" role="group" aria-label="AI tool">
      <img className="ai-tool__logo" src={logoUrl} alt="" width={64} height={64} />
      {!byHand && (
        <p className="ai-tool__text">
          {others.length > 0
            ? `${status.tools[0]?.name ?? "The AI tool"} is not installed`
            : "No AI tool installed"}
        </p>
      )}
      {!byHand && !choosing ? (
        <Button kind="primary" onClick={() => setChoosing(true)}>
          Choose AI tool
        </Button>
      ) : (
        <>
          <ul className="ai-tool__list" aria-label="AI tools">
            {status.tools.map((tool) => (
              <ToolItem key={tool.id} tool={tool} onInstall={onInstall} />
            ))}
          </ul>
          <div className="ai-tool__actions">
            <Button busy={checking} onClick={onCheck}>
              {checking ? "Checking…" : "Check again"}
            </Button>
            {!byHand && <Button onClick={() => setChoosing(false)}>Cancel</Button>}
          </div>
        </>
      )}
      {others.length > 0 && (
        <div className="ai-tool__actions" role="group" aria-label="Installed">
          {others.map((id) => (
            <Button key={id} onClick={() => onUse(id)}>
              Use {agentInfo(id).name}
            </Button>
          ))}
        </div>
      )}
      {error && <ErrorLine>{error}</ErrorLine>}
    </div>
  );
}

function ToolItem({ tool, onInstall }: { tool: AiTool; onInstall(): void }) {
  return (
    <li className="ai-tool__item">
      <div className="ai-tool__head">
        <span className="ai-tool__name">{tool.name}</span>
        <span className="ai-tool__state">Not installed</span>
      </div>
      {tool.canInstall ? (
        <p className="ai-tool__about">{aboutInstall(tool)}</p>
      ) : (
        <p className="ai-tool__about">
          Run <code className="selectable">{tool.installCommand}</code>, then Check again.
        </p>
      )}
      {ACCOUNTS[tool.id] && <p className="ai-tool__about">{ACCOUNTS[tool.id]}</p>}
      {tool.canInstall && (
        <Button kind="primary" onClick={onInstall}>
          Install and start
        </Button>
      )}
    </li>
  );
}

export interface InstalledAgents {
  installed(): Promise<readonly AgentId[]>;
  /** Makes it the chosen one. */
  use(id: AgentId): Promise<void>;
}

type Slot =
  | { kind: "checking" }
  | { kind: "missing"; status: AiToolStatus; checking: boolean; error: string | null }
  | { kind: "terminal"; install: boolean };

/** When the check fails the terminal starts anyway: the launcher explains a missing tool without installing it. */
export function AiToolSlot({
  check,
  chosen,
  agents,
  terminal,
  header,
}: {
  check(): Promise<AiToolStatus>;
  /** The agent that is looked for. */
  chosen: AgentId;
  agents?: InstalledAgents;
  terminal(install: boolean): ReactNode;
  header: ReactNode;
}) {
  const [slot, setSlot] = useState<Slot>({ kind: "checking" });
  const [installed, setInstalled] = useState<readonly AgentId[]>([]);
  const missing = slot.kind === "missing";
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
    // Checked once per pane.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const again = () => {
    if (slot.kind !== "missing") return;
    setSlot({ ...slot, checking: true, error: null });
    check().then(
      (status) =>
        setSlot(
          status.state === "missing"
            ? { kind: "missing", status, checking: false, error: null }
            : { kind: "terminal", install: false },
        ),
      (e: unknown) =>
        setSlot({
          ...slot,
          checking: false,
          error: `Could not check for the AI tools: ${toIpcError(e).message}`,
        }),
    );
  };
  useEffect(() => {
    if (!missing) return;
    let live = true;
    agents?.installed().then(
      (ids) => live && setInstalled(ids),
      () => undefined,
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [missing]);
  const looked = useRef(chosen);
  useEffect(() => {
    if (looked.current === chosen) return;
    looked.current = chosen;
    again();
    // Another was chosen, here or in Settings.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosen]);
  if (slot.kind === "terminal") return <>{terminal(slot.install)}</>;
  if (slot.kind === "checking") return <>{header}</>;
  return (
    <>
      {header}
      <AiToolPane
        status={slot.status}
        checking={slot.checking}
        error={slot.error}
        onCheck={again}
        others={installed.filter((id) => id !== chosen)}
        onUse={(id) =>
          void agents
            ?.use(id)
            .catch((e: unknown) =>
              setSlot({ ...slot, error: `Could not choose it: ${toIpcError(e).message}` }),
            )
        }
        onInstall={() => setSlot({ kind: "terminal", install: true })}
      />
    </>
  );
}

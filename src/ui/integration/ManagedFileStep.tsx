// Kodare's part of KODARE.md and of the file that an agent reads by itself. A change to an existing file is written only after its diff is
// confirmed. Kodare replaces only its own text, unchanged: any other part may hold the user's, and its update is an
// instruction given to the agent.
import { useState, type ReactNode } from "react";
import { errorText } from "../../ipc/errors";
import type { Baseline, BlockPlan, RenderedPrompt, WriteOutcome } from "../../ipc/types";
import { Button } from "../common/Button";
import { useStatusNote } from "../settings/statusNote";
import { useAction } from "../useAction";
import { useRead } from "../useRead";
import { AGENTS_MD_TEXT_VERSION, CLAUDE_MD_TEXT_VERSION } from "./agentFiles";
import { movedNote, needsAttention, partText } from "./integration";
import type { InitServices } from "./IntegrationSection";
import { KODARE_MD_TEXT_VERSION } from "./kodareMd";
import { ManagedBlockStep } from "./ManagedBlockStep";
import { RuleUpdates, useRuleUpdates, type RuleFileServices } from "./RuleUpdates";
import { UpdateInstruction, type SectionUpdate } from "./UpdateInstruction";

export interface ManagedFileServices {
  /** Null when it does not exist. */
  read(projectId: string): Promise<{ text: string; baseline: Baseline } | null>;
  /** `baseline` null: created, must not exist yet. */
  write(projectId: string, text: string, baseline: Baseline | null): Promise<WriteOutcome>;
  /** What `text` holds, and the text after what Kodare writes itself. */
  plan(projectId: string, text: string): Promise<BlockPlan>;
}

const FILES = {
  "KODARE.md": {
    id: "settings-kodare-md",
    part: "section",
    does: (agent: string) => `How ${agent} works with the tasks, decisions and worklog`,
    textVersion: KODARE_MD_TEXT_VERSION,
  },
  "CLAUDE.md": {
    id: "settings-claude-md",
    part: "block",
    does: (agent: string) => `Makes ${agent} read KODARE.md when it starts`,
    textVersion: CLAUDE_MD_TEXT_VERSION,
  },
  "AGENTS.md": {
    id: "settings-agents-md",
    part: "block",
    does: (agent: string) => `Asks ${agent} to read KODARE.md when it starts`,
    textVersion: AGENTS_MD_TEXT_VERSION,
  },
};

interface ManagedFileStepProps {
  /** The name of the one that starts next: it is the one that reads the files. */
  agent: string;
  n: number;
  file: keyof typeof FILES;
  projectId: string;
  services: ManagedFileServices;
  /** Where it is, in the Kodare layout: `.kodare/KODARE.md`. */
  name?: string;
  /** The AI workspace is not ready (the part names its folders). */
  blocked?: boolean;
  /** Changing reads the file again. */
  check?: number;
  /** Without it and `update` a part that may hold the user's text gets no update. */
  init?: InitServices;
  update?: SectionUpdate;
  /** The files whose updates are offered here too. */
  rules?: RuleFileServices;
  /** Without it there is no "Open in Documents". */
  open?(projectId: string): Promise<void>;
}

export function ManagedFileStep({
  agent,
  n,
  file,
  projectId,
  services,
  name = file,
  blocked = false,
  check = 0,
  init,
  update,
  rules,
  open,
}: ManagedFileStepProps) {
  const { id, part: partName, does, textVersion } = FILES[file];
  /** With what it was made from: the file may be read again while it is shown. */
  const [preview, setPreview] = useState<{
    before: string;
    after: string;
    baseline: Baseline | null;
  } | null>(null);
  const [note, setNote] = useStatusNote();
  const [busy, setBusy] = useState(false);
  const [instruction, setInstruction] = useState<RenderedPrompt | null>(null);
  const rendering = useAction();
  const ruleUpdates = useRuleUpdates(rules, projectId, check);
  const read = useRead(async () => {
    const found = await services.read(projectId);
    const plan = await services.plan(projectId, found?.text ?? "");
    return { text: found?.text ?? null, baseline: found?.baseline ?? null, plan };
  }, [projectId, services, check]);

  const step = (line: string, children?: ReactNode) => (
    <ManagedBlockStep n={n} id={id} title={name} line={line} done={false}>
      {children}
    </ManagedBlockStep>
  );
  if (read.failed) return step(partText({ kind: "error", message: errorText(read.error) }));
  if (!read.data) return step("…");
  const { text, baseline, plan } = read.data;
  const { state, next } = plan;
  const exists = text !== null;
  const byClaude = state.kind !== "upToDate" && next === null && init && update;

  const write = async (after: string, from: Baseline | null) => {
    setBusy(true);
    setNote(null);
    try {
      const outcome = await services.write(projectId, after, from);
      setNote(
        outcome.kind === "saved"
          ? { error: false, text: `${name} ${from ? "saved" : "created"}.` }
          : {
              error: true,
              text: `${name} changed on disk meanwhile; nothing was written. Look at the change again.`,
            },
      );
    } catch (e) {
      setNote({ error: true, text: `Could not write ${name}: ${errorText(e)}` });
    } finally {
      setBusy(false);
      read.again();
      // IDE.md is written with KODARE.md.
      ruleUpdates.reload();
    }
  };
  /** A new file is created at once, without a preview. */
  const start = () => {
    setNote(null);
    if (byClaude) rendering.run(() => update.render(projectId, text ?? ""), setInstruction);
    else if (next === null) return;
    else if (exists) setPreview({ before: text, after: next, baseline });
    else void write(next, null);
  };
  const action =
    state.kind === "notInstalled"
      ? exists
        ? `Add Kodare's ${partName}…`
        : `Create ${file}`
      : state.kind === "updateAvailable" || byClaude
        ? "Update…"
        : null;
  const part = { kind: "block", exists, state } as const;
  return (
    <ManagedBlockStep
      n={n}
      id={id}
      title={name}
      line={partText(part)}
      done={!needsAttention(part) && ruleUpdates.list.length === 0}
      explain={exists ? movedNote(state, textVersion) : does(agent)}
      action={action}
      busy={busy || rendering.busy}
      blocked={blocked}
      onAction={start}
      note={
        rendering.error === null
          ? note
          : { error: true, text: `Could not prepare the instruction: ${rendering.error}` }
      }
      preview={
        preview && {
          title: `Change ${name}`,
          intro: `Only Kodare's ${partName} changes. A backup of the file is kept.`,
          before: preview.before,
          after: preview.after,
          confirmLabel: `Write ${name}`,
          onConfirm: () => {
            setPreview(null);
            void write(preview.after, preview.baseline);
          },
          onCancel: () => setPreview(null),
        }
      }
    >
      {instruction && init && (
        <UpdateInstruction
          projectId={projectId}
          init={init}
          instruction={instruction}
          name={name}
          onClose={() => setInstruction(null)}
          onDone={(said) =>
            Promise.resolve(update?.delivered?.(projectId)).then(() => {
              setInstruction(null);
              ruleUpdates.reload();
              setNote({ error: false, text: said });
            })
          }
        />
      )}
      {rules && ruleUpdates.list.length > 0 && (
        <RuleUpdates
          projectId={projectId}
          services={rules}
          list={ruleUpdates.list}
          reload={ruleUpdates.reload}
          init={init}
          blocked={blocked}
        />
      )}
      {open && exists && (
        <div className="settings__actions">
          <Button
            busy={busy}
            onClick={() => {
              setNote(null);
              open(projectId).catch((e: unknown) =>
                setNote({ error: true, text: `Could not open ${name}: ${errorText(e)}` }),
              );
            }}
          >
            Open in Documents
          </Button>
        </div>
      )}
    </ManagedBlockStep>
  );
}

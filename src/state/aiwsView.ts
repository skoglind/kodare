// One set of rules for the Explorer's "AI workspace" node and Settings › Project. "Take ownership"
// is offered only where the owner record blocks and no other open project holds the lock.
import type { AiwsHeldBy, AiwsSource, AiwsState, AiwsStatus } from "../ipc/types";

export const STATE_TEXT: Record<AiwsState, { label: string; explanation: string }> = {
  ok: { label: "Ready", explanation: "The folder exists and Kodare can read and write it." },
  missing: {
    label: "Missing",
    explanation: "The folder does not exist.",
  },
  notADirectory: {
    label: "Not a folder",
    explanation: "This path is not a folder.",
  },
  inaccessible: {
    label: "No access",
    explanation: "The folder cannot be read.",
  },
  notWritable: {
    label: "Read-only",
    explanation: "Kodare cannot write to the folder, so there is no worklog.",
  },
  unconfirmed: {
    label: "Not confirmed",
    explanation:
      "It is outside the project. Kodare does not look at it until you trust this project.",
  },
  refused: {
    label: "Refused",
    explanation: "Kodare never uses this folder as an AI workspace. Choose another folder.",
  },
};

export function cautionNote(s: AiwsStatus): AiwsNote | null {
  if (s.caution === null) return null;
  return s.state === "refused"
    ? { tone: "error", text: `Refused: ${s.caution}.` }
    : {
        tone: "warning",
        text: `Sensitive folder: ${s.caution}. Choose another folder unless you mean it.`,
      };
}

export const SOURCE_TEXT: Record<AiwsSource, string> = {
  project: "this project's settings",
  builtin: "Kodare's default",
};

export const isKodareLayout = (s: AiwsStatus): boolean => s.insideRoot && s.wirePath === ".kodare";

/** Relative to the project root inside it; outside it `~/…` or absolute. */
export const shownAiwsPath = (s: AiwsStatus): string =>
  s.insideRoot && s.wirePath !== null ? s.wirePath || "." : (s.homePath ?? s.path);

export type AiwsNoteTone = "info" | "warning" | "error";
export interface AiwsNote {
  tone: AiwsNoteTone;
  text: string;
}

function holderText(h: AiwsHeldBy): string {
  if (h.thisProject)
    return `this project, open in another Kodare window${h.pid !== null ? ` (process ${h.pid})` : ""}`;
  if (h.name !== null && h.projectRoot !== null) return `the project ${h.name} (${h.projectRoot})`;
  return "another project open in Kodare";
}

export function ownerNotes(s: AiwsStatus): AiwsNote[] {
  const notes: AiwsNote[] = [];
  const o = s.owner;
  if (o?.kind === "other")
    notes.push({
      tone: "warning",
      text: `Kodare writes nothing there for this project: it belongs to the project ${o.name} (${o.projectRoot}). Choose another folder, or take ownership if ${o.name} no longer uses it.`,
    });
  else if (o?.kind === "unreadable")
    notes.push({
      tone: "error",
      text: `Kodare writes nothing there: it cannot read which project the folder belongs to (${o.reason}). Take ownership if it is this project's.`,
    });
  if (s.heldBy)
    notes.push({
      tone: "warning",
      text: `In use by ${holderText(s.heldBy)}. Kodare writes nothing there for this project until it is closed there.`,
    });
  return notes;
}

type AiwsAction = "create" | "trust" | "takeOwnership" | "initialize" | "checkAgain";

export function aiwsActions(s: AiwsStatus): AiwsAction[] {
  switch (s.state) {
    case "missing":
      return ["create"];
    case "unconfirmed":
      return ["trust"];
    case "ok": {
      const actions: AiwsAction[] = [];
      const blocked = s.owner?.kind === "other" || s.owner?.kind === "unreadable";
      if (s.heldBy) actions.push("checkAgain");
      else if (blocked) actions.push("takeOwnership");
      if (!s.heldBy && !blocked) actions.push("initialize");
      return actions;
    }
    case "notWritable":
      return s.heldBy ? ["checkAgain"] : [];
    default:
      return ["checkAgain"];
  }
}

/** Only when it is outside the project. */
export const hasOwnNode = (s: AiwsStatus | null): s is AiwsStatus => s !== null && !s.insideRoot;

export const browsable = (s: AiwsStatus): boolean => s.state === "ok" || s.state === "notWritable";

/** A refused folder is not the AI workspace: no badge. */
export const insideBadgePath = (s: AiwsStatus | null): string | null =>
  s !== null && s.insideRoot && s.state !== "refused" && s.wirePath !== null && s.wirePath !== ""
    ? s.wirePath
    : null;

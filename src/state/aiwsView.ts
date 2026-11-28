// How the project's AI workspace is shown (T-M5-07, T-M5-08; REQ-AIW-04, -05, -07): its state in words, what the owner
// record and the write lock say, and which actions apply. One set of rules for the Explorer's "AI workspace" node and
// the AI workspace section in Settings › Project, so both say the same thing.
//
// Confirmation of a path outside the project is the project trust (D-135): an `unconfirmed` AI workspace points to
// "Trust this project"; there is no separate confirm action. "Take ownership" is offered only where the write gate
// refuses by the owner record (another project's record, an unreadable one) and no other open project holds the lock
// (H9: then the only way is to close that project there).
import type { AiwsHeldBy, AiwsSource, AiwsState, AiwsStatus } from "../ipc/types";

/** The state's short label and what it means for the user. */
export const STATE_TEXT: Record<AiwsState, { label: string; explanation: string }> = {
  ok: { label: "Ready", explanation: "The folder exists and Kodare can read and write it." },
  missing: {
    label: "Missing",
    explanation:
      "The folder does not exist. Kodare creates it only when you choose Create; there is no worklog until then.",
  },
  notADirectory: {
    label: "Not a folder",
    explanation:
      "Something that is not a folder is at this path: nothing is shown or written there.",
  },
  inaccessible: {
    label: "No access",
    explanation: "The folder cannot be read (no permission, or a part of the path is missing).",
  },
  notWritable: {
    label: "Read-only",
    explanation:
      "The folder can be read but not written: files open read-only and there is no worklog.",
  },
  unconfirmed: {
    label: "Not confirmed",
    explanation:
      "It is outside the project (or reached through a link) and the project is not trusted: Kodare does not look at it until you trust this project.",
  },
  refused: {
    label: "Refused",
    explanation:
      "Kodare never uses this folder as an AI workspace: nothing is shown or written there. Choose another folder.",
  },
};

/**
 * The backend's caution about the folder (D-143, F-M5-07, F-M5-08): why it is refused (error), or a warning about a
 * sensitive folder that is still used; null when there is none.
 */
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
  global: "the global default",
  builtin: "Kodare's default",
};

/** The path as the user reads it: relative to the project when inside it, else absolute (T-M5-08). */
export const shownAiwsPath = (s: AiwsStatus): string =>
  s.insideRoot && s.wirePath !== null ? (s.wirePath === "" ? "." : s.wirePath) : s.path;

/** The folder's last name (the node's label). */
export const folderName = (path: string): string => {
  const trimmed = path.replace(/\/+$/, "");
  return trimmed.slice(trimmed.lastIndexOf("/") + 1) || trimmed || "/";
};

export type AiwsNoteTone = "info" | "warning" | "error";
export interface AiwsNote {
  tone: AiwsNoteTone;
  text: string;
}

/** Who holds the lock, in words. */
export function holderText(h: AiwsHeldBy): string {
  if (h.thisProject)
    return `this project, open in another Kodare window${h.pid !== null ? ` (process ${h.pid})` : ""}`;
  if (h.name !== null && h.projectRoot !== null) return `the project ${h.name} (${h.projectRoot})`;
  return "another project open in Kodare";
}

/** What the owner record and the lock say (AC-M5-06, AC-M5-07, H9); nothing when all is well. */
export function ownerNotes(s: AiwsStatus): AiwsNote[] {
  const notes: AiwsNote[] = [];
  const o = s.owner;
  if (o?.kind === "other")
    notes.push({
      tone: "warning",
      text: `Its owner record names the project ${o.name} (${o.projectRoot}). One AI workspace serves one project: their worklog, decisions and resumption would collide, so Kodare writes nothing there for this project and starts Claude Code without the resume line. Give this project its own AI workspace, or take ownership if ${o.name} no longer uses it.`,
    });
  else if (o?.kind === "moved")
    notes.push({
      tone: "info",
      text: `This project used it at ${o.previousRoot} before (moved or copied); the owner record follows this project at its next write.`,
    });
  else if (o?.kind === "unreadable")
    notes.push({
      tone: "error",
      text: `Its owner record cannot be used (${o.reason}): Kodare writes nothing there until you take ownership.`,
    });
  if (s.heldBy)
    notes.push({
      tone: "warning",
      text: `In use by ${holderText(s.heldBy)}. One AI workspace serves one open project: Kodare writes nothing there for this project (no worklog, no resume line) until that project is closed there.`,
    });
  return notes;
}

export type AiwsAction = "create" | "trust" | "takeOwnership" | "initialize" | "checkAgain";

/** The actions that apply to the AI workspace now, in the order shown. */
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

/** Whether the Explorer shows the AI workspace as its own node: only when it is outside the project (REQ-AIW-10). */
export const hasOwnNode = (s: AiwsStatus | null): s is AiwsStatus => s !== null && !s.insideRoot;

/** Whether its files can be listed (the node's tree). */
export const browsable = (s: AiwsStatus): boolean => s.state === "ok" || s.state === "notWritable";

/** The project folder's row that carries the "AI workspace" badge: the AI workspace inside the root (D-138). */
/** A refused folder (D-143) carries no badge: it is not the AI workspace. */
export const insideBadgePath = (s: AiwsStatus | null): string | null =>
  s !== null && s.insideRoot && s.state !== "refused" && s.wirePath !== null && s.wirePath !== ""
    ? s.wirePath
    : null;

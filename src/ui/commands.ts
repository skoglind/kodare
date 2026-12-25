import type { AgentInfo } from "../ipc/types";
import { agentOf } from "../state/agents";
import {
  SHORTCUT_IDS,
  shortcutName,
  keyText,
  keyTextFor,
  shortcutLabel,
  shortcutStore,
  type Bindings,
  type ShortcutAction,
} from "../state/shortcuts";
import { promptKeys } from "../terminal/keys";

export interface PaletteCommand {
  /** Null for keys that are only listed: they act where their area has the focus. */
  action: ShortcutAction | null;
  name: string;
  keys: string;
  area?: string;
}

const areaKeys = ({
  id,
  name,
}: AgentInfo): (readonly [area: string, name: string, keys: string])[] => [
  ["Terminal", "Copy", keyTextFor("Mod+Shift+C, or Mod+C with text selected", "Mod+C")],
  ["Terminal", "Paste", keyTextFor("Mod+Shift+V, Mod+V", "Mod+V")],
  ["Terminal", "Find in the scrollback", keyTextFor("Mod+Shift+F", "Mod+F")],
  ...(promptKeys(id, "claude")
    ? [["Terminal", `New line in ${name}'s prompt`, "Shift+Enter"] as const]
    : []),
  ["Terminal", "Open a link or a project file", keyText("Mod+click")],
  ["Editor", "Find and replace", keyText("Mod+F")],
  ["Editor", "Next / previous match", "F3 / Shift+F3"],
  ["Editor", "Go to line", keyText("Mod+G")],
  ["Editor", "Open the commit of the caret's line (Git blame)", keyText("Mod+Alt+B")],
  ["Documents", "Move the focused tab left / right", keyText("Mod+Shift+Left / Right")],
  ["Explorer", "Rename", "F2"],
  ["Explorer", "Move to the trash", "Delete"],
  ["Explorer", "Cut / copy / paste files", keyText("Mod+X / Mod+C / Mod+V")],
  ["Explorer", "Select every shown row", keyText("Mod+A")],
  ["Explorer", "List the tree again", "F5"],
  ["Explorer", "Context menu", "Shift+F10"],
  ["Diff", "Next / previous change", "N / P"],
  ["Tasks", "Move the task in the backlog", "Alt+Up / Alt+Down"],
  ["Tasks", "Move the task to the top / bottom", "Alt+Home / Alt+End"],
  ["Pictures", "Move to the trash", "Delete"],
  ["Explorer", "Go to Search in files", keyText("Mod+F")],
];

/** The others act on a project: without one they are only listed. */
const WITHOUT_PROJECT: ReadonlySet<ShortcutAction> = new Set<ShortcutAction>([
  "openFolder",
  "toggleFullscreen",
  "fontBigger",
  "fontSmaller",
  "fontReset",
  "zoomIn",
  "zoomOut",
  "zoomReset",
  "shortcutList",
  "openSettings",
  "documentsWindow",
]);

export function paletteCommands(
  bindings: Bindings = shortcutStore.getState().bindings,
  hasProject = true,
  agent: AgentInfo = agentOf(null),
): PaletteCommand[] {
  const own: PaletteCommand[] = SHORTCUT_IDS.map((id) =>
    id === "selectProject"
      ? { action: null, name: "Project tab 1 … 9", keys: shortcutLabel(id, bindings) }
      : {
          action: id === "quickOpen" || !(hasProject || WITHOUT_PROJECT.has(id)) ? null : id,
          name:
            id === "quickOpen" ? "Go to file (this list without >)" : shortcutName(id, agent.name),
          keys: shortcutLabel(id, bindings),
        },
  );
  return [
    ...own,
    ...areaKeys(agent).map(([area, name, keys]) => ({ action: null, name, keys, area })),
  ];
}

export function filterCommands(
  list: readonly PaletteCommand[],
  query: string,
): readonly PaletteCommand[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return list;
  return list.filter((c) => {
    const text = `${c.name} ${c.keys} ${c.area ?? ""}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

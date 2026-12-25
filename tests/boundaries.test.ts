// @vitest-environment node
// Only src/ipc/ may import Tauri APIs, and which folder of src/ may import which. Tests are free.
import { posix } from "node:path";
import { describe, expect, it } from "vitest";
import { read, sources, walk } from "./helpers/repo";

/**
 * Besides the folder itself: folders, or single modules of them. A folder that is not listed (the
 * windows) and the files of src/ put the app together and may import everything but a feature.
 */
const ALLOWED: Readonly<Record<string, readonly string[]>> = {
  ipc: [],
  text: [],
  // claudeInput is the one gate for the lines Kodare types into Claude Code; it holds no view.
  state: ["ipc", "text", "terminal/claudeInput"],
  // Only the type of the terminals' settings store.
  session: ["ipc", "text", "state", "terminal/liveTerminals"],
  terminal: ["ipc", "text", "state"],
  "terminal's components": ["ipc", "text", "state", "ui"],
  widgets: ["ipc", "text", "state", "ui"],
  ui: ["ipc", "text", "state", "session", "terminal", "widgets", "appBuild", "diagnostics"],
  features: [
    "ipc",
    "text",
    "state",
    "ui",
    "widgets",
    "terminal/claudeInput",
    "terminal/statusPoller",
    // What the Tasks window and the Decision Inbox window share.
    "windows/secondaryWindow",
    "windows/sideWindow",
    "windows/windowForms",
    "windows/WindowParts",
  ],
};
const FOLDER_EXCEPTIONS: Readonly<Record<string, string>> = {
  "state/viewState.ts -> ui/documents/CodeView":
    "type only: the editor owns the type of the editors kept per tab",
};

/** They may import a feature, and only its index.ts. No feature imports another. */
const COMPOSITION_ROOT = [
  "App.tsx",
  "bootstrap.ts",
  "dataSources.ts",
  "documentsWindow/pictures.ts",
  "openSession.ts",
  "unsavedWork.ts",
  "windows/inboxWindow.tsx",
  "windows/mainLink.ts",
  "windows/tasksWindow.tsx",
  "ui/ProjectTabs.tsx",
  "ui/ProjectView.tsx",
  // They show the features' views and sections.
  "ui/documents/DocumentView.tsx",
  "ui/documents/DocumentsHost.ts",
  "ui/documents/DocumentsPanel.tsx",
  "ui/settings/SettingsView.tsx",
  "ui/settings/services.ts",
  "widgets/WorkspaceHost.ts",
];

interface Import {
  from: string;
  to: string;
}
const imports: Import[] = sources()
  .map((f) => f.replace("src/", ""))
  .flatMap((f) =>
    [...read(`src/${f}`).matchAll(/\b(?:from|import)\s*\(?\s*["'](\.[^"']+)["']/g)].map((m) => ({
      from: f,
      to: posix.join(posix.dirname(f), m[1]!),
    })),
  )
  .filter(({ to }) => !to.startsWith("../"));

const featureOf = (path: string): string | undefined => /^features\/([^/]+)/.exec(path)?.[1];

function folderAllows({ from, to }: Import): boolean {
  const folder = from.split("/")[0]!;
  const row = folder === "terminal" && from.endsWith(".tsx") ? "terminal's components" : folder;
  return (
    !Object.hasOwn(ALLOWED, row) ||
    [folder, ...ALLOWED[row]!].some((a) => to === a || to.startsWith(`${a}/`))
  );
}

function featureAllows({ from, to }: Import): boolean {
  if (featureOf(from) !== undefined) return featureOf(from) === featureOf(to);
  return COMPOSITION_ROOT.includes(from) && /^features\/[^/]+(\/index)?$/.test(to);
}

/** Compared with the exceptions, so one that is no longer needed fails too. */
const refused = (list: Import[], allows: (i: Import) => boolean): string[] =>
  list
    .filter((i) => !allows(i))
    .map(({ from, to }) => `${from} -> ${to}`)
    .sort();

describe("frontend IPC boundary", () => {
  it("no module outside src/ipc imports @tauri-apps/*", () => {
    const offenders = walk("src", /^src\/(?!ipc\/).*\.tsx?$/).filter((f) =>
      /from\s+["']@tauri-apps\/|import\(\s*["']@tauri-apps\//.test(read(f)),
    );
    expect(offenders, "call Rust through src/ipc/commands.ts").toEqual([]);
  });
});

describe("the folders of src/", () => {
  it("a folder imports only what the table allows", () => {
    const list = imports.filter(({ to }) => featureOf(to) === undefined);
    expect(refused(list, folderAllows)).toEqual(Object.keys(FOLDER_EXCEPTIONS));
  });

  it("no feature imports another, and only the composition root imports a feature's index", () => {
    const list = imports.filter(({ to }) => featureOf(to) !== undefined);
    expect(
      refused(list, featureAllows),
      "move what both need to src/state, src/text or src/ui/common",
    ).toEqual([]);
    expect(COMPOSITION_ROOT.filter((f) => !list.some(({ from }) => from === f))).toEqual([]);
  });
});

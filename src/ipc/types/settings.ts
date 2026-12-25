import type { AgentId } from "./terminal";
import type { MaxAgents, PauseAfter, UsageRules } from "./usage";

/** What the user lets Claude Code do with the task list by itself; `kodare-task` refuses the rest. */
export interface TaskRules {
  /** 1 to 20. */
  inProgressPerAgent: number;
  /** Who changes the status of a task in review: `claude` is the user and Claude Code. */
  inReviewBy: "user" | "claude";
  reorderBy: "user" | "claude";
}

/** What closing Kodare does with what runs in the terminals' service. */
export type OnClose = "ask" | "keep" | "end";

export interface EffectiveSettings {
  /** `service`: read once at start. */
  terminal: { fontSize: number; service?: boolean; onClose?: OnClose; agent?: AgentId };
  /** The project's own patterns. */
  explorer: { exclude: string[] };
  aiWorkspace: { projectDirectory: string | null };
  /** Applied when a session starts. */
  claude: {
    autoInstall: boolean;
    resumeFromWorklog: boolean;
    /** A desktop notification while Kodare is not focused. */
    notifyWaiting: NotifyWaiting;
    /** News from Anthropic in the Claude widget. */
    news: boolean;
    usageRules: UsageRules;
    maxAgents: MaxAgents;
    pauseAfterMinutes: PauseAfter;
    /** When one that is quiet is asked to take the next work while the user is away. */
    keepGoingAfterMinutes: PauseAfter;
  };
  tasks: TaskRules;
  /** Every known widget once, in the configured order. */
  workspace: {
    widgets: WidgetSetting[];
  };
  /** Global only; the token is never in settings. */
  jira: {
    url: string | null;
    email: string | null;
    /** Project only; null: the built query ("assigned to me"). */
    jql: string | null;
  };
  /** Only the changed ones, action → keys; "" turns one off. */
  keyboard: { shortcuts: Record<string, string> };
  /** Global only. */
  documents: {
    keepDrafts: boolean;
  };
  /** Global only. The backend resolves `system`. `zoom` in percent (50–300). */
  appearance: {
    theme: ThemePreference;
    darkPalette: DarkPalette;
    lightPalette: LightPalette;
    accent: Accent;
    zoom: number;
  };
  /** Start with `WEBKIT_DISABLE_DMABUF_RENDERER=1`, for a blank window on some drivers; read at start. */
  rendering: { safe: boolean };
  /** Global only: how long a picture in `.kodare/pictures/` is kept. */
  pictures: { keepDays: KeepDays };
}

/** `system` follows the desktop (dark when it states no preference). */
export type ThemePreference = "dark" | "light" | "system";
export type DarkPalette = "dark" | "soft" | "black";
export type LightPalette = "light" | "warm";
/** As `<html data-palette>`: the colours of the effective theme. */
export type Palette = DarkPalette | LightPalette;
/** As `<html data-accent>`. */
export type Accent = "blue" | "green" | "violet" | "orange" | "pink" | "grey";
/** As `<html data-theme>`. */
export type Theme = "dark" | "light";

/** The effective theme, and the zoom the backend applies to the webview. */
export interface Look {
  theme: Theme;
  palette: Palette;
  accent: Accent;
  /** In percent. */
  zoom: number;
}

/** `questions`: not when it has finished. */
export type NotifyWaiting = "questions" | "all" | "off";
/** 1 to 3650 days; "off": for ever. */
export type KeepDays = number | "off";

export type WidgetId =
  | "jira"
  | "github"
  | "git"
  | "claude"
  | "usage"
  | "pictures"
  /** Tabs of their own beside Widgets. */
  | "tasksTab"
  | "decisionsTab";
export interface WidgetSetting {
  id: WidgetId;
  visible: boolean;
}

export interface SettingsLoaded {
  settings: EffectiveSettings;
  notices: string[];
  /** The global file's SHA-256 as read (null: no file): the baseline of a write. */
  globalVersion: string | null;
  /** Of `.kodare/settings.json` and `.kodare/config.json` together: the baseline of a project write. */
  projectVersion: string | null;
  /** Null without a project. */
  shared: SharedConfig | null;
}

/** Whether Git sees `.kodare/config.json`; when not, a preview of the offered `.gitignore`. */
export type GitignoreStatus =
  | { state: "shared" }
  | { state: "offer"; current: string | null; proposed: string }
  | { state: "unavailable"; reason: string };

export interface SharedConfig {
  exclude: string[];
  /** Null: the global one applies. */
  maxAgents: MaxAgents | null;
  /** Null: the global one applies. */
  keepGoingAfterMinutes: PauseAfter | null;
  /** Null: the global one applies. */
  onClose: OnClose | null;
  /** Null: the global one applies. */
  agent: AgentId | null;
  /** Null: the global one applies. */
  tasks: { [K in keyof TaskRules]: TaskRules[K] | null };
  gitignore: GitignoreStatus;
  /**
   * Set when the AI workspace is `.kodare/`: what of it is shared in Git; `config.json` follows it and `gitignore`
   * does not apply.
   */
  layout: LayoutShareStatus | null;
}

export interface LayoutShareItem {
  name: string;
  folder: boolean;
  shared: boolean;
}

/** `.kodare/.gitignore` is the record. */
export interface LayoutShareStatus {
  items: LayoutShareItem[];
  /** Null: none; passed back with a change. */
  current: string | null;
  /** Why Kodare cannot change it (rules it did not write, a link …). */
  problem: string | null;
}

/** The backend refuses others; `null` removes a key. */
export type WritableSetting =
  | "terminal.fontSize"
  | "terminal.service"
  | "terminal.onClose"
  | "terminal.agent"
  | "claude.resumeFromWorklog"
  | "claude.notifyWaiting"
  | "claude.news"
  | "claude.usageRules"
  | "claude.maxAgents"
  | "claude.pauseAfterMinutes"
  | "claude.keepGoingAfterMinutes"
  | "pictures.keepDays"
  | "workspace.widgets"
  | "jira.url"
  | "jira.email"
  | "keyboard.shortcuts"
  | "documents.keepDrafts"
  | "appearance.theme"
  | "appearance.darkPalette"
  | "appearance.lightPalette"
  | "appearance.accent"
  | "appearance.zoom"
  | "rendering.safe"
  | "tasks.inProgressPerAgent"
  | "tasks.inReviewBy"
  | "tasks.reorderBy";
export interface SettingPatch {
  key: WritableSetting;
  value: unknown;
}

/** The backend refuses others. */
export type ProjectWritableSetting =
  | "aiWorkspace.directory"
  | "explorer.exclude"
  | "workspace.widgets"
  | "jira.url"
  | "jira.email"
  | "jira.jql"
  | "claude.maxAgents"
  | "claude.keepGoingAfterMinutes"
  | "terminal.onClose"
  | "terminal.agent"
  | "tasks.inProgressPerAgent"
  | "tasks.inReviewBy"
  | "tasks.reorderBy";
export interface ProjectSettingPatch {
  key: ProjectWritableSetting;
  value: unknown;
}

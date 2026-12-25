import type {
  AgentId,
  JiraTest,
  StatuslineStatus,
  TerminalServiceView,
  TokenStatus,
} from "../../ipc/types";
import type { GlobalSettingsStore } from "../../state/settingsStore";
import type { SettingsWriters } from "../../state/settingsWriters";
import type { UsageControlStore } from "../../features/claude";
import type { SettingsTab } from "./fieldDrafts";
import type { ProjectSettingsServices } from "./ProjectSettings";

export interface SettingsViewServices {
  store: GlobalSettingsStore;
  write: SettingsWriters["global"];
  /** `GET /myself` with the project's Jira site. */
  jiraTest?(projectId: string): Promise<JiraTest>;
  /**
   * The token is never read back. `set` takes the site's host as shown (refused when the site is
   * another one now); `confirmSite` confirms a site only the project's file names.
   */
  jiraToken?: {
    status(projectId: string): Promise<TokenStatus>;
    set(token: string, host: string, projectId: string): Promise<TokenStatus>;
    remove(projectId: string): Promise<TokenStatus>;
    confirmSite(host: string, projectId: string): Promise<TokenStatus>;
  };
  /** Every project's, after the user confirmed turning `documents.keepDrafts` off. */
  clearDrafts?(): Promise<void>;
  /** Without it, or where the system has none, the setting is not shown. */
  terminalService?(): Promise<TerminalServiceView>;
  endTerminals?(sessions: string[]): Promise<void>;
  agents?: {
    /** Of those Kodare can start. */
    installed(): Promise<readonly AgentId[]>;
    /** Null: no terminal has started one. */
    running(projectId: string): AgentId | null;
    /** The upper terminal, after its own question when something runs in it. */
    restart(projectId: string): void;
  };
  /** Without it the address is plain text. */
  openUrl?(url: string): Promise<void>;
  /** Without it the view shows the global settings only. */
  project?: ProjectSettingsServices;
  /** The statusline hook in `~/.claude/settings.json`. */
  usage?: {
    status(): Promise<StatuslineStatus>;
    install(version: string | null): Promise<StatuslineStatus>;
    uninstall(version: string | null): Promise<StatuslineStatus>;
  };
  /** The rules' tab marks the level in force. */
  usageControl?: UsageControlStore;
  /** Kept per project in its project.json; without it the view remembers it while Kodare runs. */
  advanced?: {
    open(projectId: string): readonly SettingsTab[];
    set(projectId: string, tab: SettingsTab, open: boolean): void;
  };
}

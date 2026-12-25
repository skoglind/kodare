// Lets the app supply live terminals without ProjectView depending on xterm or Tauri; tests render it without a host.
import { createContext, type ReactNode } from "react";
import type { TerminalRole } from "../state/layout";

export interface TerminalSlot {
  projectId: string;
  role: TerminalRole;
  title: string;
  active: boolean;
  /** Relative to the root, from project.json. */
  cwd: string | null;
  root: string;
  zoomed: boolean;
  toggleZoom(): void;
}

export type RenderTerminal = (slot: TerminalSlot) => ReactNode;

export const TerminalHost = createContext<RenderTerminal | null>(null);

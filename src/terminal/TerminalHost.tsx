// Lets the app supply live terminals to ProjectView without ProjectView depending on xterm or Tauri: tests render
// ProjectView without a host (placeholders); main.tsx provides one that renders TerminalPane.
import { createContext, type ReactNode } from "react";
import type { TerminalRole } from "../state/layout";

export interface TerminalSlot {
  projectId: string;
  role: TerminalRole;
  title: string;
  active: boolean;
  /** Recorded working directory (relative to the root) from project.json. */
  cwd: string | null;
  /** The project's root directory. */
  root: string;
  /** Whether this pane is zoomed to fill the terminal area. */
  zoomed: boolean;
  toggleZoom(): void;
}

export type RenderTerminal = (slot: TerminalSlot) => ReactNode;

export const TerminalHost = createContext<RenderTerminal | null>(null);

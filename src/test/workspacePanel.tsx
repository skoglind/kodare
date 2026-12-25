import type { ComponentProps } from "react";
import { vi } from "vitest";
import type { EffectiveSettings } from "../ipc/types";
import { createGlobalSettingsStore } from "../state/settingsStore";
import { WorkspacePanel } from "../widgets/WorkspacePanel";

type PanelProps = ComponentProps<typeof WorkspacePanel>;

export function panel(
  services: Omit<PanelProps["services"], "openFile"> & Partial<PanelProps["services"]>,
  props: Partial<PanelProps> = {},
) {
  return (
    <WorkspacePanel
      projectId="p1"
      services={{ openFile: vi.fn(), ...services }}
      collapsed={[]}
      shown
      onCollapse={vi.fn()}
      {...props}
    />
  );
}

export function settingsShowing(id: string, more: Record<string, unknown> = {}) {
  const store = createGlobalSettingsStore();
  store.setState({
    settings: {
      workspace: { widgets: [{ id, visible: true }] },
      ...more,
    } as unknown as EffectiveSettings,
  });
  return store;
}

import { vi } from "vitest";
import type { AppServices } from "../App";
import { createClaudeWaiting } from "../state/claudeWaiting";
import { createDecisionNotices } from "../features/decisions/notices";
import { NO_DECISIONS } from "../state/decisions";
import { createStore } from "zustand/vanilla";
import type { IdlePauseState } from "../features/claude/following";
import type { UsageControlState } from "../features/claude/usageControl";
import { createRunNotice } from "../state/runNotice";
import { createSource } from "../state/sources";
import type { UsageData } from "../ipc/types";

export function testServices(overrides: Partial<AppServices> = {}): AppServices {
  const usage = createSource<UsageData>({
    fetch: () => new Promise(() => undefined),
    interval: null,
  });
  return {
    pickDirectory: vi.fn(async () => null),
    toggleFullscreen: vi.fn(async () => undefined),
    adjustFontSize: vi.fn(),
    adjustZoom: vi.fn(),
    newDocument: vi.fn(),
    documentCommand: vi.fn(),
    confirmCloseProject: vi.fn(async () => true),
    quickOpen: {
      last: () => null,
      refresh: vi.fn(async () => ({ files: [], limited: false })),
      recents: () => [],
      choose: vi.fn(),
    },
    diagnostics: { report: vi.fn(async () => ""), copy: vi.fn(async () => undefined) },
    openUrl: vi.fn(async () => undefined),
    recentProjects: vi.fn(async () => []),
    copyText: vi.fn(async () => undefined),
    openSettings: vi.fn(),
    openSetUp: vi.fn(),
    openNextDecision: vi.fn(),
    openDecisionInbox: vi.fn(),
    openDocumentsWindow: vi.fn(),
    openUsageRules: vi.fn(),
    usageOf: () => usage,
    computerSource: createSource({ fetch: () => new Promise(() => undefined), interval: null }),
    gitSource: () => null,
    decisions: NO_DECISIONS,
    decisionNotices: createDecisionNotices(NO_DECISIONS, { open: vi.fn(), openAll: vi.fn() }),
    runNotice: createRunNotice({
      status: async () => ({ previous: null, pageEnd: null }),
      draftsOn: () => false,
    }).store,
    claudeWaiting: createClaudeWaiting({ isActive: () => false }),
    idlePause: createStore<IdlePauseState>(() => ({ saved: {} })),
    usageControl: {
      store: createStore<UsageControlState>(() => ({ byProject: {} })),
      ignore: vi.fn(async () => undefined),
      cancel: vi.fn(async () => undefined),
      resume: vi.fn(async () => undefined),
    },
    ...overrides,
  };
}

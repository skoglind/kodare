import type { EffectiveSettings, SharedConfig, UsageQuotaRules, UsageRules } from "../ipc/types";
import { DEFAULT_WIDGETS } from "../state/settingsStore";

const quota = (rows: [number, number][], limit: number): UsageQuotaRules => ({
  rows: rows.map(([from, maxAgents]) => ({ from, maxAgents })),
  noNewAgents: limit,
  agentsFinish: limit,
  noNewTask: limit,
  mainStops: 97,
  afterReset: "resume",
});

const USAGE_RULES: UsageRules = {
  mode: "enforce",
  computer: true,
  fiveHour: quota(
    [
      [0, 10],
      [70, 2],
      [85, 0],
      [97, 0],
    ],
    85,
  ),
  sevenDay: quota(
    [
      [0, 10],
      [75, 2],
      [90, 2],
      [95, 0],
      [98, 0],
    ],
    90,
  ),
};

export const effectiveSettings = (patch: Partial<EffectiveSettings> = {}): EffectiveSettings => ({
  terminal: { fontSize: 13 },
  explorer: { exclude: ["target"] },
  aiWorkspace: { projectDirectory: null },
  claude: {
    autoInstall: false,
    resumeFromWorklog: true,
    notifyWaiting: "questions",
    news: false,
    usageRules: USAGE_RULES,
    maxAgents: "none",
    pauseAfterMinutes: 10,
    keepGoingAfterMinutes: "off",
  },
  workspace: {
    widgets: [...DEFAULT_WIDGETS],
  },
  jira: {
    url: "https://acme.atlassian.net",
    email: null,
    jql: null,
  },
  keyboard: { shortcuts: {} },
  tasks: { inProgressPerAgent: 1, inReviewBy: "claude", reorderBy: "user" },
  documents: {
    keepDrafts: true,
  },
  appearance: {
    theme: "system",
    darkPalette: "dark",
    lightPalette: "light",
    accent: "blue",
    zoom: 100,
  },
  rendering: { safe: false },
  pictures: { keepDays: 30 },
  ...patch,
});

export const sharedConfig = (patch: Partial<SharedConfig> = {}): SharedConfig => ({
  exclude: [],
  maxAgents: null,
  keepGoingAfterMinutes: null,
  onClose: null,
  agent: null,
  tasks: { inProgressPerAgent: null, inReviewBy: null, reorderBy: null },
  gitignore: { state: "shared" },
  layout: null,
  ...patch,
});

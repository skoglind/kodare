import { onTestFinished } from "vitest";
import { projectAgents } from "../state/agents";

/** For this test, the agent of every project. */
export function onlyCodex(): void {
  const before = projectAgents.getState();
  projectAgents.setState({ default: "codex", chosen: {}, byProject: {} });
  onTestFinished(() => projectAgents.setState(before));
}

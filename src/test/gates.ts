// The question about trust and the start of the terminals, for tests that are about something else.
import { createProjectTrust, type ProjectTrustStore } from "../state/projectTrust";
import { createSetupOffers } from "../ui/setup/setupOffer";
import { createTerminalGate } from "../state/terminalGate";

/** No answer comes: nothing is trusted, and nothing is asked. */
export const NO_TRUST: ProjectTrustStore = createProjectTrust({
  status: () => new Promise(() => undefined),
  set: () => new Promise(() => undefined),
});

/** The terminals of these projects start at once. */
export function openGates(...projectIds: string[]) {
  const gate = createTerminalGate({
    status: () => new Promise(() => undefined),
    start: () => new Promise(() => undefined),
  });
  const setup = createSetupOffers();
  for (const id of projectIds) {
    gate.setState((s) => ({ byProject: { ...s.byProject, [id]: { kind: "allowed" } } }));
    setup.getState().offer(id, null);
  }
  return { gate, setup, trust: NO_TRUST };
}

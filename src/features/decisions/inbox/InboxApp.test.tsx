import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { InboxSnapshot } from "../../../ipc/types";

import { detailOf, storeWith } from "../../../test/decisionFixtures";
import { createDecisionDrafts } from "../drafts";
import { InboxApp } from "./InboxApp";
import { createInboxState } from "./inboxState";

const projects = [
  { id: "p1", name: "my-project", root: "/home/u/my-project", agent: "claude" as const },
  { id: "p2", name: "kodare-site", root: "/home/u/kodare-site", agent: "claude" as const },
];

async function setup() {
  const decisions = storeWith([detailOf()]).store;
  decisions.getState().track("p2");
  let push: (s: InboxSnapshot) => void = () => undefined;
  const services = {
    listen: vi.fn(async (cb: (s: InboxSnapshot) => void) => void (push = cb)),
    setAlwaysOnTop: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    closeHeard: vi.fn(async () => undefined),
    settle: vi.fn(async () => ["p1"]),
    openFile: vi.fn(async () => undefined),
  };
  const inbox = createInboxState(services);
  const answering = { drafts: createDecisionDrafts({ answer: vi.fn() }) };
  const send = (s: Partial<InboxSnapshot> = {}) =>
    act(() =>
      push({
        projects,
        active: "p1",
        request: null,
        alwaysOnTop: false,
        closeAsked: 0,
        keepDrafts: true,
        keepAsked: null,
        ...s,
      }),
    );
  render(<InboxApp inbox={inbox} decisions={decisions} answering={answering} copy={vi.fn()} />);
  await act(() => inbox.getState().start());
  send();
  await act(async () => undefined);
  return { services, send, answering };
}

it("closing with an unsent answer asks first: Cancel keeps it, Discard drops it", async () => {
  const { send, services, answering } = await setup();
  act(() => {
    for (const id of ["p1", "p2"]) answering.drafts.getState().start(id, detailOf(), "answer");
  });
  send({ closeAsked: 1 });
  const dialog = await screen.findByRole("alertdialog", {
    name: "Close without saving your answer?",
  });
  expect(within(dialog).getAllByRole("listitem")).toHaveLength(1);
  expect(dialog.textContent).toContain("Answer to DEC-000012 in my-project");
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(Object.keys(answering.drafts.getState().drafts)).toHaveLength(2);
  expect(services.close).not.toHaveBeenCalled();
  send({ closeAsked: 2 });
  fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
  await waitFor(() => expect(services.close).toHaveBeenCalledTimes(1));
  // The other project's is kept as a draft: neither asked about nor dropped.
  expect(Object.keys(answering.drafts.getState().drafts)).toEqual(["p2\nDEC-000012"]);
});

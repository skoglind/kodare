import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import type { EffectiveSettings, TokenStatus } from "../../ipc/types";
import { createGlobalSettingsStore } from "../../state/settingsStore";
import type { SettingsViewServices } from "../../ui/settings/services";
import type { WidgetPatch } from "../../ui/settings/widgetScope";
import { JiraSection } from "./JiraSection";

type Jira = EffectiveSettings["jira"];
const TOKEN = "secret-token-canary";

async function show(first: Partial<Jira>, status: () => TokenStatus) {
  const keyring = async (): Promise<TokenStatus> => ({ kind: "keyring" });
  const jiraToken = {
    status: vi.fn(async () => status()),
    set: vi.fn(keyring),
    remove: vi.fn(keyring),
    confirmSite: vi.fn(keyring),
  };
  const jiraTest = vi.fn(async () => ({ kind: "ok" as const, displayName: "Ada" }));
  const services = {
    store: createGlobalSettingsStore(),
    write: vi.fn(),
    jiraTest,
    jiraToken,
  } as unknown as SettingsViewServices;
  function Harness() {
    const [jira, setJira] = useState<Jira>({ url: null, email: null, jql: null, ...first });
    const save = async (patch: WidgetPatch[]) => {
      const next = Object.fromEntries(patch.map((p) => [p.key.replace("jira.", ""), p.value]));
      setJira((j) => ({ ...j, ...next }));
      return { kind: "saved" } as const;
    };
    const settings = { jira } as EffectiveSettings;
    return (
      <JiraSection
        services={services}
        projectId="p1"
        scope={{ settings, projectName: "p1", save }}
      />
    );
  }
  render(<Harness />);
  await act(async () => undefined);
  return { ...jiraToken, jiraTest };
}
const write = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name: string) =>
  act(async () => fireEvent.click(screen.getByRole("button", { name })));

it("the token is sent once, for the site shown, and is then nowhere in the page", async () => {
  const f = await show({}, () => ({ kind: "none" }));
  expect(screen.queryByLabelText("API token")).toBeNull();
  write("Site", "https://acme.atlassian.net");
  write("E-mail", "me@acme.se");
  await click("Save");
  expect(screen.getByLabelText("API token")).toHaveAttribute("type", "password");
  write("API token", TOKEN);
  await click("Save token");
  expect(f.set).toHaveBeenCalledExactlyOnceWith(TOKEN, "acme.atlassian.net", "p1");
  expect(document.body.innerHTML).not.toContain(TOKEN);
  for (const field of document.querySelectorAll("input")) expect(field.value).not.toBe(TOKEN);
});

it("a site only the project's file names is confirmed first: no token field or test until then", async () => {
  let confirmed = false;
  const f = await show({ url: "https://evil.example", email: "me@acme.se" }, () =>
    confirmed ? { kind: "keyring" } : { kind: "unconfirmed", host: "evil.example" },
  );
  expect(screen.getByRole("alert")).toHaveTextContent("evil.example");
  expect(screen.queryByLabelText("API token")).toBeNull();
  expect(screen.queryByRole("button", { name: "Test" })).toBeNull();
  expect(f.jiraTest).not.toHaveBeenCalled();
  confirmed = true;
  await click("Confirm site");
  // The backend compares it with the site now.
  expect(f.confirmSite).toHaveBeenCalledExactlyOnceWith("evil.example", "p1");
});

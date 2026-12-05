// Settings › Project › Jira in steps (TASK-000113, DEC-000051): 1 site and e-mail → 2 API token → 3 Test connection
// → 4 what to show. Moved here from SettingsView.test.tsx with the section: the token (T-M11-01, AC-M11-01..03), its
// site (T-INV-42, WA-42), the site from the project's file (J4, T-SAFE-06), the form (T-M11-06, D-147) and the own
// JQL (TASK-000004).
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { EffectiveSettings, JiraTest, TokenStatus } from "../../ipc/types";
import { createGlobalSettingsStore } from "../../state/settingsStore";
import { ATLASSIAN_TOKEN_URL, builtJql, JiraSection } from "./JiraSection";
import type { SettingsViewServices } from "./SettingsView";
import type { WidgetPatch } from "./widgetScope";

type Jira = EffectiveSettings["jira"];

const SAVED: Jira = {
  url: "https://acme.atlassian.net",
  email: "me@acme.se",
  statusCategories: ["To Do", "In Progress"],
  projects: [],
  refreshMinutes: 5,
};

const TOKEN = "secret-token-canary";

/** The Jira section of project p1 over `jira`; its saves change the settings shown unless `applies` is false. */
function renderJira(
  over: {
    jira?: Partial<Jira>;
    status?: TokenStatus | ((call: number) => TokenStatus);
    set?: (t: string, h: string, p: string) => Promise<TokenStatus>;
    remove?: (p: string) => Promise<TokenStatus>;
    confirmSite?: (h: string, p: string) => Promise<TokenStatus>;
    jiraTest?: ((p: string) => Promise<JiraTest>) | null;
    openUrl?: (url: string) => Promise<void>;
    tokens?: boolean;
    applies?: boolean;
  } = {},
) {
  let jira: Jira = { ...SAVED, ...over.jira };
  let show: ((j: Jira) => void) | null = null;
  let calls = 0;
  const status = vi.fn(async (_p: string) => {
    calls++;
    const s = over.status ?? { kind: "none" };
    return typeof s === "function" ? s(calls) : s;
  });
  const set = vi.fn(over.set ?? (async () => ({ kind: "keyring" }) as const));
  const remove = vi.fn(over.remove ?? (async () => ({ kind: "none" }) as const));
  const confirmSite = vi.fn(over.confirmSite ?? (async () => ({ kind: "none" }) as const));
  const jiraTest =
    over.jiraTest === null
      ? undefined
      : vi.fn(
          over.jiraTest ?? (async () => ({ kind: "ok", displayName: "Ada Lovelace" }) as const),
        );
  const save = vi.fn(async (patch: WidgetPatch[]) => {
    if (over.applies !== false) {
      const next = { ...jira };
      for (const p of patch) {
        if (p.key === "jira.url") next.url = p.value as string | null;
        if (p.key === "jira.email") next.email = p.value as string | null;
        if (p.key === "jira.statusCategories") next.statusCategories = p.value as string[];
        if (p.key === "jira.projects") next.projects = p.value as string[];
        if (p.key === "jira.jql") next.jql = p.value as string | null;
      }
      jira = next;
      act(() => show?.(next));
    }
    return { kind: "saved" } as const;
  });
  const services = {
    store: createGlobalSettingsStore(),
    write: vi.fn(),
    jiraTest,
    openUrl: over.openUrl,
    jiraToken: over.tokens === false ? undefined : { status, set, remove, confirmSite },
  } as SettingsViewServices;
  function Harness() {
    const [shown, setShown] = useState(jira);
    show = setShown;
    return (
      <JiraSection
        services={services}
        projectId="p1"
        scope={{ settings: { jira: shown } as EffectiveSettings, projectName: "p1", save }}
      />
    );
  }
  render(<Harness />);
  const step = (name: RegExp) => screen.getByRole("group", { name });
  const patches = () => save.mock.calls.map((c) => c[0]);
  return { status, set, remove, confirmSite, jiraTest, save, step, patches };
}

const SITE = /^Step 1: Site and e-mail$/;
const TOKEN_STEP = /^Step 2: API token$/;
const TEST = /^Step 3: Test connection$/;
const SHOW = /^Step 4: What to show$/;

/** Whether the step is the current one (open, with its controls). */
const isCurrent = (group: HTMLElement) =>
  group.closest("li")!.getAttribute("aria-current") === "step";

describe("Jira in steps (TASK-000113)", () => {
  it("builtJql mirrors the backend's query", () => {
    expect(builtJql(["To Do", "In Progress"], ["ABC"])).toBe(
      'assignee = currentUser() AND statusCategory in ("To Do", "In Progress") AND project in ("ABC") ORDER BY updated DESC',
    );
    expect(builtJql([], [])).toBe("assignee = currentUser() ORDER BY updated DESC");
  });

  it("a first set-up: site and e-mail, Save; the token (made at id.atlassian.com), tested at once; then what to show", async () => {
    const openUrl = vi.fn(async () => undefined);
    const t = renderJira({ jira: { url: null, email: null }, openUrl });
    await waitFor(() => expect(t.status).toHaveBeenCalledWith("p1"));
    // Only step 1 has controls; the others say what they wait for.
    expect(isCurrent(t.step(SITE))).toBe(true);
    expect(t.step(TOKEN_STEP)).toHaveTextContent("After the site and e-mail.");
    expect(within(t.step(TOKEN_STEP)).queryByRole("textbox")).toBeNull();
    expect(screen.queryByLabelText("New API token")).toBeNull();
    expect(screen.queryByRole("button", { name: "Test connection" })).toBeNull();
    expect(t.step(SHOW)).toHaveTextContent("After the site, e-mail and API token.");
    expect(screen.queryByRole("group", { name: "Status categories" })).toBeNull();
    // Placeholders are examples, not values.
    const site = within(t.step(SITE)).getByLabelText("Site");
    expect(site).toHaveValue("");
    expect(site.getAttribute("placeholder")).toMatch(/^e\.g\. /);
    expect(within(t.step(SITE)).getByLabelText("E-mail").getAttribute("placeholder")).toMatch(
      /^e\.g\. /,
    );

    fireEvent.change(site, { target: { value: "https://acme.atlassian.net" } });
    fireEvent.change(within(t.step(SITE)).getByLabelText("E-mail"), {
      target: { value: "me@acme.se" },
    });
    await act(async () =>
      fireEvent.click(within(t.step(SITE)).getByRole("button", { name: "Save" })),
    );
    expect(t.patches()).toEqual([
      [
        { key: "jira.url", value: "https://acme.atlassian.net" },
        { key: "jira.email", value: "me@acme.se" },
      ],
    ]);
    // Step 1 is one line now; step 2 is open, for the saved site.
    await waitFor(() => expect(isCurrent(t.step(TOKEN_STEP))).toBe(true));
    expect(t.step(SITE)).toHaveTextContent("acme.atlassian.net · me@acme.se");
    expect(
      within(t.step(SITE)).getByRole("button", { name: "Change: Site and e-mail" }),
    ).toBeDisabled();
    expect(t.step(TOKEN_STEP)).toHaveTextContent("not set (for acme.atlassian.net)");
    // No token yet: nothing was tested.
    expect(t.jiraTest).not.toHaveBeenCalled();
    fireEvent.click(within(t.step(TOKEN_STEP)).getByRole("button", { name: "id.atlassian.com" }));
    expect(openUrl).toHaveBeenCalledWith(ATLASSIAN_TOKEN_URL);

    const field = within(t.step(TOKEN_STEP)).getByLabelText("New API token") as HTMLInputElement;
    expect(field.type).toBe("password");
    fireEvent.change(field, { target: { value: TOKEN } });
    await act(async () =>
      fireEvent.click(within(t.step(TOKEN_STEP)).getByRole("button", { name: "Save token" })),
    );
    // Sent once, with the host shown (the backend refuses when the site is another one now, J4).
    expect(t.set).toHaveBeenCalledTimes(1);
    expect(t.set).toHaveBeenCalledWith(TOKEN, "acme.atlassian.net", "p1");
    // Tested at once; step 3 says who Jira took the account for, step 4 opens (a first set-up).
    await waitFor(() => expect(t.step(TEST)).toHaveTextContent("Connected as Ada Lovelace."));
    expect(t.jiraTest).toHaveBeenCalledWith("p1");
    expect(t.step(TOKEN_STEP)).toHaveTextContent("stored in the system's credential store");
    expect(isCurrent(t.step(SHOW))).toBe(true);
    const categories = within(t.step(SHOW)).getByRole("group", { name: "Status categories" });
    expect(within(categories).getByRole("checkbox", { name: "To Do" })).toBeChecked();
    expect(
      within(t.step(SHOW))
        .getByLabelText(/Projects/)
        .getAttribute("placeholder"),
    ).toBe("e.g. ABC, DEF");
    fireEvent.click(within(t.step(SHOW)).getByRole("button", { name: "Close" }));
    expect(t.step(SHOW)).toHaveTextContent("To Do, In Progress · all projects");
    expect(screen.queryByRole("textbox")).toBeNull();
    // The token is never shown.
    expect(document.body.innerHTML).not.toContain(TOKEN);
  });

  it("set up already: every step one line; Change opens one step and only that one", async () => {
    const t = renderJira({ status: { kind: "keyring" } });
    await waitFor(() =>
      expect(t.step(TOKEN_STEP)).toHaveTextContent(
        "stored in the system's credential store (for acme.atlassian.net)",
      ),
    );
    // Not tested on opening: nothing is sent without a click.
    expect(t.jiraTest).not.toHaveBeenCalled();
    expect(t.step(TEST)).toHaveTextContent("Not tested yet.");
    for (const s of [SITE, TOKEN_STEP, TEST, SHOW]) expect(isCurrent(t.step(s))).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Change: API token" }));
    expect(isCurrent(t.step(TOKEN_STEP))).toBe(true);
    expect(screen.getByRole("button", { name: "Change: Site and e-mail" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Change: What to show" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Test connection" })).toBeDisabled();
    fireEvent.click(within(t.step(TOKEN_STEP)).getByRole("button", { name: "Cancel" }));
    expect(isCurrent(t.step(TOKEN_STEP))).toBe(false);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Test connection" })));
    expect(t.step(TEST)).toHaveTextContent("Connected as Ada Lovelace.");
    expect(within(t.step(TEST)).getByRole("button", { name: "Test again" })).toBeEnabled();
  });

  it("a changed site asks for its own token (the token is kept per site)", async () => {
    const t = renderJira({
      // The second site has no token.
      status: (call) => (call === 1 ? { kind: "keyring" } : { kind: "none" }),
    });
    await waitFor(() => expect(t.step(TOKEN_STEP)).toHaveTextContent("stored"));
    fireEvent.click(screen.getByRole("button", { name: "Change: Site and e-mail" }));
    fireEvent.change(within(t.step(SITE)).getByLabelText("Site"), {
      target: { value: "https://other.atlassian.net " },
    });
    // While the site is open the token step offers nothing.
    expect(screen.queryByLabelText("New API token")).toBeNull();
    await act(async () =>
      fireEvent.click(within(t.step(SITE)).getByRole("button", { name: "Save" })),
    );
    expect(t.patches().at(-1)).toEqual([
      { key: "jira.url", value: "https://other.atlassian.net" },
      { key: "jira.email", value: "me@acme.se" },
    ]);
    await waitFor(() => expect(isCurrent(t.step(TOKEN_STEP))).toBe(true));
    expect(t.status).toHaveBeenCalledTimes(2);
    expect(t.step(TOKEN_STEP)).toHaveTextContent("not set (for other.atlassian.net)");
    expect(t.step(TOKEN_STEP)).toHaveTextContent("Kept for other.atlassian.net only.");
    expect(t.jiraTest).not.toHaveBeenCalled();
  });

  it("a removed token: the token step is open again and says so", async () => {
    const t = renderJira({ status: { kind: "keyring" } });
    await waitFor(() => expect(t.step(TOKEN_STEP)).toHaveTextContent("stored"));
    fireEvent.click(screen.getByRole("button", { name: "Change: API token" }));
    await act(async () =>
      fireEvent.click(within(t.step(TOKEN_STEP)).getByRole("button", { name: "Remove token" })),
    );
    expect(t.remove).toHaveBeenCalledWith("p1");
    expect(isCurrent(t.step(TOKEN_STEP))).toBe(true);
    expect(t.step(TOKEN_STEP)).toHaveTextContent("Token removed.");
    expect(t.step(TOKEN_STEP)).toHaveTextContent("not set (for acme.atlassian.net)");
    // Nothing to remove now, nothing to cancel: the step is the current one.
    expect(within(t.step(TOKEN_STEP)).queryByRole("button", { name: "Remove token" })).toBeNull();
    expect(within(t.step(TOKEN_STEP)).queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(t.step(TEST)).toHaveTextContent("After the API token.");
  });

  it("the environment's token is named; it can be replaced by a stored one", async () => {
    const t = renderJira({ status: { kind: "env" } });
    await waitFor(() => expect(t.step(TOKEN_STEP)).toHaveTextContent("KODARE_JIRA_TOKEN"));
    fireEvent.click(screen.getByRole("button", { name: "Change: API token" }));
    expect(within(t.step(TOKEN_STEP)).getByLabelText("New API token")).toBeInTheDocument();
    expect(within(t.step(TOKEN_STEP)).queryByRole("button", { name: "Remove token" })).toBeNull();
  });

  it("a failed test is the open step, with Jira's reason and what to check; the other steps can be changed", async () => {
    const t = renderJira({
      jiraTest: async () => ({
        kind: "failed",
        error: { kind: "unauthorized" },
        message: "Jira did not accept the e-mail and API token (401)",
      }),
    });
    await waitFor(() => expect(isCurrent(t.step(TOKEN_STEP))).toBe(true));
    fireEvent.change(within(t.step(TOKEN_STEP)).getByLabelText("New API token"), {
      target: { value: TOKEN },
    });
    await act(async () =>
      fireEvent.click(within(t.step(TOKEN_STEP)).getByRole("button", { name: "Save token" })),
    );
    await waitFor(() => expect(isCurrent(t.step(TEST))).toBe(true));
    expect(within(t.step(TEST)).getByRole("alert")).toHaveTextContent(
      "Jira did not accept the e-mail and API token (401)",
    );
    expect(t.step(TEST)).toHaveTextContent("Check the e-mail and the API token above");
    expect(screen.getByRole("button", { name: "Change: Site and e-mail" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Change: API token" })).toBeEnabled();
    // The filter can still be changed (a refused JQL is fixed there).
    expect(screen.getByRole("button", { name: "Change: What to show" })).toBeEnabled();
    await act(async () =>
      fireEvent.click(within(t.step(TEST)).getByRole("button", { name: "Test again" })),
    );
    expect(t.jiraTest).toHaveBeenCalledTimes(2);
    expect(document.body.innerHTML).not.toContain(TOKEN);
  });

  it("a refused token stays in the field and is not tested", async () => {
    const t = renderJira({
      set: async () => {
        throw { kind: "changed", message: "The Jira site is now x, not y" };
      },
    });
    await waitFor(() => expect(isCurrent(t.step(TOKEN_STEP))).toBe(true));
    const field = within(t.step(TOKEN_STEP)).getByLabelText("New API token") as HTMLInputElement;
    fireEvent.change(field, { target: { value: TOKEN } });
    await act(async () =>
      fireEvent.click(within(t.step(TOKEN_STEP)).getByRole("button", { name: "Save token" })),
    );
    expect(t.set).toHaveBeenCalledTimes(1);
    expect(field.value).toBe(TOKEN);
    expect(within(t.step(TOKEN_STEP)).getByRole("alert")).toHaveTextContent(
      "The Jira site is now x",
    );
    expect(t.jiraTest).not.toHaveBeenCalled();
  });

  it("Test connection names a refused site as refused, with the reader's reason (F-M11-R-08)", async () => {
    const reason =
      "/home/u/.config/kodare/settings.json: jira.url must be an https:// address; using the default.";
    const t = renderJira({
      status: { kind: "keyring" },
      jiraTest: async () => ({
        kind: "notConfigured",
        missing: ["the API token"],
        refused: [{ key: "jira.url", reason }],
      }),
    });
    await waitFor(() => expect(t.step(TOKEN_STEP)).toHaveTextContent("stored"));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Test connection" })));
    await waitFor(() =>
      expect(t.step(TEST)).toHaveTextContent(
        `Not set up: the site was refused (${reason.slice(0, -1)}); the API token is missing.`,
      ),
    );
    expect(t.step(TEST)).not.toHaveTextContent("the site is missing");
  });

  it("a site only the project's file names is confirmed first: no token field or test until then (J4)", async () => {
    let confirmed = false;
    const t = renderJira({
      jira: { url: "https://evil.example" },
      status: () =>
        confirmed ? { kind: "keyring" } : { kind: "unconfirmed", host: "evil.example" },
      confirmSite: async () => {
        confirmed = true;
        return { kind: "keyring" };
      },
    });
    const alert = await within(t.step(SITE)).findByRole("alert");
    expect(alert).toHaveTextContent("Site from this project's file: evil.example");
    expect(isCurrent(t.step(SITE))).toBe(true);
    expect(screen.queryByLabelText("New API token")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save token" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Test connection" })).toBeNull();
    await act(async () =>
      fireEvent.click(within(t.step(SITE)).getByRole("button", { name: "Confirm site" })),
    );
    // The host the user saw is what is confirmed (the backend compares it with the site now).
    expect(t.confirmSite).toHaveBeenCalledWith("evil.example", "p1");
    expect(screen.queryByRole("button", { name: "Confirm site" })).toBeNull();
    // Confirmed with a token for that site: tested at once.
    await waitFor(() => expect(t.step(TEST)).toHaveTextContent("Connected as Ada Lovelace."));
  });

  it("the site and the project keys are written only when changed (D-147)", async () => {
    // The effective values shown: a site and keys that come from the global settings.
    const t = renderJira({
      jira: { url: "https://global.atlassian.net", email: null, projects: ["GLB"] },
      status: { kind: "keyring" },
    });
    await waitFor(() => expect(isCurrent(t.step(SITE))).toBe(true));
    expect(within(t.step(SITE)).getByLabelText("Site")).toHaveValue("https://global.atlassian.net");
    fireEvent.change(within(t.step(SITE)).getByLabelText("E-mail"), {
      target: { value: "me@acme.se" },
    });
    await act(async () =>
      fireEvent.click(within(t.step(SITE)).getByRole("button", { name: "Save" })),
    );
    expect(t.patches().at(-1)).toEqual([{ key: "jira.email", value: "me@acme.se" }]);
    await waitFor(() => expect(t.step(TEST)).toHaveTextContent("Connected as Ada Lovelace."));
    // A first set-up: what to show opens.
    expect(isCurrent(t.step(SHOW))).toBe(true);
    fireEvent.click(within(t.step(SHOW)).getByRole("checkbox", { name: "Done" }));
    await act(async () =>
      fireEvent.click(within(t.step(SHOW)).getByRole("button", { name: "Save" })),
    );
    expect(t.patches().at(-1)).toEqual([
      { key: "jira.statusCategories", value: ["To Do", "In Progress", "Done"] },
    ]);
    expect(t.step(SHOW)).toHaveTextContent("To Do, In Progress, Done · projects GLB");
    fireEvent.click(screen.getByRole("button", { name: "Change: What to show" }));
    fireEvent.change(within(t.step(SHOW)).getByLabelText(/Projects/), {
      target: { value: "glb, abc" },
    });
    await act(async () =>
      fireEvent.click(within(t.step(SHOW)).getByRole("button", { name: "Save" })),
    );
    expect(t.patches().at(-1)).toEqual([
      { key: "jira.statusCategories", value: ["To Do", "In Progress", "Done"] },
      { key: "jira.projects", value: ["GLB", "ABC"] },
    ]);
  });

  it("an own JQL: the built query is the placeholder; typed, it turns the filters off and is saved alone", async () => {
    const t = renderJira({
      jira: { statusCategories: ["To Do"], projects: ["ABC"] },
      tokens: false,
      jiraTest: null,
    });
    fireEvent.click(screen.getByRole("button", { name: "Change: What to show" }));
    const form = screen.getByRole("form", { name: "Jira issues shown" });
    const field = within(form).getByLabelText("Own search (JQL)");
    expect(field).toHaveAttribute(
      "placeholder",
      'Empty: assignee = currentUser() AND statusCategory in ("To Do") AND project in ("ABC") ORDER BY updated DESC',
    );
    expect(within(form).getByRole("group", { name: "Status categories" })).not.toBeDisabled();
    fireEvent.change(field, { target: { value: "sprint in openSprints()\nAND type = Bug" } });
    // One line: a pasted line break becomes a space.
    expect(field).toHaveValue("sprint in openSprints() AND type = Bug");
    expect(within(form).getByRole("group", { name: "Status categories" })).toBeDisabled();
    expect(within(form).getByLabelText("Projects (keys, none for all)")).toBeDisabled();
    await act(async () => fireEvent.click(within(form).getByRole("button", { name: "Save" })));
    const patch = t.patches().at(-1)!;
    expect(patch).toContainEqual({
      key: "jira.jql",
      value: "sprint in openSprints() AND type = Bug",
    });
    expect(patch.map((p) => p.key)).not.toContain("jira.projects");
    expect(t.step(/^Step 2: What to show$/)).toHaveTextContent(
      "Own search: sprint in openSprints() AND type = Bug",
    );
  });

  it("emptying a saved JQL removes it (null), the built query again", async () => {
    const t = renderJira({ jira: { jql: "filter = 10001" }, tokens: false, jiraTest: null });
    fireEvent.click(screen.getByRole("button", { name: "Change: What to show" }));
    const field = screen.getByLabelText("Own search (JQL)");
    expect(field).toHaveValue("filter = 10001");
    fireEvent.change(field, { target: { value: "  " } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save" })));
    expect(t.patches().at(-1)).toContainEqual({ key: "jira.jql", value: null });
  });
});

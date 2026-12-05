// Settings › Project › Widgets › Jira (REQ-SET-01, REQ-CRED-01..03, D-111): the project's Jira site, e-mail and
// filter, and the API token of that site (write-only).
//
// TASK-000113 (DEC-000051, settings-review-2 §4.6): the set-up is four steps in order — 1 the site and e-mail (Save),
// 2 the API token (made at id.atlassian.com), 3 the connection test, 4 what to show (status categories, project keys
// or an own JQL). Only the current step has controls; a done step is one line with Change; a step not reached yet
// says what it waits for. A site only the project's own file names is confirmed in step 1 before anything else (J4).
// The token is written once and never read back or shown (REQ-CRED-01).
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Note } from "./GeneralSettings";
import { DialogButton } from "../common/DialogCard";
import { toIpcError } from "../../ipc/errors";
import type { JiraTest, TokenStatus } from "../../ipc/types";
import { visible } from "../../widgets/git/visible";
import { notSetUpText } from "../../widgets/jira/setup";
import { useStatusNote } from "./statusNote";
import type { WidgetScope } from "./widgetScope";
import type { SettingsViewServices } from "./SettingsView";

const TOKEN_TEXT: Record<TokenStatus["kind"], string> = {
  keyring: "stored in the system's credential store",
  env: "from the KODARE_JIRA_TOKEN environment variable (not stored)",
  none: "not set",
  unavailable: "the credential store is not available",
  unconfirmed: "not used until the site is confirmed",
};

/** The host of a Jira site address as the backend keys tokens by it ("" when there is none). */
export function siteHost(url: string | null): string {
  if (!url) return "";
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

/** Where an Atlassian account makes API tokens (the token step's link, WA-42). */
export const ATLASSIAN_TOKEN_URL = "https://id.atlassian.com/manage-profile/security/api-tokens";

const CATEGORIES = ["To Do", "In Progress", "Done"] as const;

interface JiraForm {
  url: string;
  email: string;
  categories: string[];
  projects: string;
  /** The project's own JQL (TASK-000004); "" uses the built query. */
  jql: string;
}

/** The longest `jira.jql` the backend accepts (`JQL_MAX`). */
const JQL_MAX = 2000;

/** The query Kodare builds from the filters (`Client::jql` in jira.rs), shown in the JQL field's placeholder. */
export function builtJql(categories: readonly string[], projects: readonly string[]): string {
  const quote = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  let jql = "assignee = currentUser()";
  if (categories.length > 0) jql += ` AND statusCategory in (${categories.map(quote).join(", ")})`;
  if (projects.length > 0) jql += ` AND project in (${projects.map(quote).join(", ")})`;
  return `${jql} ORDER BY updated DESC`;
}

/** The project keys typed in the field: upper case, split at commas and spaces. */
const keysOf = (text: string): string[] =>
  text
    .split(/[\s,]+/)
    .map((p) => p.trim().toUpperCase())
    .filter(Boolean);

type StepId = "site" | "token" | "test" | "filter";

/** The connection test's outcome, for the site, e-mail and token it was run with (`key`). */
interface TestState {
  key: string;
  kind: "running" | "ok" | "failed";
  text: string;
  /** What to do about a failure, when the answer says. */
  hint?: string;
}

function testOutcome(r: JiraTest): Omit<TestState, "key"> {
  if (r.kind === "ok") return { kind: "ok", text: `Connected as ${visible(r.displayName)}.` };
  if (r.kind === "notConfigured")
    return { kind: "failed", text: `Not set up: ${visible(notSetUpText(r))}.` };
  if (r.kind === "unconfirmed")
    return { kind: "failed", text: `Confirm the site ${visible(r.host)} first.` };
  const hint =
    r.error.kind === "unauthorized"
      ? "Check the e-mail and the API token above: Change, then test again."
      : r.error.kind === "offline"
        ? "Check the site's address and the network."
        : undefined;
  return { kind: "failed", text: r.message, hint };
}

type StepNote = { step: StepId; ok: boolean; text: string };

/** Jira (REQ-SET-01, REQ-CRED-01..03, D-111) in steps (TASK-000113). The site and e-mail are written in the project's
 * file with the preserving write; the site and project keys only when changed, so a global value is never copied into
 * the project (D-147). The token is kept per host: a changed site asks for its own (T-INV-42, WA-42); `set` takes the
 * host the user saw (refused when the site is another one now, J4). After a set-up step the connection is tested at
 * once; a first set-up then opens "What to show". */
export function JiraSection({
  services,
  scope,
  projectId,
}: {
  services: SettingsViewServices;
  scope: WidgetScope;
  projectId: string;
}) {
  const jira = scope.settings?.jira;
  const site = jira?.url ?? null;
  const host = siteHost(site);
  const email = jira?.email?.trim() ?? "";
  const tokens = services.jiraToken;
  const jiraTest = services.jiraTest;

  // The token's status, for the site it was asked for: asked again when the site changes (the token is per site).
  const [token, setToken] = useState<{ site: string | null; status: TokenStatus } | null>(null);
  useEffect(() => {
    if (!tokens) return;
    let live = true;
    tokens.status(projectId).then(
      (s) => live && setToken({ site, status: s }),
      (e: unknown) =>
        live && setToken({ site, status: { kind: "unavailable", reason: toIpcError(e).message } }),
    );
    return () => {
      live = false;
    };
  }, [tokens, projectId, site]);
  const status = token !== null && token.site === site ? token.status : null;
  const loading = tokens !== undefined && status === null;
  const unconfirmed = status?.kind === "unconfirmed" ? status.host : null;

  const [form, setForm] = useState<JiraForm | null>(null);
  const [draft, setDraft] = useState("");
  const [note, setNote] = useStatusNote<StepNote>();
  // A step opened again with Change (null: none; the current step is then the first one not done).
  const [editing, setEditing] = useState<StepId | null>(null);
  const [test, setTest] = useState<TestState | null>(null);
  // A set-up step was just done: test the connection once the token's status for the saved site is known.
  const [testPending, setTestPending] = useState(false);
  // A first set-up (the section opened without a site, e-mail or token) ends with "What to show" open.
  const [guided, setGuided] = useState<boolean | null>(null);
  const [filterOpen, setFilterOpen] = useState(true);

  const current: JiraForm = form ?? {
    url: jira?.url ?? "",
    email: jira?.email ?? "",
    categories: jira?.statusCategories ?? ["To Do", "In Progress"],
    projects: (jira?.projects ?? []).join(", "),
    jql: jira?.jql ?? "",
  };
  const ownJql = current.jql.trim() !== "";

  const siteDone = host !== "" && email !== "" && unconfirmed === null;
  const tokenOk = !tokens || status?.kind === "keyring" || status?.kind === "env";
  const tokenDone = siteDone && !loading && tokenOk;
  // A test result holds for the site, e-mail and token it was run with.
  const testKey = `${site ?? ""}|${email}|${status?.kind ?? ""}`;
  const shownTest = test !== null && test.key === testKey ? test : null;
  const testBlocks = shownTest !== null && shownTest.kind !== "ok";

  useEffect(() => {
    if (guided === null && scope.settings && !loading) setGuided(!tokenDone);
  }, [guided, scope.settings, loading, tokenDone]);

  const runTest = useCallback(() => {
    if (!jiraTest) return;
    const key = testKey;
    setTest({ key, kind: "running", text: "Testing the connection…" });
    jiraTest(projectId).then(
      (r) => setTest({ key, ...testOutcome(r) }),
      (e: unknown) => setTest({ key, kind: "failed", text: toIpcError(e).message }),
    );
  }, [jiraTest, projectId, testKey]);

  useEffect(() => {
    if (!testPending || loading) return;
    setTestPending(false);
    if (tokenDone) runTest();
  }, [testPending, loading, tokenDone, runTest]);

  let step: StepId | null = editing;
  if (step === null) {
    if (!siteDone) step = "site";
    else if (!tokenOk && !loading) step = "token";
    else if (jiraTest && testBlocks) step = "test";
    else if (tokenDone && guided && filterOpen) step = "filter";
  }
  // Change is offered on a done step while no other step is open, and beside a failed test (it may need a change).
  const canChange = step === null || (step === "test" && shownTest?.kind === "failed");

  const set = (patch: Partial<JiraForm>) => {
    setForm({ ...current, ...patch });
    setNote(null);
  };
  const open = (id: StepId) => {
    setForm(null);
    setDraft("");
    setNote(null);
    setEditing(id);
  };
  const close = () => {
    setForm(null);
    setDraft("");
    setEditing(null);
    // Closing "What to show" ends a first set-up's guidance; cancelling another step does not.
    if (step === "filter") setFilterOpen(false);
  };
  const failed = (at: StepId) => (e: unknown) =>
    setNote({ step: at, ok: false, text: toIpcError(e).message });

  const saveSite = async () => {
    // The site is written only when the user changed it, so Save never copies a global site into the project's
    // files (into the shared config.json, D-147).
    const url = current.url.trim() || null;
    const urlChanged = url !== (jira?.url?.trim() || null);
    const saved = await scope.save([
      ...(urlChanged ? [{ key: "jira.url" as const, value: url }] : []),
      { key: "jira.email", value: current.email.trim() || null },
    ]);
    if (saved.kind === "failed") {
      setNote({ step: "site", ok: false, text: saved.message });
      return;
    }
    setForm(null);
    setEditing(null);
    setNote({ step: "site", ok: true, text: "Saved." });
    setTestPending(true);
  };

  const saveFilter = async () => {
    const projects = keysOf(current.projects);
    const projectsChanged = projects.join(",") !== (jira?.projects ?? []).join(",");
    // The JQL: written when changed; emptied, it is removed (the built query again).
    const jql = current.jql.trim() || null;
    const jqlChanged = jql !== (jira?.jql?.trim() || null);
    const saved = await scope.save([
      { key: "jira.statusCategories", value: current.categories },
      ...(projectsChanged ? [{ key: "jira.projects" as const, value: projects }] : []),
      ...(jqlChanged ? [{ key: "jira.jql" as const, value: jql }] : []),
    ]);
    if (saved.kind === "failed") {
      setNote({ step: "filter", ok: false, text: saved.message });
      return;
    }
    close();
    setNote({ step: "filter", ok: true, text: "Saved." });
  };

  const tokenAct = (
    run: () => Promise<TokenStatus>,
    done: string,
    after?: (s: TokenStatus) => void,
  ) => {
    setNote(null);
    run().then((s) => {
      setToken({ site, status: s });
      setNote({ step: "token", ok: true, text: done });
      after?.(s);
    }, failed("token"));
  };

  const tokenText =
    status === null
      ? "…"
      : status.kind === "unavailable"
        ? `${TOKEN_TEXT.unavailable}: ${status.reason}`
        : (status.kind === "keyring" || status.kind === "none") && host !== ""
          ? `${TOKEN_TEXT[status.kind]} (for ${visible(host)})`
          : TOKEN_TEXT[status.kind];

  const noteFor = (at: StepId) =>
    note?.step === at && (
      <span
        className={`settings__status${note.ok ? "" : " settings__status--error"}`}
        role={note.ok ? "status" : "alert"}
      >
        {note.text}
      </span>
    );

  const tokenLink = services.openUrl ? (
    <button
      type="button"
      className="settings__link"
      onClick={() =>
        void services.openUrl?.(ATLASSIAN_TOKEN_URL).catch((e: unknown) =>
          setNote({
            step: "token",
            ok: false,
            text: `Could not open ${ATLASSIAN_TOKEN_URL}: ${toIpcError(e).message}`,
          }),
        )
      }
    >
      id.atlassian.com
    </button>
  ) : (
    "id.atlassian.com"
  );

  const categories = jira?.statusCategories ?? ["To Do", "In Progress"];
  const keys = jira?.projects ?? [];
  const filterSummary = jira?.jql?.trim()
    ? `Own search: ${visible(jira.jql.trim())}`
    : `${categories.length > 0 ? categories.join(", ") : "Any status"} · ${
        keys.length > 0 ? `projects ${keys.join(", ")}` : "all projects"
      }`;

  const stateOf = (id: StepId, done: boolean): StepState =>
    id === step ? "current" : done ? "done" : "locked";

  const steps: ReactNode[] = [];
  const number = () => steps.length + 1;

  steps.push(
    <Step
      key="site"
      n={number()}
      title="Site and e-mail"
      state={stateOf("site", siteDone)}
      summary={`${visible(host)} · ${visible(email)}`}
      change={canChange ? () => open("site") : undefined}
      note={noteFor("site")}
    >
      {/* A site only the project's file names (J4): confirmed here before it is used. */}
      {tokens && unconfirmed !== null && (
        <div className="settings__row settings__row--attention" role="group" aria-label="Jira site">
          <span className="settings__label" role="alert">
            <span>
              Site from this project&apos;s file: <code>{visible(unconfirmed)}</code>
            </span>
            <span className="settings__hint">
              Not used until you confirm it: no connection, no token.
            </span>
          </span>
          <span className="settings__control">
            <DialogButton
              kind="success"
              onClick={() =>
                tokenAct(
                  () => tokens.confirmSite(unconfirmed, projectId),
                  "Site confirmed.",
                  () => setTestPending(true),
                )
              }
            >
              Confirm site
            </DialogButton>
          </span>
        </div>
      )}
      <form
        className="settings__form"
        aria-label="Jira site and e-mail"
        onSubmit={(e) => {
          e.preventDefault();
          void saveSite();
        }}
      >
        <p className="settings__note">
          Your Jira Cloud site and the e-mail of your Atlassian account.
        </p>
        <label>
          Site{" "}
          <input
            type="url"
            placeholder="e.g. https://your-site.atlassian.net"
            value={current.url}
            onChange={(e) => set({ url: e.target.value })}
          />
        </label>
        <label>
          E-mail{" "}
          <input
            type="email"
            placeholder="e.g. name@example.com"
            value={current.email}
            onChange={(e) => set({ email: e.target.value })}
          />
        </label>
        <div className="settings__actions">
          <button type="submit" disabled={form === null}>
            Save
          </button>
          {editing === "site" && (
            <button type="button" onClick={close}>
              Cancel
            </button>
          )}
          {noteFor("site")}
        </div>
      </form>
    </Step>,
  );

  if (tokens)
    steps.push(
      <Step
        key="token"
        n={number()}
        title="API token"
        state={stateOf("token", tokenDone)}
        summary={tokenDone ? tokenText : loading && siteDone ? "…" : "After the site and e-mail."}
        change={canChange ? () => open("token") : undefined}
        note={noteFor("token")}
      >
        <p className="settings__note">
          Make one at {tokenLink} (Create API token) and paste it here. Kept for {visible(host)}{" "}
          only.
        </p>
        <dl className="settings__values">
          <dt>Now</dt>
          <dd>{tokenText}</dd>
        </dl>
        <form
          className="settings__actions"
          aria-label="Jira API token"
          onSubmit={(e) => {
            e.preventDefault();
            if (host === "") return;
            const value = draft;
            // The field is cleared only when the token is stored: a refused one can be corrected (WA-42).
            tokenAct(
              () => tokens.set(value, host, projectId),
              "Token saved.",
              () => {
                setDraft("");
                setEditing(null);
                setTestPending(true);
              },
            );
          }}
        >
          <label>
            New API token{" "}
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
          </label>
          <button type="submit" disabled={draft.trim() === ""}>
            Save token
          </button>
          {status?.kind === "keyring" && (
            <button
              type="button"
              onClick={() =>
                tokenAct(
                  () => tokens.remove(projectId),
                  "Token removed.",
                  () => setEditing(null),
                )
              }
            >
              Remove token
            </button>
          )}
          {editing === "token" && (
            <button type="button" onClick={close}>
              Cancel
            </button>
          )}
          {noteFor("token")}
        </form>
        <Note
          about="the API token"
          more="The token is kept for the saved site in the system's credential store (KWallet or GNOME Keyring); projects on the same site share it. A saved token is tested at once."
        >
          Kept in the system&apos;s credential store, never shown again.
        </Note>
      </Step>,
    );

  if (jiraTest)
    steps.push(
      <Step
        key="test"
        n={number()}
        title="Test connection"
        state={stateOf("test", tokenDone)}
        checked={shownTest?.kind === "ok"}
        summary={
          tokenDone
            ? (shownTest?.text ?? "Not tested yet.")
            : tokens
              ? "After the API token."
              : "After the site and e-mail."
        }
        change={step === null ? runTest : undefined}
        changeLabel={shownTest ? "Test again" : "Test connection"}
      >
        {shownTest?.kind === "running" ? (
          <p className="settings__status" role="status">
            {shownTest.text}
          </p>
        ) : (
          <>
            {shownTest && (
              <p className="settings__status settings__status--error" role="alert">
                {shownTest.text}
              </p>
            )}
            {shownTest?.hint && <p className="settings__note">{shownTest.hint}</p>}
            <div className="settings__actions">
              <button type="button" onClick={runTest}>
                Test again
              </button>
            </div>
          </>
        )}
      </Step>,
    );

  steps.push(
    <Step
      key="filter"
      n={number()}
      title="What to show"
      state={stateOf("filter", tokenDone)}
      summary={
        tokenDone
          ? filterSummary
          : tokens
            ? "After the site, e-mail and API token."
            : "After the site and e-mail."
      }
      change={canChange ? () => open("filter") : undefined}
      note={noteFor("filter")}
    >
      <form
        className="settings__form"
        aria-label="Jira issues shown"
        onSubmit={(e) => {
          e.preventDefault();
          void saveFilter();
        }}
      >
        <p className="settings__note">The issues assigned to you, or an own search.</p>
        <fieldset disabled={ownJql}>
          <legend>Status categories</legend>
          {CATEGORIES.map((c) => (
            <label key={c}>
              <input
                type="checkbox"
                checked={current.categories.includes(c)}
                onChange={(e) =>
                  set({
                    categories: e.target.checked
                      ? CATEGORIES.filter((x) => x === c || current.categories.includes(x))
                      : current.categories.filter((x) => x !== c),
                  })
                }
              />{" "}
              {c}
            </label>
          ))}
        </fieldset>
        <label>
          Projects (keys, none for all){" "}
          <input
            disabled={ownJql}
            value={current.projects}
            placeholder="e.g. ABC, DEF"
            onChange={(e) => set({ projects: e.target.value })}
          />
        </label>
        <label>
          Own search (JQL){" "}
          <textarea
            className="settings__jql"
            rows={2}
            maxLength={JQL_MAX}
            spellCheck={false}
            placeholder={`Empty: ${builtJql(current.categories, keysOf(current.projects))}`}
            value={current.jql}
            // One line: Jira's JQL needs no line breaks, and the backend refuses them.
            onChange={(e) => set({ jql: e.target.value.replace(/[\r\n]+/g, " ") })}
          />
        </label>
        {ownJql ? (
          <p className="settings__note">
            Used instead of the status categories and project keys above; empty it to use them
            again.
          </p>
        ) : (
          <Note
            about="Own search (JQL)"
            more="A Jira search for this project only — the current sprint, a team's issues, a saved filter (filter = 10001) — listed instead of the issues assigned to you. It can only search; newest first unless it has its own ORDER BY."
          >
            Optional: a Jira search instead of the issues assigned to you.
          </Note>
        )}
        <div className="settings__actions">
          <button type="submit" disabled={form === null}>
            Save
          </button>
          <button type="button" onClick={close}>
            {form === null ? "Close" : "Cancel"}
          </button>
          {noteFor("filter")}
        </div>
      </form>
    </Step>,
  );

  return (
    <div className="settings__widget-body">
      <ol className="jira-steps" aria-label="Jira set-up">
        {steps}
      </ol>
    </div>
  );
}

type StepState = "current" | "done" | "locked";

/** One step: its number and title; the current one with its controls, a done one as one line with Change (or the
 * test's own button), one not reached yet with what it waits for. */
function Step({
  n,
  title,
  state,
  checked = state === "done",
  summary,
  change,
  changeLabel = "Change",
  note,
  children,
}: {
  n: number;
  title: string;
  state: StepState;
  /** The tick instead of the number (a done step; the test only when Jira accepted the account). */
  checked?: boolean;
  summary: ReactNode;
  /** Change (or Test again): offered on a done step while no other step is open. */
  change?: () => void;
  changeLabel?: string;
  /** The step's outcome line while it is collapsed. */
  note?: ReactNode;
  children: ReactNode;
}) {
  return (
    <li
      className={`jira-step jira-step--${state}${checked ? " jira-step--checked" : ""}`}
      aria-current={state === "current" ? "step" : undefined}
    >
      <section role="group" aria-label={`Step ${n}: ${title}`}>
        <div className="jira-step__head">
          <span className="jira-step__n" aria-hidden="true">
            {checked && state !== "current" ? "✓" : n}
          </span>
          <span className="jira-step__title">{title}</span>
          {state !== "current" && <span className="jira-step__summary">{summary}</span>}
          {state === "done" && (
            <button
              type="button"
              className="jira-step__change"
              disabled={change === undefined}
              aria-label={changeLabel === "Change" ? `Change: ${title}` : undefined}
              onClick={change}
            >
              {changeLabel}
            </button>
          )}
        </div>
        {state === "current" ? <div className="jira-step__body">{children}</div> : note}
      </section>
    </li>
  );
}

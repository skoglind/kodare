// T-M7-03 — the decision view (AC-M7-03, AC-M7-04 display, AC-M7-07): every REQ-DEC-15 field, both preview kinds,
// the recommendation marked but not selected, answers with their versions and provenance (D-159), closed, invalid and
// incomplete decisions, missing context files, safe rendering of hostile text, links, and the keyboard.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DecisionDetail } from "../../../ipc/types";
import { decisionFile, detailOf, storeWith, version } from "../../../test/decisionFixtures";
import { registerRowFocus } from "../../../widgets/decisions/focusReturn";
import { DecisionView, type DecisionLinks } from "./DecisionView";

/** Every element of the page, also inside the shadow roots of the rendered decision text. */
function allElements(root: ParentNode = document): Element[] {
  const out: Element[] = [];
  for (const el of root.querySelectorAll("*")) {
    out.push(el);
    if (el.shadowRoot) out.push(...allElements(el.shadowRoot));
  }
  return out;
}

/** The text of every shadow root under `root` (decision text is rendered in them). */
const shadowText = (root: ParentNode = document): string =>
  allElements(root)
    .filter((el) => el.shadowRoot)
    .map((el) => el.shadowRoot!.textContent ?? "")
    .join("\n");

function show(detail: DecisionDetail, links: DecisionLinks = {}, extra: DecisionDetail[] = []) {
  const { store, show } = storeWith([detail, ...extra]);
  const r = render(
    <DecisionView projectId="p1" decisionId={detail.id} decisions={store} links={links} />,
  );
  return { ...r, store, show };
}

const ready = () => screen.findByRole("heading", { level: 2 });

afterEach(() => vi.restoreAllMocks());

describe("DecisionView", () => {
  it("shows a pending blocking decision: title, status, why, questions, options, recommendation, context", async () => {
    const openFile = vi.fn();
    show(detailOf(), { openFile, openHistory: vi.fn() });
    expect(await ready()).toHaveTextContent("Storage format for exported reports");
    expect(screen.getByText("Waiting for you")).toBeInTheDocument();
    expect(screen.getByText("Blocking work")).toBeInTheDocument();
    expect(screen.getByText("Data model")).toBeInTheDocument();
    expect(screen.getByText(/Raised by task T-41/)).toBeInTheDocument();
    expect(screen.getByText("T-42")).toBeInTheDocument();
    // The hierarchy: why first, then the questions, then the context.
    const headings = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
    expect(headings).toEqual([
      "Why Claude needs your answer",
      "The questions (4)",
      "Background",
      "What depends on the answer",
      "Alternatives Claude considered and dropped",
      "Files",
      "Related decisions",
    ]);
    await waitFor(() => expect(shadowText()).toContain("hard to change once files exist"));
    expect(shadowText()).toContain("Decides the exporter");
    expect(shadowText()).toContain("Keep plain text");

    // Each question: header chip, number, kind, required marker, prompt.
    const format = screen.getByRole("region", {
      name: "Which file format should exported reports use?",
    });
    expect(within(format).getByText("Format")).toBeInTheDocument();
    expect(within(format).getByText("Question 1 of 4")).toBeInTheDocument();
    expect(within(format).getByText("Choose one, or write your own")).toBeInTheDocument();
    expect(within(format).getByText("Required")).toBeInTheDocument();
    expect(within(format).getByText("You can write your own answer.")).toBeInTheDocument();
    // Recommended, but not selected (REQ-DEC-05, AC-M7-04).
    const json = within(format).getByRole("radio", { name: "JSON, recommended by Claude" });
    expect(json).toHaveAttribute("aria-checked", "false");
    expect(within(json).getByText("Recommended")).toBeInTheDocument();
    expect(within(format).getByRole("radio", { name: "CSV" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    const rec = within(format).getByRole("note", { name: "Claude's recommendation" });
    expect(rec).toHaveTextContent("Claude recommends JSON");
    expect(shadowText(rec)).toContain("Round-trips without loss");

    const targets = screen.getByRole("region", { name: "Where may reports be exported to?" });
    expect(within(targets).getByText("Choose 1–2")).toBeInTheDocument();
    expect(within(targets).getAllByRole("checkbox")).toHaveLength(3);
    const compress = screen.getByRole("region", { name: "Compress exports larger than 1 MiB?" });
    expect(within(compress).getByText("Optional")).toBeInTheDocument();
    expect(within(compress).getByText("Yes or no")).toBeInTheDocument();
    expect(
      within(compress)
        .getAllByRole("radio")
        .map((r) => r.textContent),
    ).toEqual(["Yes", "No"]);
    const naming = screen.getByRole("region", { name: "How should exported files be named?" });
    expect(
      within(naming).getByText("Free text, one line, up to 200 characters"),
    ).toBeInTheDocument();
    expect(within(naming).getByText("Example: report-{date}.json")).toBeInTheDocument();

    // Files open in Documents at the line; related decisions not in the summary say so.
    fireEvent.click(screen.getByRole("button", { name: "src/report/export.rs:12" }));
    expect(openFile).toHaveBeenCalledWith("src/report/export.rs", 12);
    fireEvent.click(screen.getByRole("button", { name: "docs/reports.md" }));
    expect(openFile).toHaveBeenLastCalledWith("docs/reports.md", null);
    expect(screen.getByText(/DEC-000009 \(not found\)/)).toBeInTheDocument();
    // Without answering the view is read-only: no answer button (the placeholder is gone, T-INV-49, WB-40).
    expect(screen.queryByRole("button", { name: "Answer…" })).toBeNull();
    expect(screen.getByRole("button", { name: "All decisions" })).toBeEnabled();
  });

  it("shows option previews of both kinds; the preview follows the arrow keys and the mouse", async () => {
    show(detailOf());
    await ready();
    const format = screen.getByRole("radiogroup", {
      name: "Which file format should exported reports use?",
    });
    // At first the recommended option's preview: code, highlighted, not run.
    const code = await screen.findByRole("group", { name: "Preview of JSON" });
    await waitFor(() => expect(code.shadowRoot?.querySelector("pre.md-code")).not.toBeNull());
    expect(code.shadowRoot!.querySelector("span[class^='tok-']")).not.toBeNull();
    expect(code.shadowRoot!.textContent).toContain('"title": "Q3"');

    const json = within(format).getByRole("radio", { name: /^JSON/ });
    const csv = within(format).getByRole("radio", { name: /^CSV/ });
    // One tab stop per question; arrows move it.
    expect(json).toHaveAttribute("tabindex", "0");
    expect(csv).toHaveAttribute("tabindex", "-1");
    json.focus();
    fireEvent.keyDown(json, { key: "ArrowDown" });
    expect(document.activeElement).toBe(csv);
    expect(csv).toHaveAttribute("tabindex", "0");
    const md = await screen.findByRole("group", { name: "Preview of CSV" });
    await waitFor(() => expect(md.shadowRoot?.querySelector("table")).not.toBeNull());
    fireEvent.keyDown(csv, { key: "ArrowDown" }); // wraps
    expect(document.activeElement).toBe(json);
    fireEvent.keyDown(json, { key: "End" });
    expect(document.activeElement).toBe(csv);
    fireEvent.keyDown(csv, { key: "Home" });
    expect(document.activeElement).toBe(json);
    fireEvent.mouseEnter(csv);
    expect(await screen.findByRole("group", { name: "Preview of CSV" })).toBeInTheDocument();

    const targets = screen.getByRole("group", { name: "Where may reports be exported to?" });
    const boxes = within(targets).getAllByRole("checkbox");
    boxes[0]!.focus();
    fireEvent.keyDown(boxes[0]!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(boxes[1]);
    fireEvent.keyDown(boxes[1]!, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(boxes[0]);
  });

  it("shows an answered, corrected decision: the active answer on the options, every version with provenance", async () => {
    const d = detailOf({
      status: "answered",
      activeVersion: 2,
      unansweredRequired: 0,
      answers: [version(1, "replaced"), version(2, "active")],
      provenance: [
        { version: 1, provenance: "external", recordedAt: null },
        { version: 2, provenance: "kodare", recordedAt: "2026-11-29T09:02:11+01:00" },
      ],
      lastEventAt: "2026-11-29T09:02:10+01:00",
    });
    show(d);
    await ready();
    expect(screen.getByText("Answered · version 2")).toBeInTheDocument();
    expect(screen.queryByText("Blocking work")).toBeNull();
    expect(screen.getByText(/Was blocking/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Correct answer…" })).toBeNull();
    // The active answer (version 2) is chosen; the recommendation stays marked.
    const json = screen.getByRole("radio", { name: "JSON, recommended by Claude, chosen" });
    expect(json).toHaveAttribute("aria-checked", "true");
    expect(within(json).getByText("Chosen")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "CSV" })).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("checkbox", { name: "Clipboard, chosen" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByRole("radio", { name: "Yes, chosen" })).toBeInTheDocument();
    expect(screen.getByLabelText("Answer")).toHaveTextContent("report-{title}-{date}");
    expect(screen.getAllByText("Clipboard only for small reports.").length).toBeGreaterThan(0);

    // Versions: the active one first, the earlier one "Replaced", with time, reason and provenance.
    const versions = screen.getByRole("list", { name: "Answer versions" });
    const items = within(versions).getAllByRole("listitem");
    expect(items.map((i) => i.getAttribute("aria-label"))).toEqual([
      "Version 2, Current answer",
      "Version 1, Replaced",
    ]);
    expect(within(items[0]!).getByText("Answered in Kodare")).toBeInTheDocument();
    expect(within(items[0]!).getByText("Reason for the correction")).toBeInTheDocument();
    await waitFor(() =>
      expect(shadowText(items[0]!)).toContain("CSV cannot hold the nested totals"),
    );
    expect(within(items[0]!).getByText("JSON")).toBeInTheDocument();
    expect(within(items[0]!).getByText("2026", { exact: false })).toBeInTheDocument();
    expect(
      within(items[1]!).getByText("External — no Kodare record on this machine"),
    ).toBeInTheDocument();
    expect(items[1]).toHaveTextContent(
      "Written by hand or by an agent, or answered in Kodare on another machine",
    );
    expect(within(items[1]!).getByText("CSV")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Answer history (2 versions)" }),
    ).toBeInTheDocument();
  });

  it("labels an automatic answer and shows an invalid version's problems", async () => {
    const d = detailOf({
      status: "answered",
      activeVersion: 1,
      answers: [
        version(
          1,
          "active",
          { answeredBy: "claude_auto" },
          {
            answered_by: "claude_auto",
            countdown_seconds: 10,
          },
        ),
        version(2, "invalid", {
          problems: [
            {
              code: "replaces_mismatch",
              path: "replaces_sha256",
              message: "does not match version 1",
              line: 6,
              column: 19,
            },
          ],
        }),
      ],
      provenance: [
        { version: 1, provenance: "kodare", recordedAt: null },
        { version: 2, provenance: "external", recordedAt: null },
      ],
    });
    show(d);
    await ready();
    const items = within(screen.getByRole("list", { name: "Answer versions" })).getAllByRole(
      "listitem",
    );
    expect(
      within(items[0]!).getByText("Answered automatically by Claude Code"),
    ).toBeInTheDocument();
    expect(items[0]).toHaveTextContent("accepted after a 10 s countdown");
    expect(items[1]).toHaveAttribute("aria-label", "Version 2, Invalid — not used");
    const problems = within(items[1]!).getByRole("list", {
      name: "Problems in DEC-000012.answer.2.yaml",
    });
    expect(problems).toHaveTextContent("replaces_mismatch");
    expect(problems).toHaveTextContent("replaces_sha256");
    expect(problems).toHaveTextContent("does not match version 1");
    expect(problems).toHaveTextContent("line 6, column 19");
  });

  it("shows a withdrawn decision closed, with its reason and no answer button", async () => {
    show(
      detailOf({
        status: "withdrawn",
        was: "pending",
        closure: {
          file: "DEC-000012.closed.yaml",
          sha256: "c",
          applied: true,
          problems: [],
          reasons: [],
          closure: {
            schema_version: 1,
            decision_id: "DEC-000012",
            decision_sha256: "sha-dec",
            closed_at: "2026-11-30T10:00:00Z",
            status: "withdrawn",
            reason: "The exporter was **dropped** from the plan.",
          },
        },
      }),
    );
    await ready();
    expect(screen.getByText("Withdrawn by Claude · was still open")).toBeInTheDocument();
    const banner = screen.getByText(/^Withdrawn by Claude on/).closest("[role=status]")!;
    expect(banner).toHaveTextContent("This decision is closed and needs no answer.");
    await waitFor(() => expect(shadowText(banner)).toContain("The exporter was dropped"));
    expect(screen.queryByRole("button", { name: "Answer…" })).toBeNull();
    expect(screen.queryByText("Blocking work")).toBeNull();
    expect(document.querySelector(".decision__doc--closed")).not.toBeNull();
    // F-M7-06: no "write your own" hint, and the focus is on the view, not its first read-only option.
    expect(screen.queryByText("You can write your own answer.")).toBeNull();
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("aria-label")).toBe("Decision DEC-000012"),
    );
  });

  it("shows a superseded decision with a link to the newer one", async () => {
    const openDecision = vi.fn();
    const newer = detailOf({
      id: "DEC-000014",
      title: "Report formats, again",
      decision: decisionFile({
        id: "DEC-000014",
        title: "Report formats, again",
        supersedes: ["DEC-000012"],
      }),
    });
    const { store } = storeWith([
      detailOf({ status: "superseded", was: "answered", supersededBy: ["DEC-000014"] }),
      newer,
    ]);
    render(
      <DecisionView
        projectId="p1"
        decisionId="DEC-000012"
        decisions={store}
        links={{ openDecision }}
      />,
    );
    await ready();
    expect(screen.getByText("Superseded · was answered")).toBeInTheDocument();
    expect(screen.getByText("Superseded — replaced by a newer decision")).toBeInTheDocument();
    const links = screen.getAllByRole("button", { name: "DEC-000014 · Report formats, again" });
    expect(links).toHaveLength(2); // the banner and "Replaced by"
    fireEvent.click(links[0]!);
    expect(openDecision).toHaveBeenCalledWith("DEC-000014");
    expect(screen.getByText("Replaced by")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Answer…|Correct answer…/ })).toBeNull();
  });

  it("shows an invalid decision's files and their problems", async () => {
    show(
      detailOf({
        status: "invalid",
        decision: null,
        title: null,
        reasons: [{ code: "decision_file", files: ["DEC-000012.decision.yaml"] }],
        files: [
          {
            name: "DEC-000012.decision.yaml",
            decisionId: "DEC-000012",
            kind: "decision",
            version: null,
            status: "invalid",
            sha256: "x",
            problems: [
              {
                code: "unknown_field",
                path: "questions[0].requried",
                message: "unknown field `requried`",
                line: 14,
                column: 5,
              },
            ],
            reasons: ["decision_invalid"],
            detail: null,
          },
        ],
      }),
      {},
    );
    expect(await ready()).toHaveTextContent("DEC-000012");
    expect(screen.getByText("Invalid file")).toBeInTheDocument();
    expect(screen.getByText("This decision's files are not valid")).toBeInTheDocument();
    const problems = screen.getByRole("list", { name: "Problems in DEC-000012.decision.yaml" });
    expect(problems).toHaveTextContent("unknown_field");
    expect(problems).toHaveTextContent("questions[0].requried");
    expect(problems).toHaveTextContent("unknown field `requried`");
    expect(problems).toHaveTextContent("line 14, column 5");
    expect(screen.getByRole("heading", { name: "Files in decisions/" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Answer…" })).toBeNull();
  });

  it("says when a file is being written, when context files are missing, and when Claude edited the decision", async () => {
    const openFile = vi.fn();
    show(
      detailOf({
        editedAfterSeen: true,
        missingFiles: ["docs/reports.md"],
        files: [
          ...detailOf().files,
          {
            name: "DEC-000012.answer.yaml",
            decisionId: "DEC-000012",
            kind: "answer",
            version: 1,
            status: "incomplete",
            sha256: null,
            problems: [],
            reasons: [],
            detail: null,
          },
        ],
      }),
      { openFile },
    );
    await ready();
    expect(
      screen.getByText(/DEC-000012.answer.yaml is being written; Kodare checks again in a moment/),
    ).toBeInTheDocument();
    expect(screen.getByText("Changed after Kodare first showed it")).toBeInTheDocument();
    expect(screen.getByText(/Read it again before you answer/)).toBeInTheDocument();
    // The missing file is text with a note, not a link; the other one still opens.
    expect(screen.queryByRole("button", { name: "docs/reports.md" })).toBeNull();
    expect(screen.getByText("docs/reports.md")).toBeInTheDocument();
    expect(screen.getByText("— not found in the project")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "src/report/export.rs:12" })).toBeInTheDocument();
  });

  it("shows Claude's open proposal as a suggestion, not an answer", async () => {
    show(
      detailOf({
        proposal: {
          file: "DEC-000012.proposed.yaml",
          sha256: "p",
          state: "open",
          problems: [],
          reasons: [],
          proposal: {
            schema_version: 1,
            decision_id: "DEC-000012",
            decision_sha256: "sha-dec",
            proposed_at: "2026-11-28T15:00:00Z",
            answers: [
              { question_id: "format", option_ids: ["json"] },
              { question_id: "naming", text: "report-{date}" },
            ],
            rationale: "Matches the recommendation.",
          },
        },
      }),
    );
    await ready();
    const banner = screen.getByText("Claude Code proposes an answer").closest("[role=status]")!;
    expect(banner).toHaveTextContent("Format: JSON");
    expect(banner).toHaveTextContent("File name: report-{date}");
    expect(screen.getByText("Waiting for you")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "JSON, recommended by Claude" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });

  it("renders hostile decision text inert: no HTML, scripts, handlers, javascript: or file: links, no requests", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const srcSet = vi.spyOn(HTMLImageElement.prototype, "src", "set");
    const hostile = [
      "<script>window.pwned = 1</script>",
      '<img src="https://evil.example/x.png" onerror="window.pwned = 1">',
      '<a href="https://evil.example" onclick="window.pwned = 1">raw</a>',
      "[js](javascript:window.pwned=1)",
      "![remote](https://evil.example/tracker.png)",
      "[passwd](file:///etc/passwd)",
      "[rel](../../secret.md)",
      "[site](https://example.com/docs)",
    ].join("\n\n");
    const openUrl = vi.fn(async () => undefined);
    const notify = vi.fn();
    const d = detailOf({
      title: '<b onmouseover="x">Bold</b>',
      decision: decisionFile({
        title: '<b onmouseover="x">Bold</b>',
        context: { ...decisionFile().context, description: hostile, why_human_input: hostile },
        questions: [
          {
            id: "q",
            header: "<i>H</i>",
            prompt: "<script>p</script>",
            type: "single",
            required: true,
            allow_other: false,
            options: [
              {
                id: "a",
                label: "<img src=x onerror=1>",
                description: hostile,
                preview: { kind: "markdown", content: hostile },
              },
              {
                id: "b",
                label: "B",
                preview: { kind: "code", language: "html", content: "<script>alert(1)</script>" },
              },
            ],
          },
        ],
        recommendation: [{ question_id: "q", option_ids: ["a"], rationale: hostile }],
      }),
    });
    show(d, { openUrl, notify });
    expect(await ready()).toHaveTextContent('<b onmouseover="x">Bold</b>');
    await waitFor(() => expect(shadowText()).toContain("remote"));
    const els = allElements();
    expect(els.filter((e) => e.tagName === "SCRIPT")).toHaveLength(0);
    expect(els.filter((e) => e.tagName === "IMG")).toHaveLength(0);
    expect(els.filter((e) => e.tagName === "B" || e.tagName === "I")).toHaveLength(0);
    for (const e of els) {
      for (const a of e.getAttributeNames()) expect(a.startsWith("on")).toBe(false);
      const href = e.getAttribute("href");
      if (href !== null) expect(href).toMatch(/^(https?:|mailto:|#|\.\.\/)/);
    }
    // Remote images are named, never requested.
    expect(shadowText()).toContain("Remote image not loaded: https://evil.example/tracker.png");
    expect(srcSet).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect((window as unknown as { pwned?: number }).pwned).toBeUndefined();
    // The code preview is text.
    const b = screen.getByRole("radio", { name: "B" });
    b.focus();
    const code = await screen.findByRole("group", { name: "Preview of B" });
    await waitFor(() =>
      expect(code.shadowRoot?.textContent).toContain("<script>alert(1)</script>"),
    );
    expect(code.shadowRoot!.querySelector("script")).toBeNull();

    // A web link asks first; a relative one only says why it is not followed.
    const why = screen.getByRole("region", { name: "Why Claude needs your answer" });
    const host = why.querySelector(".decision__md")!;
    const site = [...host.shadowRoot!.querySelectorAll("a")].find((a) => a.textContent === "site")!;
    act(() => site.click());
    const ask = screen.getByRole("alertdialog", { name: "Open link" });
    expect(ask).toHaveTextContent("Open https://example.com/docs in your browser?");
    expect(openUrl).not.toHaveBeenCalled();
    fireEvent.click(within(ask).getByRole("button", { name: "Open" }));
    expect(openUrl).toHaveBeenCalledWith("https://example.com/docs");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    act(() => site.click());
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Cancel" }),
    );
    expect(openUrl).toHaveBeenCalledTimes(1);
    const rel = [...host.shadowRoot!.querySelectorAll("a")].find((a) => a.textContent === "rel")!;
    act(() => rel.click());
    expect(notify).toHaveBeenCalledWith(expect.stringContaining("are not followed"));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    vi.unstubAllGlobals();
  });

  it("focuses the first unanswered question when it opens; Esc returns to the widget's row", async () => {
    // An open decision (its only answer version is invalid, so nothing is answered): the first question.
    const { store } = storeWith([detailOf({ answers: [version(1, "invalid")] })]);
    const focusRow = vi.fn(() => true);
    const stop = registerRowFocus("p1", focusRow);
    render(<DecisionView projectId="p1" decisionId="DEC-000012" decisions={store} />);
    await ready();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("radio", { name: "JSON, recommended by Claude" }),
      ),
    );
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(focusRow).toHaveBeenCalledWith("DEC-000012");
    stop();
  });

  it("an answered decision focuses its first control; a field being typed in keeps the focus", async () => {
    const answered = detailOf({
      status: "answered",
      activeVersion: 1,
      answers: [version(1, "active")],
      provenance: [{ version: 1, provenance: "kodare", recordedAt: null }],
    });
    const { store } = storeWith([answered]);
    const r = render(
      <DecisionView
        projectId="p1"
        decisionId="DEC-000012"
        decisions={store}
        links={{ openHistory: vi.fn() }}
      />,
    );
    await ready();
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "All decisions" })),
    );
    r.unmount();

    const field = document.createElement("input");
    document.body.append(field);
    field.focus();
    render(<DecisionView projectId="p1" decisionId="DEC-000012" decisions={store} />);
    await ready();
    await act(async () => undefined);
    expect(document.activeElement).toBe(field);
    field.remove();
  });

  it("keeps the loading, missing and error states", async () => {
    const { store } = storeWith([], []);
    render(<DecisionView projectId="p1" decisionId="DEC-000012" decisions={store} />);
    expect(
      await screen.findByText("This decision no longer exists in decisions/."),
    ).toBeInTheDocument();
  });
});

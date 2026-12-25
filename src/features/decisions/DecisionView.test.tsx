import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { decisionFile, detailOf, storeWith } from "../../test/decisionFixtures";
import {
  allElements,
  HOSTILE_LINE,
  HOSTILE_MARKDOWN,
  watchHostileText,
} from "../../test/hostileText";
import { DecisionView } from "./DecisionView";

/** Decision text is rendered in shadow roots. */
const shadowText = (): string =>
  allElements(document)
    .filter((el) => el.shadowRoot)
    .map((el) => el.shadowRoot!.textContent ?? "")
    .join("\n");

const ready = () => screen.findByRole("heading", { level: 2 });

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("DecisionView", () => {
  it("renders hostile decision text inert: no HTML, scripts, handlers, javascript: or file: links, no requests", async () => {
    const inert = watchHostileText();
    const hostile = HOSTILE_MARKDOWN;
    const openUrl = vi.fn(async () => undefined);
    const d = detailOf({
      title: HOSTILE_LINE,
      decision: decisionFile({
        title: HOSTILE_LINE,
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
    const { store } = storeWith([d]);
    render(
      <DecisionView
        projectId="p1"
        decisionId={d.id}
        decisions={store}
        links={{ openUrl, notify: vi.fn() }}
      />,
    );
    expect(await ready()).toHaveTextContent("<b onmouseover=");
    await waitFor(() => expect(shadowText()).toContain("remote"));
    // Remote images are named, never requested.
    expect(shadowText()).toContain("Remote image not loaded: https://evil.example/tracker.png");
    inert();
    // The code preview is text.
    const b = screen.getByRole("radio", { name: "B" });
    b.focus();
    const code = await screen.findByRole("group", { name: "Preview of B" });
    await waitFor(() =>
      expect(code.shadowRoot?.textContent).toContain("<script>alert(1)</script>"),
    );
    expect(code.shadowRoot!.querySelector("script")).toBeNull();

    // A web link asks first.
    const why = screen.getByRole("region", { name: "Why Claude asks" });
    const host = why.querySelector(".decision__md")!;
    const site = [...host.shadowRoot!.querySelectorAll("a")].find((a) => a.textContent === "site")!;
    act(() => site.click());
    const ask = screen.getByRole("alertdialog", { name: "Open link" });
    expect(ask).toHaveTextContent("Claude Code wrote it: https://example.com/docs");
    expect(openUrl).not.toHaveBeenCalled();
    fireEvent.click(within(ask).getByRole("button", { name: "Open" }));
    expect(openUrl).toHaveBeenCalledWith("https://example.com/docs");
  });

  it("a field being typed in keeps the focus when a decision opens: its keys choose options", async () => {
    const { store } = storeWith([detailOf()]);
    const field = document.createElement("input");
    document.body.append(field);
    field.focus();
    render(<DecisionView projectId="p1" decisionId="DEC-000012" decisions={store} />);
    await ready();
    await act(async () => undefined);
    expect(field).toHaveFocus();
    field.remove();
  });
});

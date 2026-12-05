// TASK-000114: Claude Code's start arguments (`claude.args`) — the quote rules and the Settings row.
import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { formatArg, formatArgs, parseArgs } from "./claudeArgs";
import {
  ClaudeArgsRow,
  SaveStatusContext,
  type SaveState,
  type SaveStatus,
} from "./GeneralSettings";

describe("parseArgs / formatArgs", () => {
  it("splits on spaces; quotes keep spaces and the other quote; nothing is expanded", () => {
    expect(parseArgs("")).toEqual({ args: [] });
    expect(parseArgs("  --model   opus \t--verbose ")).toEqual({
      args: ["--model", "opus", "--verbose"],
    });
    expect(parseArgs(`--append-system-prompt 'it is "fine"' "it's" $HOME \`id\` *`)).toEqual({
      args: ["--append-system-prompt", 'it is "fine"', "it's", "$HOME", "`id`", "*"],
    });
    // Quoted and plain parts side by side are one argument; an empty quote is an (empty) argument.
    expect(parseArgs(`--name="a b"c '' x`)).toEqual({ args: ["--name=a bc", "", "x"] });
    // A backslash is an ordinary character here (the backend refuses it, for fish).
    expect(parseArgs("a\\ b")).toEqual({ args: ["a\\", "b"] });
  });

  it("refuses a quote that is not closed", () => {
    expect(parseArgs("--model 'opus")).toEqual({
      error: "a single quote is not closed ('opus)",
    });
    expect(parseArgs('--x "a b c d e f g h i j k l m')).toEqual({
      error: 'a double quote is not closed ("a b c d e f g h i j …)',
    });
  });

  it("shows each argument so that reading it back gives it unchanged", () => {
    expect(formatArgs(["--model", "opus"])).toBe("--model opus");
    expect(formatArg("a b")).toBe("'a b'");
    expect(formatArg("it's")).toBe(`"it's"`);
    expect(formatArg("")).toBe("''");
    const hard = ["", "a b", "it's", 'say "hi"', `both ' and "`, `'"`, `''"`, "x"];
    expect(parseArgs(formatArgs(hard))).toEqual({ args: hard });
  });
});

/** The row with a save status beside it, as the Settings view gives it. */
function Harness({
  args,
  editable,
  put,
}: {
  args: string[];
  editable: boolean;
  put: (key: string, value: unknown) => Promise<SaveState>;
}) {
  const [status, setStatus] = useState<SaveStatus | null>(null);
  return (
    <SaveStatusContext.Provider value={status}>
      <ClaudeArgsRow
        args={args}
        editable={editable}
        put={(key, value) =>
          // As the view's own `put`: the outcome is said next to the row.
          put(key, value).then((state) => {
            setStatus({ at: key, state });
            return state;
          })
        }
        onState={(state, at) => setStatus({ at, state })}
      />
    </SaveStatusContext.Provider>
  );
}

describe("ClaudeArgsRow", () => {
  it("shows the arguments as typed and writes them as separate arguments; empty removes the key", async () => {
    const put = vi.fn(async (): Promise<SaveState> => ({ kind: "saved" }));
    render(<Harness args={["--append-system-prompt", "be brief"]} editable put={put} />);
    const field = screen.getByRole("textbox", { name: "Start arguments" });
    expect(field).toHaveValue("--append-system-prompt 'be brief'");
    fireEvent.change(field, { target: { value: `--model opus --permission-mode "plan"` } });
    await act(async () => fireEvent.keyDown(field, { key: "Enter" }));
    expect(put).toHaveBeenLastCalledWith("claude.args", [
      "--model",
      "opus",
      "--permission-mode",
      "plan",
    ]);
    fireEvent.change(field, { target: { value: "   " } });
    await act(async () => fireEvent.blur(field));
    expect(put).toHaveBeenLastCalledWith("claude.args", null);
  });

  it("refuses an unbalanced quote in the row and writes nothing", async () => {
    const put = vi.fn(async (): Promise<SaveState> => ({ kind: "saved" }));
    render(<Harness args={[]} editable put={put} />);
    const field = screen.getByRole("textbox", { name: "Start arguments" });
    fireEvent.change(field, { target: { value: "--model 'opus" } });
    await act(async () => fireEvent.blur(field));
    expect(put).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Not saved: a single quote is not closed ('opus)",
    );
  });

  it("says the backend's refusal next to the row (arguments Settings may not write, D-077)", async () => {
    const put = vi.fn(async (): Promise<SaveState> => ({
      kind: "failed",
      message:
        'Not saved: Settings only sets --model, …; "--mcp-config" is set in settings.json by hand',
    }));
    render(<Harness args={[]} editable put={put} />);
    const field = screen.getByRole("textbox", { name: "Start arguments" });
    fireEvent.change(field, { target: { value: "--mcp-config x.json" } });
    await act(async () => fireEvent.blur(field));
    expect(screen.getByRole("alert")).toHaveTextContent('"--mcp-config" is set in settings.json');
    // The field shows the stored value again (SET-03).
    expect(field).toHaveValue("");
  });

  it("shows hand-edited arguments Settings may not write read-only", () => {
    const put = vi.fn(async (): Promise<SaveState> => ({ kind: "saved" }));
    render(<Harness args={["--mcp-config", "/a b/mcp.json"]} editable={false} put={put} />);
    const field = screen.getByRole("textbox", { name: "Start arguments" });
    expect(field).toHaveValue("--mcp-config '/a b/mcp.json'");
    expect(field).toHaveAttribute("readonly");
    expect(screen.getByText("Set in settings.json by hand; change them there")).toBeTruthy();
  });
});

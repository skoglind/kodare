import { act, fireEvent, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import * as D from "../../state/documents";
import { setup, editor, text } from "./documentsPanel.testkit";

describe("CSV and log views", () => {
  it("the log View never writes its text back: Ctrl+S, a reload", async () => {
    const raw = "\x1b[31mone\x1b[0m\n";
    const { store, ipc, disk } = setup({ "app.log": raw });
    act(() => store.getState().open("app.log"));
    await waitFor(() => expect(text()).toBe("one\n"));
    fireEvent.keyDown(editor(), { key: "s", code: "KeyS", ctrlKey: true });
    await act(async () => {});
    expect(ipc.fsWriteFile).not.toHaveBeenCalled();
    expect(disk["app.log"]).toBe(raw);
    const id = store.getState().activeId!;
    expect(D.isDirty(store.getState().docs.find((d) => d.id === id)!)).toBe(false);
    disk["app.log"] = raw + "\x1b[32mtwo\x1b[0m\n";
    act(() => store.getState().checkDisk(["app.log"]));
    await waitFor(() => expect(text()).toBe("one\ntwo\n"));
    expect(D.isDirty(store.getState().docs.find((d) => d.id === id)!)).toBe(false);
  });
});

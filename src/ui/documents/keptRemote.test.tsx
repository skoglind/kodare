import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { formTextsOf, forgetFormTexts, restoreFormTexts } from "../../state/formTexts";
import { useKeptDraft, useKeptSend } from "./keptRemote";
import { remoteView, viewsOf } from "../../state/viewState";

it("a comment whose publishing was cut off comes back as perhaps published", () => {
  const box = () => {
    const view = remoteView("p1", "view:test:1");
    return renderHook(() => ({
      draft: useKeptDraft(view, "comment"),
      send: useKeptSend(view, "comment"),
    })).result;
  };
  const before = box();
  act(() => before.current.draft[1]("hello"));
  act(() => before.current.send[1]({ sending: true }));
  const saved = formTextsOf("p1");
  forgetFormTexts("p1");
  viewsOf("p1").remote.clear();
  restoreFormTexts("p1", saved);
  const after = box();
  expect(after.current.draft[0]).toBe("hello");
  expect(after.current.send[0]).toMatchObject({ sending: false, uncertain: true });
  act(() => after.current.send[1]({ sending: false, uncertain: false }));
  act(() => after.current.draft[1](""));
  expect(formTextsOf("p1")).toEqual({});
});

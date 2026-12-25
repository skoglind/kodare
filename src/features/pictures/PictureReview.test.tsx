import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Picture, PictureList, PictureVerdict } from "../../ipc/types";
import { forgetFormTexts, formText } from "../../state/formTexts";
import { createSource } from "../../state/sources";
import { PictureReview } from "./PictureReview";
import { createPictureReviews } from "./reviews";

const PATH = ".kodare/pictures/login.png";
afterEach(() => forgetFormTexts("p1"));

async function show(review: Picture["review"] = null, over: Partial<PictureList> = {}) {
  let list: PictureList = {
    pictures: [{ path: PATH, size: 1, savedAt: 7, kept: false, review }],
    ...{ reviewed: review?.version ?? 0, more: 0, problem: null },
    ...over,
  };
  const source = createSource<PictureList>({ fetch: async () => list, interval: null });
  const store = vi.fn(
    async (
      _id: string,
      _path: string,
      _at: number,
      verdict: PictureVerdict | null,
      comment: string,
    ) => {
      const version = list.reviewed + (verdict ? 1 : 0);
      const now = verdict && { verdict, comment: comment.trim(), version };
      list = { ...list, reviewed: version, pictures: [{ ...list.pictures[0]!, review: now }] };
      return verdict && version;
    },
  );
  const trash = vi.fn(async () => undefined);
  const onTrashed = vi.fn();
  const reviews = createPictureReviews({ source: () => source, store, trash });
  const view = render(
    <PictureReview projectId="p1" path={PATH} reviews={reviews} onTrashed={onTrashed} />,
  );
  await act(async () => undefined);
  return { store, trash, onTrashed, view };
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const field = () => screen.getByRole("textbox", { name: "Comment for Claude Code" });
const click = (name: string) => act(async () => fireEvent.click(button(name)));
const write = (value: string) => fireEvent.change(field(), { target: { value } });

it("a comment written first goes with the verdict pressed, also the one already given", async () => {
  const { store } = await show({ verdict: "rejected", comment: "", version: 3 });
  write("the colour too");
  await click("Reject");
  expect(store).toHaveBeenLastCalledWith("p1", PATH, 7, "rejected", "the colour too");
  write("now it is fine");
  await click("Approve");
  expect(store).toHaveBeenLastCalledWith("p1", PATH, 7, "approved", "now it is fine");
});

it("what could not be stored is said, and the comment is kept over a tab switch", async () => {
  const { store, view } = await show();
  store.mockRejectedValueOnce(new Error("the picture was saved anew: look at it again"));
  write("too dark");
  await click("Reject");
  expect(screen.getByRole("alert")).toHaveTextContent("saved anew");
  view.unmount();
  expect(formText("p1", `picture\n${PATH}`)).toBe("too dark");
});

it("the bin moves it to the trash and then closes it", async () => {
  const { trash, onTrashed } = await show();
  write("half a comm");
  trash.mockRejectedValueOnce(new Error("no trash"));
  await click("Move login.png to the trash");
  expect(screen.getByRole("alert")).toHaveTextContent("no trash");
  expect(formText("p1", `picture\n${PATH}`)).toBe("half a comm");
  expect(onTrashed).not.toHaveBeenCalled();
  await click("Move login.png to the trash");
  expect(trash).toHaveBeenLastCalledWith("p1", PATH);
  expect(onTrashed).toHaveBeenCalled();
  expect(formText("p1", `picture\n${PATH}`)).toBe("");
});

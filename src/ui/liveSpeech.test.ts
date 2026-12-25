import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { speakLiveRegions } from "./liveSpeech";

let stop: () => void;
const spoken: string[] = [];
const field = () => document.querySelector<HTMLInputElement>("[data-live-speech]")!;

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = "";
  spoken.length = 0;
  stop = speakLiveRegions(document);
  const value = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!;
  Object.defineProperty(field(), "value", {
    get: value.get,
    set(text: string) {
      if (text !== "") spoken.push(text);
      value.set!.call(this, text);
    },
  });
});
afterEach(() => {
  stop();
  vi.useRealTimers();
});

const html = (markup: string) => {
  const box = document.createElement("div");
  box.innerHTML = markup;
  document.body.append(box);
  return box;
};
/** The observer answers in a microtask, the field after a moment. */
const settle = async () => {
  await vi.advanceTimersByTimeAsync(500);
};

it("says a status whole when its text changes, and an alert when it appears", async () => {
  const box = html(`<p role="status">TASK-1 is <b>Todo</b></p>`);
  await settle();
  expect(spoken).toEqual([]);
  box.querySelector("b")!.firstChild!.nodeValue = "Done";
  await settle();
  box.insertAdjacentHTML("beforeend", `<div><p role="alert">Could not save</p></div>`);
  await settle();
  expect(spoken).toEqual(["TASK-1 is Done", "Could not save"]);
});

it("is first in its place: after the text WebKitGTK crashes when a reader asks for its style", async () => {
  expect(document.body.firstElementChild).toBe(field());
  const dialog = html(`<div aria-modal="true"><p role="status"></p></div>`).firstElementChild!;
  dialog.lastElementChild!.textContent = "Checking";
  await settle();
  expect(dialog.firstElementChild).toBe(field());
});

it("puts what comes at once in one message: the second would replace the first", async () => {
  const box = html(`<p role="status"></p><p role="status"></p><p role="status"></p>`);
  const [a, b, c] = box.children;
  a!.textContent = "Saved.";
  b!.textContent = "2 left";
  c!.textContent = "2 left";
  await settle();
  expect(spoken).toEqual(["Saved. 2 left"]);
});

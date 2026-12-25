// The bar at a picture in the Documents window, through both windows: only the backend is fake.
import { expect, it } from "vitest";
import type { Picture } from "../ipc/types";
import { forgetFormTexts, formText, setFormText } from "../state/formTexts";
import { settle } from "../test/twoWindows";
import { parseMessage } from "./messages";
import { createRemotePictures } from "./pictures";

const LOGIN = ".kodare/pictures/login.png";
const OTHER = ".kodare/pictures/other.png";
const picture = (path: string): Picture => ({
  path,
  size: 1,
  savedAt: 7,
  kept: false,
  review: null,
});

const box = (path: string) => `picture\n${path}`;

it("the window shows the comment it is given, does not send it back, and keeps what it could not send", async () => {
  forgetFormTexts("p1");
  const sent: unknown[] = [];
  let fails = false;
  const remote = createRemotePictures(async (_id, message) => {
    if (fails) throw new Error("no");
    sent.push(message);
  });
  const push = (text: string) =>
    remote.take("p1", {
      kind: "pictures",
      pictures: [picture(LOGIN)],
      pasted: null,
      comments: [{ path: LOGIN, text }],
    });
  push("from the panel");
  await settle();
  expect(formText("p1", box(LOGIN))).toBe("from the panel");
  expect(sent).toEqual([]);
  // Closed here, gone on with in the panel, and opened here again.
  push("more from the panel");
  expect(formText("p1", box(LOGIN))).toBe("more from the panel");
  fails = true;
  setFormText("p1", box(LOGIN), "written here");
  await settle();
  fails = false;
  push("more from the panel");
  await settle();
  expect(formText("p1", box(LOGIN))).toBe("written here");
  expect(sent).toEqual([{ kind: "pictureComment", path: LOGIN, text: "written here" }]);
  setFormText("p1", box(LOGIN), "");
  await settle();
  expect(sent.at(-1)).toEqual({ kind: "pictureComment", path: LOGIN, text: "" });
  remote.forget("p1");
  expect(sent).toHaveLength(2);
});

it("the messages are checked", () => {
  const review = {
    kind: "reviewPicture",
    token: "t",
    picture: { path: LOGIN, savedAt: 7 },
    verdict: "rejected",
    comment: "x",
  };
  expect(parseMessage(review)).toEqual(review);
  expect(parseMessage({ ...review, verdict: null })).not.toBeNull();
  expect(parseMessage({ ...review, verdict: "kept" })).toBeNull();
  expect(parseMessage({ ...review, picture: { path: "/etc/passwd", savedAt: 7 } })).toBeNull();
  expect(parseMessage({ ...review, picture: { path: LOGIN } })).toBeNull();
  expect(parseMessage({ ...review, token: 1 })).toBeNull();
  expect(parseMessage({ kind: "trashPicture", token: "t", path: "/x" })).toBeNull();
  const done = { kind: "pictureDone", token: "t", error: null };
  expect(parseMessage(done)).toEqual(done);
  expect(parseMessage({ ...done, error: 5 })).toBeNull();
  const reviewed = { ...picture(LOGIN), review: { verdict: "sent", comment: "x", version: 1 } };
  const comments = [{ path: LOGIN, text: "x" }];
  const list = { kind: "pictures", pictures: [reviewed, picture(OTHER)], pasted: null, comments };
  expect(parseMessage(list)).toEqual(list);
  expect(parseMessage({ ...list, pasted: LOGIN })).not.toBeNull();
  expect(parseMessage({ ...list, pictures: [{ ...reviewed, review: {} }] })).toBeNull();
  expect(parseMessage({ ...list, pictures: [{ path: LOGIN }] })).toBeNull();
  expect(parseMessage({ ...list, comments: [{ path: LOGIN }] })).toBeNull();
  const comment = { kind: "pictureComment", path: LOGIN, text: "x" };
  expect(parseMessage(comment)).toEqual(comment);
  expect(parseMessage({ ...comment, path: "/etc/passwd" })).toBeNull();
});

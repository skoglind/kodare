// The bar at a picture in the Documents window. The main window has the list, stores what the user says there and tells
// Claude Code: the window has no command for any of it. The main window also keeps a comment that is being written, so that it
// is there after the window is closed or its page ends, and wherever the picture is opened next.
import { createStore } from "zustand/vanilla";
import {
  commentBox,
  expectComment,
  lookAt,
  takeExpected,
  type PictureReviews,
} from "../features/pictures";
import { errorText } from "../ipc/errors";
import type { Picture, PictureList } from "../ipc/types";
import { parentOf } from "../state/explorer";
import { forgetFormTexts, formText, formTexts, setFormText } from "../state/formTexts";
import { PICTURES_DIR } from "../state/paths";
import type { Source, SourceState } from "../state/sources";
import type { DocMessage } from "./messages";

type Pushed = Extract<DocMessage, { kind: "pictures" }>;
type Asked = Extract<DocMessage, { kind: "reviewPicture" | "trashPicture" }>;
type Commented = Extract<DocMessage, { kind: "pictureComment" }>;
type Answered = Extract<DocMessage, { kind: "pictureDone" }>;
type WithoutToken<T> = T extends unknown ? Omit<T, "token"> : never;

const ANSWER_MS = 10_000;

export interface WindowPictures {
  /** Until the returned function is called. */
  follow(projectId: string, reviews: PictureReviews): () => void;
  /** The window's tabs changed. */
  tabsChanged(projectId: string): void;
  take(projectId: string, message: Asked | Commented): void;
}

/** In the main window. */
export function createWindowPictures(deps: {
  /** The paths of the window's files. */
  open(projectId: string): readonly string[];
  /** Of its active tab. */
  active(projectId: string): string | null;
  tell(projectId: string, message: DocMessage): Promise<void>;
}): WindowPictures {
  interface Followed {
    reviews: PictureReviews;
    source: Source<PictureList>;
    /** Ends the reading of the list. */
    hide: (() => void) | null;
    /** As JSON. */
    told: string;
    /** Whose comments the window has: it tells of every change to them. */
    given: ReadonlySet<string>;
  }
  const followed = new Map<string, Followed>();

  const update = (projectId: string) => {
    const f = followed.get(projectId);
    if (!f) return;
    const open = deps.open(projectId).filter((path) => parentOf(path) === PICTURES_DIR);
    if (open.length === 0) {
      f.hide?.();
      f.hide = null;
      f.told = "";
      f.given = new Set();
      return;
    }
    f.hide ??= f.source.show();
    const list = f.source.store.getState().data?.pictures;
    if (!list) return;
    const pictures = list.filter((p) => open.includes(p.path));
    const pasted = pictures.find((p) => takeExpected(projectId, p.path))?.path ?? null;
    const now = JSON.stringify(pictures);
    if (now !== f.told || pasted !== null) {
      const { given } = f;
      const comments = pictures
        .filter((p) => !given.has(p.path))
        .map(({ path }) => ({ path, text: formText(projectId, commentBox(path)) }));
      f.told = now;
      f.given = new Set(pictures.map((p) => p.path));
      deps.tell(projectId, { kind: "pictures", pictures, pasted, comments }).catch(() => {
        f.told = "";
        f.given = given;
      });
    }
    lookAt(projectId, f.source, deps.active(projectId));
  };

  const act = async (projectId: string, message: Asked): Promise<void> => {
    const f = followed.get(projectId);
    if (!f) throw new Error("the project is closed");
    if (message.kind === "reviewPicture")
      return f.reviews.review(projectId, message.picture, message.verdict, message.comment);
    // The window may move no other file to the trash.
    if (!f.source.store.getState().data?.pictures.some((p) => p.path === message.path))
      throw new Error("it is not one of the project's pictures");
    return f.reviews.trash(projectId, message.path);
  };

  return {
    follow(projectId, reviews) {
      const source = reviews.source(projectId);
      if (!source) return () => undefined;
      const f: Followed = { reviews, source, hide: null, told: "", given: new Set() };
      followed.set(projectId, f);
      const unsubscribe = source.store.subscribe((s, before) => {
        if (s.data !== before.data) update(projectId);
      });
      update(projectId);
      return () => {
        unsubscribe();
        f.hide?.();
        followed.delete(projectId);
      };
    },
    tabsChanged: update,
    take(projectId, message) {
      if (message.kind === "pictureComment") {
        const { path, text } = message;
        if (followed.has(projectId) && parentOf(path) === PICTURES_DIR)
          setFormText(projectId, commentBox(path), text);
        return;
      }
      void act(projectId, message)
        .then(() => null, errorText)
        .then((error) => deps.tell(projectId, { kind: "pictureDone", token: message.token, error }))
        .catch(() => undefined);
    },
  };
}

interface RemotePictures {
  reviews: PictureReviews;
  take(projectId: string, message: Pushed | Answered): void;
  forget(projectId: string): void;
}

/** In the Documents window. */
export function createRemotePictures(
  toMain: (projectId: string, message: DocMessage) => Promise<void>,
): RemotePictures {
  const sources = new Map<string, Source<PictureList>>();
  /** Pushed: nothing here reads the list. */
  const sourceOf = (projectId: string): Source<PictureList> => {
    let source = sources.get(projectId);
    if (!source) {
      const store = createStore<SourceState<PictureList>>(() => ({
        data: null,
        updatedAt: null,
        error: null,
        loading: true,
      }));
      const nothing = () => undefined;
      source = {
        store,
        show: () => nothing,
        trigger: nothing,
        setFocused: nothing,
        setSeen: nothing,
        dispose: nothing,
      };
      sources.set(projectId, source);
    }
    return source;
  };

  /** By project and path: the comments as the main window has them. */
  const said = new Map<string, Map<string, string>>();
  const saidOf = (projectId: string, path: string) => said.get(projectId)?.get(path) ?? "";
  const setSaid = (projectId: string, path: string, text: string) => {
    const of = said.get(projectId) ?? new Map<string, string>();
    said.set(projectId, of.set(path, text));
  };
  const unsaid = () => {
    for (const [projectId, source] of sources)
      for (const { path } of source.store.getState().data?.pictures ?? []) {
        const text = formText(projectId, commentBox(path));
        if (text !== saidOf(projectId, path)) return { projectId, path, text };
      }
    return null;
  };
  let saying = false;
  /** One at a time, so that the last one written is the last one kept; one that failed goes with the next change. */
  const say = async () => {
    if (saying) return;
    saying = true;
    try {
      for (let next = unsaid(); next !== null; next = unsaid()) {
        const { projectId, path, text } = next;
        await toMain(projectId, { kind: "pictureComment", path, text });
        setSaid(projectId, path, text);
      }
    } catch {
      // It is still here.
    } finally {
      saying = false;
    }
  };
  formTexts.subscribe(() => void say());

  const waiting = new Map<string, (error: string | null) => void>();
  const ask = async (projectId: string, message: WithoutToken<Asked>): Promise<void> => {
    const token = crypto.randomUUID();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const error = await new Promise<string | null>((resolve, reject) => {
        waiting.set(token, resolve);
        timer = setTimeout(() => resolve("Kodare's main window did not answer"), ANSWER_MS);
        toMain(projectId, { ...message, token }).catch(reject);
      });
      if (error !== null) throw new Error(error);
    } finally {
      clearTimeout(timer);
      waiting.delete(token);
    }
  };

  return {
    reviews: {
      source: sourceOf,
      review: (projectId, { path, savedAt }, verdict, comment) =>
        ask(projectId, {
          kind: "reviewPicture",
          picture: { path, savedAt },
          verdict,
          comment,
        }),
      trash: (projectId, path) => ask(projectId, { kind: "trashPicture", path }),
    },
    take(projectId, message) {
      if (message.kind === "pictureDone") {
        waiting.get(message.token)?.(message.error);
        return;
      }
      if (message.pasted !== null) expectComment(projectId, message.pasted);
      for (const { path, text } of message.comments) {
        const box = commentBox(path);
        const unchanged = formText(projectId, box) === saidOf(projectId, path);
        setSaid(projectId, path, text);
        if (unchanged) setFormText(projectId, box, text);
      }
      const pictures: Picture[] = message.pictures;
      sourceOf(projectId).store.setState({
        data: { pictures, more: 0, reviewed: 0, problem: null },
        updatedAt: Date.now(),
        loading: false,
      });
      void say();
    },
    forget(projectId) {
      sources.delete(projectId);
      said.delete(projectId);
      forgetFormTexts(projectId);
    },
  };
}

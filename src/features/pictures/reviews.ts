import type { Picture, PictureList, PictureVerdict } from "../../ipc/types";
import { setFormText } from "../../state/formTexts";
import type { Source } from "../../state/sources";
import { commentBox } from "./commentBox";

/** What the bar at an open picture does. */
export interface PictureReviews {
  source(projectId: string): Source<PictureList> | null;
  /** Of the picture as the list has it; null takes the verdict back. */
  review(
    projectId: string,
    picture: Pick<Picture, "path" | "savedAt">,
    verdict: PictureVerdict | null,
    comment: string,
  ): Promise<void>;
  /** A comment begun on it goes with it. */
  trash(projectId: string, path: string): Promise<void>;
}

interface PictureReviewDeps extends Pick<PictureReviews, "source" | "trash"> {
  /** Its version, or null when it was taken back. */
  store(
    projectId: string,
    path: string,
    savedAt: number,
    verdict: PictureVerdict | null,
    comment: string,
  ): Promise<unknown>;
}

export function createPictureReviews({ source, trash, store }: PictureReviewDeps): PictureReviews {
  const refresh = (projectId: string) => source(projectId)?.trigger();
  return {
    source,
    review: (projectId, { path, savedAt }, verdict, comment) =>
      store(projectId, path, savedAt, verdict, comment)
        .then(() => undefined)
        .finally(() => refresh(projectId)),
    trash: (projectId, path) =>
      trash(projectId, path)
        .then(() => setFormText(projectId, commentBox(path), ""))
        .finally(() => refresh(projectId)),
  };
}

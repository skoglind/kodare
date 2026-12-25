const PICTURE = "picture\n";

/** The name a comment being written on a picture has among the form texts. */
export const commentBox = (path: string): string => `${PICTURE}${path}`;
/** Null for another box. */
export const picturePathOf = (box: string): string | null =>
  box.startsWith(PICTURE) ? box.slice(PICTURE.length) : null;

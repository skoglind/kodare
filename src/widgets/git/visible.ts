// Repository text (branch names, paths, commit subjects, authors) is untrusted: direction overrides and invisible
// characters could make it read as something else on screen (F-M9-S-06). They are shown as U+FFFD instead.
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f​-‏‪-‮⁠-⁩﻿]/g;

export const visible = (s: string): string => s.replace(HIDDEN, "�");

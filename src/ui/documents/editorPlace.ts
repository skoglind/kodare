import { foldEffect, foldedRanges, unfoldEffect } from "@codemirror/language";
import {
  getSearchQuery,
  openSearchPanel,
  SearchQuery,
  searchPanelOpen,
  setSearchQuery,
} from "@codemirror/search";
import type { EditorState, Text } from "@codemirror/state";
import type { EditorView, ViewUpdate } from "@codemirror/view";
import { MAX_FIND, MAX_FOLDS, type EditorPlace } from "../../state/editorPlace";

const OPTIONS = { c: "caseSensitive", r: "regexp", w: "wholeWord" } as const;

export function placeOf(state: EditorState): EditorPlace {
  const at = (pos: number) => {
    const line = state.doc.lineAt(pos);
    return [line.number, pos - line.from] as const;
  };
  const { anchor, head } = state.selection.main;
  const place: EditorPlace = { sel: [...at(anchor), ...at(head)] };
  const folds: [number, number][] = [];
  foldedRanges(state).between(0, state.doc.length, (from, to) => {
    folds.push([from, to]);
    return folds.length < MAX_FOLDS ? undefined : false;
  });
  if (folds.length > 0) {
    place.folds = folds;
    place.size = state.doc.length;
  }
  if (searchPanelOpen(state)) {
    const q = getSearchQuery(state);
    if (q.search.length <= MAX_FIND && q.replace.length <= MAX_FIND)
      place.find = {
        search: q.search,
        replace: q.replace,
        options: Object.entries(OPTIONS)
          .filter(([, name]) => q[name])
          .map(([letter]) => letter)
          .join(""),
      };
  }
  return place;
}

/** Moved into the text when it is shorter now. */
export function selectionIn(doc: Text, [l1, c1, l2, c2]: EditorPlace["sel"]) {
  const at = (line: number, column: number) => {
    const l = doc.line(Math.min(Math.max(1, line), doc.lines));
    return Math.min(l.from + column, l.to);
  };
  return { anchor: at(l1, c1), head: at(l2, c2) };
}

export function showPlace(v: EditorView, place: EditorPlace): void {
  if (place.folds && place.size === v.state.doc.length)
    v.dispatch({ effects: place.folds.map(([from, to]) => foldEffect.of({ from, to })) });
  if (!place.find) return;
  const before = document.activeElement;
  openSearchPanel(v);
  const { search, replace, options } = place.find;
  const chosen = Object.entries(OPTIONS).map(([letter, name]) => [name, options.includes(letter)]);
  v.dispatch({
    effects: setSearchQuery.of(new SearchQuery({ search, replace, ...Object.fromEntries(chosen) })),
  });
  // The panel selects its field, which may take the focus.
  if (document.activeElement !== before && before instanceof HTMLElement) before.focus();
}

/** Whether the update may have changed what `placeOf` returns. */
export const placeChanged = (u: ViewUpdate): boolean =>
  u.selectionSet ||
  u.docChanged ||
  searchPanelOpen(u.state) !== searchPanelOpen(u.startState) ||
  u.transactions.some((t) =>
    t.effects.some((e) => e.is(foldEffect) || e.is(unfoldEffect) || e.is(setSearchQuery)),
  );

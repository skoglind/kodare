// What a screen reader hears of something that shows elsewhere than where the focus is.
import { useEffect, useRef, type RefObject } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { shortcutLabel } from "../state/shortcuts";
import { holdsPanelStop } from "./panelFocus";
import { focusToRead, nothingFocused } from "./useFocusCatch";

const said = createStore<{ text: string; n: number }>(() => ({ text: "", n: 0 }));

export const announce = (text: string): void => said.setState((s) => ({ text, n: s.n + 1 }));

/**
 * Tells once of a card or bar that waits for an answer, when it is first shown, and leaves the focus where it is. One
 * that the focus came into has been told by that. With `idle` it takes the focus that nothing has, as in a new project:
 * Orca says nothing of a page without one.
 */
export function useToldWhenShown(
  card: RefObject<HTMLElement | null>,
  words: RefObject<HTMLElement | null>,
  { shown = true, idle = false } = {},
): void {
  const told = useRef(false);
  useEffect(() => {
    const el = card.current;
    const text = words.current?.textContent?.trim();
    if (told.current || !shown || !el || !text || el.closest("[hidden]")) return;
    told.current = true;
    if (idle && nothingFocused()) return focusToRead(el);
    if (el.contains(document.activeElement)) return;
    const key = holdsPanelStop(el) ? shortcutLabel("nextPanel") : "";
    announce(key === "" ? text : `${text} Press ${key} to answer.`);
  }, [card, words, shown, idle]);
}

const REST_MS = 600;

/** Tells what a search found once the typing rests; null: nothing to tell. */
export function useFoundTold(words: string | null): void {
  useEffect(() => {
    if (words === null) return;
    const timer = setTimeout(() => announce(words), REST_MS);
    return () => clearTimeout(timer);
  }, [words]);
}

export const foundText = (count: number, first: string): string =>
  `${count === 1 ? "1 match" : `${count} matches`}, ${first}`;

/** An id may hold no space. */
export const optionIdOf = (list: string, key: string): string =>
  `${list}-${encodeURIComponent(key)}`;

/** Once in each window. */
export function Announcer() {
  const { text, n } = useStore(said);
  return (
    <p className="visually-hidden" aria-live="polite" data-announcer="">
      {/* A new element each time: the same words twice are told twice. */}
      {text !== "" && <span key={n}>{text}</span>}
    </p>
  );
}

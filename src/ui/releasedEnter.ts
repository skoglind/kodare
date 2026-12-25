import { useRef, type KeyboardEvent } from "react";

/**
 * For a button that gives the focus to a terminal: Enter acts on its way up. A held one would go on in the terminal and
 * answer the question there.
 */
export function useReleasedEnter<E extends HTMLElement = HTMLButtonElement>(act: () => void) {
  const down = useRef(false);
  return {
    onKeyDown: (e: KeyboardEvent<E>) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      if (!e.repeat) down.current = true;
    },
    onKeyUp: (e: KeyboardEvent<E>) => {
      if (e.key !== "Enter" || !down.current) return;
      down.current = false;
      act();
    },
    onBlur: () => {
      down.current = false;
    },
  };
}

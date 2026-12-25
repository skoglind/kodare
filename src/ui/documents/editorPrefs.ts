import { createContext } from "react";
import { isLog } from "./ansi";
import { languageOf } from "../../state/languages";

export const DocumentsPlace = createContext<"panel" | "window">("panel");

export const wrapsByDefault = (name: string): boolean =>
  isLog(name) || ["markdown", null].includes(languageOf(name));

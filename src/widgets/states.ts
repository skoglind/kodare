import { ageText } from "../ui/common/age";

export const NOT_REPOSITORY_TEXT = "Not a Git repository";
export const GIT_MISSING_TEXT = "Git not found";

export const updatedText = (ageMs: number): string => `Updated ${ageText(Math.max(0, ageMs))}`;

export const readText = (ageMs: number): string => `Read ${ageText(Math.max(0, ageMs))}.`;

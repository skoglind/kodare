export type DialogTone = "info" | "warning" | "danger";

export function dialogToneClass(tone: DialogTone): string {
  return `dialog-card dialog-card--${tone}`;
}

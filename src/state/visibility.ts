export const documentVisible = (): boolean =>
  typeof document === "undefined" || document.visibilityState !== "hidden";

/** Returns the function that stops it. */
export const onVisibilityChange = (run: () => void): (() => void) => {
  if (typeof document === "undefined") return () => undefined;
  document.addEventListener("visibilitychange", run);
  return () => document.removeEventListener("visibilitychange", run);
};

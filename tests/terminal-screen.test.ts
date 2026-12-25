// @vitest-environment node
// A terminal that is shown again is drawn from the app's own model of its screen, which copies xterm.js. Another version of
// either is compared before it is used.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { COMPARED_FILE, versionsInUse } from "./terminal-screen/versions";

it("the model of the screen was compared with the xterm.js in use", () => {
  const compared: unknown = JSON.parse(readFileSync(COMPARED_FILE, "utf8"));
  const inUse = versionsInUse();
  expect(inUse, "run `npm run test:screen`: it writes the versions when nothing differs").toEqual(
    compared,
  );
  expect(inUse["alacritty_terminal in the app"]).toBe(
    inUse["alacritty_terminal in the comparison"],
  );
});

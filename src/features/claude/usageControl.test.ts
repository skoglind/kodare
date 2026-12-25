// @vitest-environment node
import { expect, it } from "vitest";
import * as sample from "../../ipc/contract.sample";
import type { UsageControlView } from "../../ipc/types";
import { goesOnByItself } from "./usageControl";

const VIEW: UsageControlView = sample.usageControl;

it("goes on by itself: only what is told to at a known time, or when the computer has room", () => {
  const held = { until: 1, action: "resume", due: false, computer: false } as const;
  const goes = (over: object | null) =>
    goesOnByItself({ ...VIEW, held: over && { ...held, ...over } });
  expect(goes({})).toBe(true);
  expect(goes({ due: true })).toBe(true);
  expect(goes({ until: null, computer: true })).toBe(true);
  expect(goes({ until: null })).toBe(false);
  expect(goes({ action: "ask" })).toBe(false);
  expect(goes({ action: "nothing" })).toBe(false);
  expect(goes(null)).toBe(false);
  expect(goesOnByItself(undefined)).toBe(false);
});

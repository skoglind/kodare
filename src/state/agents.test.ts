import { expect, it } from "vitest";
import { agents } from "../ipc/contract.sample";
import { AGENTS } from "./agents";

it("knows the agents the backend knows, and what they can do", () => {
  expect(AGENTS).toEqual(agents);
});

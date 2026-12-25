import { expect, it } from "vitest";
import type { UntoldId } from "../../ipc/types";
import { createAnswerTelling } from "./answerTelling";

const START = Date.parse("2026-12-23T12:00:00.400Z");
const NOW = "2026-12-23T12:00:00Z";
const EARLIER = "2026-12-22T09:00:00Z";

function setup(waiting: UntoldId[] = []) {
  const queue = {
    items: waiting,
    subscribe: () => () => undefined,
    given: [] as UntoldId[],
    waiting: () => queue.items,
    told: () => queue.given,
    cancel: () => void (queue.items = []),
  };
  return { queue, telling: createAnswerTelling(queue, START) };
}
const answer = (answeredAt: string, version = 1) => ({ id: "DEC-000012", version, answeredAt });

it("an answer has been told only when Rust says so", () => {
  const { queue, telling } = setup([{ id: "DEC-000012", version: 1 }]);
  expect(telling.of("p1", answer(EARLIER))).toBe("waiting");
  expect(telling.of("p1", answer(EARLIER, 2))).toBeNull();
  queue.items = [];
  expect(telling.of("p1", answer(EARLIER))).toBeNull();
  queue.given = [{ id: "DEC-000012", version: 1 }];
  expect(telling.of("p1", answer(EARLIER))).toBe("told");
  expect(telling.of("p1", answer(EARLIER, 2))).toBeNull();
});

it("one just saved, which Rust has not looked at yet, will be told; of an earlier one nothing is claimed", () => {
  const { telling } = setup();
  expect(telling.of("p1", answer(NOW))).toBe("willBe");
  expect(telling.of("p1", answer(EARLIER))).toBeNull();
});

it("what the user skipped was not told", () => {
  const { telling } = setup([{ id: "DEC-000012", version: 1 }]);
  telling.cancel("p1");
  expect(telling.of("p1", answer(NOW))).toBe("skipped");
});

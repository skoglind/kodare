import { readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { SPEC_SECONDS, shardCount, shardSpecs } from "../e2e/shards";
import { root } from "./helpers/repo";

it("every spec file is in exactly one shard", () => {
  const specs = readdirSync(join(root, "e2e/specs"))
    .filter((f) => f.endsWith(".e2e.ts"))
    .map((f) => f.slice(0, -".e2e.ts".length));
  for (const count of [1, 2, 3, 4])
    expect(shardSpecs(count).flat().sort(), `${count} shards; a new spec: SPEC_SECONDS`).toEqual(
      specs.sort(),
    );
});

it("the shards take about as long as each other", () => {
  const totals = shardSpecs(3).map((s) =>
    s.reduce((sum, name) => sum + SPEC_SECONDS[name]! + 4, 0),
  );
  expect(Math.max(...totals) - Math.min(...totals)).toBeLessThan(15);
});

it("four shards for a full run; one for named specs, other displays and E2E_SHARDS=1", () => {
  const run = ["node", "wdio", "run", "e2e/wdio.conf.ts"];
  expect(shardCount(run, {})).toBe(4);
  expect(shardCount(run, { E2E_SHARDS: "1" })).toBe(1);
  expect(shardCount(run, { E2E_SHARDS: "2", E2E_DISPLAY: "x11" })).toBe(2);
  expect(shardCount(run, { E2E_DISPLAY: "gnome" })).toBe(1);
  expect(shardCount(run, { E2E_SHARDS: "3", E2E_DISPLAY: "host" })).toBe(1);
  expect(shardCount([...run, "--spec", "m7"], { E2E_SHARDS: "3" })).toBe(1);
  expect(shardCount([...run, "--spec=m7"], {})).toBe(1);
  expect(() => shardCount(run, { E2E_SHARDS: "all" })).toThrow("E2E_SHARDS");
});

// Run by tests/frozenPrototypeRuntime.test.ts: freezes Object.prototype like Tauri's
// `freezePrototype` and draws one diagram of each type with Mermaid (13 needs no DOM). Prints JSON:
// what was drawn and what failed.
import { DIAGRAMS } from "./diagrams.ts";

Object.freeze(Object.prototype); // exactly what Tauri injects

const { default: mermaid } = await import("mermaid");
mermaid.initialize({ startOnLoad: false, securityLevel: "strict" });
const drawn = [];
const failures = [];
for (const [name, source] of Object.entries(DIAGRAMS)) {
  try {
    const { svg } = await mermaid.render(`probe-${name}`, source);
    if (svg.startsWith("<svg")) drawn.push(name);
  } catch (e) {
    failures.push({ step: `draw ${name}`, error: String(e) });
  }
}
console.log(JSON.stringify({ drawn, failures }));

// Node's global navigator has the host's platform ("MacIntel" on a macOS runner), which would load
// the macOS shortcut tables when src/state/platform.ts is imported.
if (globalThis.navigator) {
  Object.defineProperty(globalThis.navigator, "platform", {
    value: "Linux x86_64",
    configurable: true,
  });
}

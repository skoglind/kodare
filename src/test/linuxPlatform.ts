// The `unit` project's tests run as Linux (TASK-000023): src/ui/platform.ts reads navigator.platform when it is
// imported, and Node (21 and newer) has a global navigator whose platform is the host's — "MacIntel" on a macOS
// runner, which would load the macOS shortcut tables. jsdom's navigator (the `dom` project) already says "".
if (globalThis.navigator) {
  Object.defineProperty(globalThis.navigator, "platform", {
    value: "Linux x86_64",
    configurable: true,
  });
}

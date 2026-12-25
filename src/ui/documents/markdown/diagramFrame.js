// The one script of the sealed page that Mermaid runs in. `page.rs` serves the page with it, and `mermaidFrame.ts` opens it.
// The first message brings Mermaid's own script and a port; on the port each diagram's text comes in, and its SVG or why
// there is none goes back.
addEventListener(
  "message",
  ({ data: script, ports: [port] }) => {
    const element = document.createElement("script");
    element.textContent = script;
    document.body.append(element);
    let theme = null;
    let drawings = 0;
    port.onmessage = async ({ data }) => {
      try {
        if (data.theme !== theme) {
          mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: data.theme });
          theme = data.theme;
        }
        const { svg } = await mermaid.render(`${data.name}-${++drawings}`, data.source);
        port.postMessage({ svg });
      } catch (e) {
        port.postMessage({ error: e instanceof Error ? e.message : String(e) });
      }
    };
  },
  { once: true },
);

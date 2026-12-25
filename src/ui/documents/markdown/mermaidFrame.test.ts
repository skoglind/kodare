// What the frame may do is the browser's to say (`e2e/specs/page-limits.e2e.ts` tries it): here is what it is asked to be.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeFrame, drawInFrame } from "./mermaidFrame";

const frames = () => document.querySelectorAll("iframe");

type Asked = { theme: string; source: string; name: string };
/** Mermaid's part, in whatever frame there is. */
let mermaid: (asked: Asked) => unknown;

describe("the frame that Mermaid runs in", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    mermaid = ({ theme, source }) => ({ svg: `${theme} ${source}` });
    const postMessage = (script: unknown, _origin: string, [port]: MessagePort[]) => {
      expect(script).toBe("mermaid's script");
      port!.onmessage = ({ data }: MessageEvent<Asked>) => {
        const answer = mermaid(data);
        if (answer) port!.postMessage(answer);
      };
    };
    vi.spyOn(HTMLIFrameElement.prototype, "contentWindow", "get").mockReturnValue({
      postMessage,
    } as unknown as Window);
    vi.spyOn(document.body, "append").mockImplementation((frame) => {
      document.body.appendChild(frame as Node);
      (frame as Node).dispatchEvent(new Event("load"));
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("mermaid's script")),
    );
  });
  afterEach(() => {
    closeFrame();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("is Kodare's sealed page, with scripts only, unseen and unheard", async () => {
    await drawInFrame("a", "dark", "graph TD;A");
    const frame = frames()[0]!;
    expect(frame.src).toBe("kodare-page://localhost/diagrams/frame");
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("aria-hidden")).toBe("true");
    expect(frame.style.visibility).toBe("hidden");
  });

  it("goes when nothing is drawn for a while, or a drawing takes too long", async () => {
    await drawInFrame("a", "dark", "x");
    vi.advanceTimersByTime(30_000);
    expect(frames().length).toBe(0);
    mermaid = () => null;
    const said = expect(drawInFrame("a", "dark", "x")).rejects.toThrow("it took too long");
    vi.advanceTimersByTime(30_000);
    await said;
    expect(frames().length).toBe(0);
  });
});

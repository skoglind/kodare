// The Program Status Protocol (OSC 7501): programs tell the terminal whether they work, ask or are done. The backend reads the
// reports (`pty/screen/status.rs`); a program that first asks whether they are understood is answered here while a page is there.
import type { Terminal } from "@xterm/xterm";

/** The same as `ANSWER` in `status.rs`. */
const ANSWER =
  "\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\x1b\\";

export function answerStatusQuery(t: Pick<Terminal, "parser" | "input">): void {
  t.parser.registerOscHandler(7501, (data) => {
    if (data.trim() === "?") t.input(ANSWER, false);
    return true;
  });
}

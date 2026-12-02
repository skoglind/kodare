// KODARE_TEST_BUSY=1 (T-INV-70): a setup file that makes the DOM tests run as on a busy machine. Every reading of the
// clock is 6 ms after the one before, so React's scheduler (5 ms frames) yields after every task, as it does when the
// CPU is contended: what a test does in between (a `waitFor` passing on a commit whose effects have not run) shows
// up on every run instead of now and then. Not for the gate (time-based code sees the clock race).
const now = performance.now.bind(performance);
let skew = 0;
performance.now = () => now() + (skew += 6);

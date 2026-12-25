// A setup file (KODARE_TEST_BUSY=1): each clock reading is 6 ms after the last, so React's
// scheduler (5 ms frames) yields after every task, as on a contended CPU. Not for the gate:
// time-based code sees the clock race.
const now = performance.now.bind(performance);
let skew = 0;
performance.now = () => now() + (skew += 6);

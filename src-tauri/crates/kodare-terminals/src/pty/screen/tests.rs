//! What a comparison with xterm.js cannot say (`tests/terminal-screen/compare.mjs`): limits, time and hostile bytes.

use std::time::{Duration, Instant};

use super::Screen;

fn rows(screen: &mut Screen) -> Vec<String> {
    screen.text().split('\n').map(str::to_owned).collect()
}

fn screen(output: &str) -> Screen {
    let mut screen = Screen::with_scrollback(20, 4, 50);
    assert_eq!(screen.feed(output.as_bytes()), b"");
    screen
}

/// What a new screen of the same size shows after the snapshot.
fn attached(from: &mut Screen) -> Screen {
    let (columns, rows) = from.size();
    let mut to = Screen::with_scrollback(columns as u16, rows as u16, from.scrollback);
    let _ = to.feed(&from.snapshot());
    to
}

#[test]
fn a_snapshot_gives_the_same_screen() {
    let output =
        "one\r\n\x1b[1;31mtwo\x1b[m\r\n\x1b]2;title\x07\x1b[?1049h\x1b[2;3H\u{1f600}e\u{301}";
    let mut first = screen(output);
    let mut second = attached(&mut first);
    assert_eq!(rows(&mut first), ["", "  \u{1f600}e\u{301}", "", ""]);
    assert_eq!(rows(&mut second), rows(&mut first));
    assert_eq!(second.title(), "title");
    assert_eq!(second.snapshot(), first.snapshot());
    for screen in [&mut first, &mut second] {
        assert_eq!(screen.feed(b"\x1b[?1049l\x1b[6n"), b"\x1b[3;1R");
        assert_eq!(rows(screen), ["one", "two", "", ""]);
    }
}

#[test]
fn a_cut_sequence_and_character_are_whole_after_the_snapshot() {
    for (before, after, shows) in [
        ("a\x1b[3", "1mb", "ab"),
        ("a\x1b]2;ti", "tle\x07b", "ab"),
        ("a\x1b", "[2Cb", "a  b"),
    ] {
        let mut first = screen(before);
        let mut second = attached(&mut first);
        let _ = second.feed(after.as_bytes());
        assert_eq!(rows(&mut second)[0], shows, "{before:?}");
    }
    let mut first = Screen::new(20, 4);
    let _ = first.feed(&"…".as_bytes()[..2]);
    let mut second = attached(&mut first);
    let _ = second.feed(&"…".as_bytes()[2..]);
    assert_eq!(rows(&mut second)[0], "…");
}

#[test]
fn a_string_without_an_end_is_not_kept() {
    for start in [
        "\x1b]2;", "\x1bP", "\x1bP$q", "\x1b_", "\x1b[", "\x1b[1", "\x1b(", "\x1b ",
    ] {
        let mut screen = screen("\x1b]2;before\x07");
        let fill = if start.ends_with(['(', ' ']) {
            " "
        } else {
            "1"
        };
        for _ in 0..20 {
            let _ = screen.feed(format!("{start}{}", fill.repeat(1_000)).as_bytes());
            // The same string goes on.
            let _ = screen.feed(fill.repeat(20_000).as_bytes());
        }
        assert!(screen.input.unfinished().count() < 20_000, "{start:?}");
        // The rest is ignored, also by the one that gets the snapshot, and then it works again.
        let mut second = attached(&mut screen);
        for screen in [&mut screen, &mut second] {
            let _ = screen.feed(b"11\x1b\\\x1bc\x1b]8;;http://a\x07ok");
            assert_eq!(rows(screen)[0], "ok", "{start:?}");
            assert_eq!(screen.title(), "before", "{start:?}");
        }
    }
}

#[test]
fn a_snapshot_has_a_limit() {
    // One link in every second cell: a few bytes of output for each, thousands in the snapshot.
    let address = "x".repeat(10_000);
    let mut screen = Screen::new(200, 50);
    let dotted = format!(
        "\x1b]8;;http://{address}\x07{}\x1b]8;;\x07\r\n",
        "x\x1b[C".repeat(100)
    );
    for _ in 0..200 {
        let _ = screen.feed(dotted.as_bytes());
    }
    let snapshot = screen.snapshot();
    assert!(snapshot.len() < 17 << 20, "{}", snapshot.len());
    let mut second = attached(&mut screen);
    assert_eq!(rows(&mut second), rows(&mut screen));
}

/// Few bytes that ask for much work. Each would take minutes if it were carried out as it says.
#[test]
fn short_sequences_do_not_take_long() {
    let mut screen = Screen::new(200, 50);
    let start = Instant::now();
    for sequence in [
        "x\x1b[65535b",
        "\x1b[3g\x1b[;200H\x1b[65535Z",
        "\x1b[3g\r\x1b[65535I",
        "\x1b[65535@\x1b[65535P\x1b[65535X",
        "\x1b[H\x1b[65535L\x1b[65535M\x1b[65535S\x1b[65535T",
        "\x1b[?1049h\x1b[?1049l",
    ] {
        let _ = screen.feed(sequence.repeat(100).as_bytes());
    }
    assert!(
        start.elapsed() < Duration::from_secs(5),
        "{:?}",
        start.elapsed()
    );
}

/// xorshift64*: a failing case reproduces from its seed.
struct Random(u64);

impl Random {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_f491_4f6c_dd1d)
    }

    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }

    /// Text, sequences with and without sense, and any bytes.
    fn piece(&mut self, to: &mut Vec<u8>) {
        match self.below(6) {
            0 => to.extend((0..self.below(9)).map(|_| self.next() as u8)),
            1 => to.extend(vec![b'a' + self.below(26) as u8; self.below(40)]),
            2 | 3 => {
                let mut number = || ["", "65535", "1", "2", "3", "5", "8", "13"][self.below(8)];
                let (a, b) = (number(), number());
                let last = b"@ABCDEFGHIJKLMPSTXZ`abdefgnrsuJKHr"[self.below(34)] as char;
                to.extend(format!("\x1b[{a};{b}{last}").bytes());
            }
            _ => {
                let one = SEQUENCES.split(' ').nth(self.below(60)).unwrap_or("\r\n");
                to.extend(one.bytes());
            }
        }
    }
}

/// Between spaces.
const SEQUENCES: &str = "\
    \r \n \t \x08 \x0e \x0f \x18 漢 \u{301} \u{1f600} \u{9b} \x1b7 \x1b8 \x1bM \x1bD \x1bE \x1bH \x1bc \x1b#8 \
    \x1b(0 \x1b(B \x1b)0 \x1bn \x1b\\ \x1b[!p \x1b]8;;http://a\x07 \x1b]8;id=1;b\x1b\\ \x1b]8;;\x07 \x1b]2;t \
    \x1bP$qr\x1b\\ \x1b_ \x1b]4;1;#fff;2;rgb:1/2/3\x07 \x1b]104\x07 \x1b[4h \x1b[4l \x1b[20h \x1b[?3h \
    \x1b[?6h \x1b[?6l \x1b[?7l \x1b[?7h \x1b[?45h \x1b[?47h \x1b[?47l \x1b[?1048h \x1b[?1048l \x1b[?1049h \
    \x1b[?1049l \x1b[?2004h \x1b[?2026h \x1b[?2026$p \x1b[m \x1b[1;7m \x1b[4:3m \x1b[38;5;200m \
    \x1b[48;2;1;2;3m \x1b[58:5:1m";

/// Nothing panics, and in every state a snapshot changes nothing and gives the same rows.
fn throw(seed: u64, pieces: usize) {
    let mut random = Random(seed * 2 + 1);
    let size = |random: &mut Random| (random.below(30) as u16, random.below(12) as u16);
    let (columns, rows) = size(&mut random);
    let mut screen = Screen::with_scrollback(columns, rows, random.below(20));
    for _ in 0..pieces {
        let mut bytes = Vec::new();
        for _ in 0..random.below(12) {
            random.piece(&mut bytes);
        }
        if random.below(3) == 0 && !bytes.is_empty() {
            bytes.truncate(random.below(bytes.len()));
        }
        let _ = screen.feed(&bytes);
        if random.below(4) == 0 {
            let (columns, rows) = size(&mut random);
            screen.resize(columns, rows);
        }
        if random.below(8) == 0 {
            let snapshot = screen.snapshot();
            assert_eq!(snapshot, screen.snapshot(), "seed {seed}");
            let mut second = attached(&mut screen);
            let same = self::rows(&mut second) == self::rows(&mut screen);
            assert!(
                same,
                "seed {seed}: {:?}",
                String::from_utf8_lossy(&snapshot)
            );
        }
    }
}

#[test]
fn random_bytes_never_panic() {
    (0..100).for_each(|seed| throw(seed, 40));
}

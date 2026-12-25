// Short outputs for compare.mjs, in the format of the recordings: what programs write that no recording has, where
// alacritty_terminal and xterm.js do not agree by themselves.

/** Texts, lists of bytes and `{resize: [cols, rows]}`. */
function output([cols, rows], ...pieces) {
  const line = (p) =>
    p.resize
      ? p
      : { b: Buffer.from(typeof p === "string" ? p : Uint8Array.from(p)).toString("base64") };
  return [{ size: [cols, rows] }, ...pieces.map(line)].map((l) => JSON.stringify(l)).join("\n");
}

/** `n` lines, longer than 20 columns when `long`. */
const lines = (n, long = false) =>
  Array.from(
    { length: n },
    (_, i) => `line ${i}${long ? " that goes on and on in the next row" : ""}`,
  ).join("\r\n");

const small = [20, 6];

export const cases = [
  [
    "broken UTF-8 and control characters above U+0080",
    output(
      small,
      [
        0x46, 0xf6, 0x6c, 0x6a, 0x20, 0xe2, 0x80, 0x20, 0xc0, 0xaf, 0xed, 0xa0, 0x80, 0xff, 0x7f,
        0x2e,
      ],
      "\ufeffa\u009b31mred\u0085next\u0084down\u009dtitle\u009cx\u0080y\u008dz\r\n",
      "\x1b[3\u00e5mA\x1b\u00e5B\x1b[1\x07;4mC",
    ),
  ],
  [
    "strings",
    output(
      small,
      "\x1b]0; a;b ;c;d;e;f;g;h;i;j;k;l;m;n;o;p;q \x07one\x1b]2;kept\x1b\\two\x1b]2;cancelled\x18three",
      "\x1b]8;;http://a/?x;y=1;z\x1b\\link\x1b]8;;\x07 \x1b]8;id=1;http://b\x07b\x1b]8;x\x07c\x1b]8;;\x07\r\n",
      "\x1b_plain\x1b\\1\x1bXwith \u00e5 out\x1b\\2\x1bPq~~\x1b\\3\x1b]1337;File=:AAAA\x074\x1b^x\x075\x1b\\",
      `\x1b]2;${"long".repeat(300)}\x07\x1b]2;last\x07`,
    ),
  ],
  [
    "repeat",
    output(
      small,
      "ab\x1b[3b\x1b[2bc\x1b[Cd\x1b[b\r\n\u6f22\x1b[4b\x1b(0x\x1b[30b\x1b(B\r\ne\u0301\x1b[2b \x1b[5b.",
    ),
  ],
  [
    "region",
    output(
      small,
      `${lines(4, true)}\x1b[2;4r\x1b[3;5H\x1b[9A^\x1b[9Bv\x1b[6;1H\x1b[2A<\x1b[1;1H\x1b[B>\x1b[44m`,
      "\x1b[3;3H\x1b[L\x1b[2;3H\x1b[2M\x1b[2S\x1b[T\x1b[2;1H\x1bM\x1b[4;1H\nx\x1b[6;1H\ny\x1b[m",
      "\x1b[?6h\x1b[2;2Ho\x1b[Cp\x1b[?6l\x1b[9;12r\x1b[5;2r\x1b[r\x1b[6;1Hz\n\n\x1bD\x1bE.",
    ),
  ],
  [
    "tabs",
    output(
      small,
      "\ta\tb\tc\x1b[2Zd\r\x1b[3g\x1b[5C\x1bH\x1b[4C\x1bH\r\te\tf\tg\r\x1b[2Ih\x1b[Zi\x1b[9Zj",
      { resize: [30, 6] },
      "\r\tk\tl\tm\tn",
    ),
  ],
  [
    "screens",
    output(
      small,
      `${lines(9)}\x1b[31m\x1b[2;3H\x1b[?1048h\x1b[4;4H\x1b[?47h\x1b[42mother\x1b7\x1b[?1048l*\x1b[?47l+`,
      "\x1b[?1048l-\x1b[m\x1b[?1049h\x1b[2;5r\x1b[3g\x1b[5;5Hx\x1b[?1049h\x1b[?1049l=\x1b[?1049l#\x1b[2;2H",
      "\x1b(0qq\x1b7\x1b(Bqq\x1b8qq\x0eqq\x1b)0qq\x0fqq",
    ),
  ],
  [
    "modes",
    output(
      small,
      "text\x1b[?3;4l\x1b[?3h more\x1b[20ha\nb\x1b[20lc\nd\x1b[?12l\x1b[?25l\x1b[?1002h\x1b[?1006h",
      "\x1b[4;21mstrong\x1b[2;4r\x1b[?1h\x1b=\x1b[?7l\x1b[4h\x1b[?2004h\x1b[?45h\x1b[!pafter\x1b[?66h",
      "\x1b[?12h\x1b[?25l\x1b[?2026h\x1bcreset\x1b#8in\x1b[?7l\x1b[1;20H\u6f22\u6f22!\x1b[?7h\u6f22!",
    ),
  ],
  [
    "questions",
    output(
      small,
      "\x1b[c\x1b[0c\x1b[1c\x1b[>c\x1b[>0c\x1b[=c\x1b[5n\x1b[6n\x1b[?6n\x1b[3;4H\x1b[6n\x1b[?1;2h\x1b[?1$p",
      [1, 2, 3, 6, 7, 8, 9, 12, 25, 45, 47, 66, 67, 1000, 1002, 1003, 1004, 1005, 1006, 1015, 1016]
        .concat([1047, 1048, 1049, 2004, 2026, 2027, 65535, 99999999])
        .map((m) => `\x1b[?${m}$p\x1b[${m}$p`)
        .join(""),
      '\x1b[4;20h\x1b[4$p\x1b[20$p\x1bP$q"q\x1b\\\x1bP$q"p\x1b\\\x1b[2;5r\x1bP$qr\x1b\\\x1bP$qm\x1b\\\x1bP$q q\x1b\\',
      "\x1b[?12l\x1bP$q q\x1b\\\x1bP$qx\x1b\\\x1bP$qm\x18\x1b[?1004h\x1b[>q\x1b[?u\x1b[18t\x1b[1;1H12345678901234567890\x1b[6n",
    ),
  ],
  [
    "past the last column",
    output(
      small,
      "12345678901234567890\x1b[Ja\x1b[1;1H12345678901234567890\x1b7\x1b8b\r\n12345678901234567890\x1bMc",
      "\x1b[1;20Hx\x1b[Kd\x1b[1;20Hx\x1b[Ze\x1b[1;20Hx\x1b[Pf\x1b[1;20Hx\bg\x1b[1;20Hx\th\x1b[1;20Hx\x1b[1K.",
      "\x1b[4h\x1b[2;3Hins\u6f22ert\x1b[2;18H\u6f22\x1b[2;1Hi\x1b[4l\x1b[3;1H\u6f22\u6f22\x1b[3;2Hx\x1b[3;3Hy\x1b[1J",
    ),
  ],
  [
    "sizes",
    output(
      small,
      `${lines(3, true)}\r\n12345678901234567890`,
      { resize: [30, 6] },
      "a\r\n12\x1b[2;4r",
      { resize: [30, 6] },
      "\x1b[4;1H\nb",
      { resize: [12, 4] },
      `c\r\n${lines(9, true)}\r\n$ `,
      { resize: [25, 8] },
      "d",
      { resize: [10, 3] },
      "e",
    ),
  ],
  [
    "sizes of the alternate screen",
    output(
      small,
      `${lines(4, true)}\x1b[?1049h${lines(5)}\r\n12345678901234567890`,
      { resize: [30, 8] },
      "a\x1b[2;4r",
      { resize: [12, 8] },
      "b",
      { resize: [12, 3] },
      "c\x1b[?1049ld",
    ),
  ],
  // With room below for the rows that come: without, xterm.js drops the one above the last.
  ...[
    [2, 16],
    [9, 6],
  ].map(([n, rows]) => [
    `sizes with long lines below the cursor, ${rows} rows`,
    output(
      [20, rows],
      `${lines(n)}\x1b[2;1H${"-".repeat(18)}\r\n> \r\n${"=".repeat(18)}\r\n  one two   \u6f22\u6f22\u6f22\x1b[3;3H`,
      { resize: [15, rows] },
      "a\x1b[Bb",
      { resize: [9, rows] },
      "c\x1b[Ad",
      { resize: [24, rows + 1] },
      "e\r\nf",
    ),
  ]),
];

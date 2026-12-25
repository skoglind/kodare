//! The state of a terminal as escape sequences: the rows are written as text, so that a new terminal wraps and scrolls
//! them as this one did, then the cursor, margins and modes.

use std::fmt::Write as _;

use alacritty_terminal::grid::{Dimensions, Grid};
use alacritty_terminal::index::{Column, Line, Point};
use alacritty_terminal::term::cell::{Cell, Flags};
use alacritty_terminal::term::TermMode;
use alacritty_terminal::vte::ansi::{
    CharsetIndex, Color, CursorShape, NamedColor, StandardCharset,
};

use super::terminal::{last_written, Margins, Saved, Terminal, SPACE};
use super::{BAR_CURSOR, BLOCK_CURSOR, SCROLLBACK, UNDERLINE_CURSOR};

/// Bytes of rows. 5,000 full lines with a colour of its own for every word are 2 MB; but each cell may have a style and
/// a link of its own, and one link in the output can be in thousands of cells.
const LONGEST: usize = 16 << 20;
/// What is written when it would be longer: lines above the screen, and whether with links. The last one is never too
/// long: a screen has its limits.
const SHORTER: [(usize, bool); 3] = [(SCROLLBACK, false), (SCROLLBACK / 4, false), (0, false)];

/// What a cell shows.
pub fn shown(c: char) -> char {
    if c == SPACE {
        ' '
    } else {
        c
    }
}

pub(super) fn write(t: &Terminal, normal: &Grid<Cell>, alternate: Option<&Grid<Cell>>) -> String {
    let whole = Writer::new(t, usize::MAX, true).state(normal, alternate, LONGEST);
    let mut shorter = SHORTER.iter().enumerate();
    let mut state = whole;
    while state.is_none() {
        let Some((i, (lines, links))) = shorter.next() else {
            break;
        };
        let longest = if i + 1 == SHORTER.len() {
            usize::MAX
        } else {
            LONGEST
        };
        state = Writer::new(t, *lines, *links).state(normal, alternate, longest);
    }
    state.unwrap_or_default()
}

const STYLE: Flags = Flags::from_bits_truncate(
    Flags::INVERSE.bits()
        | Flags::BOLD.bits()
        | Flags::ITALIC.bits()
        | Flags::DIM.bits()
        | Flags::HIDDEN.bits()
        | Flags::STRIKEOUT.bits()
        | Flags::ALL_UNDERLINES.bits(),
);
const STYLES: [(Flags, &str); 11] = [
    (Flags::BOLD, ";1"),
    (Flags::DIM, ";2"),
    (Flags::ITALIC, ";3"),
    (Flags::UNDERLINE, ";4"),
    (Flags::DOUBLE_UNDERLINE, ";4:2"),
    (Flags::UNDERCURL, ";4:3"),
    (Flags::DOTTED_UNDERLINE, ";4:4"),
    (Flags::DASHED_UNDERLINE, ";4:5"),
    (Flags::INVERSE, ";7"),
    (Flags::HIDDEN, ";8"),
    (Flags::STRIKEOUT, ";9"),
];
const NO_COLOUR: Color = Color::Named(NamedColor::Background);

/// Nothing was written here, and nothing shows.
fn is_blank(c: &Cell) -> bool {
    c.c == ' '
        && !c
            .flags
            .intersects(STYLE | Flags::WIDE_CHAR | Flags::WIDE_CHAR_SPACER)
        && c.extra.is_none()
}

struct Writer<'a> {
    terminal: &'a Terminal,
    /// Of the scrollback.
    lines: usize,
    links: bool,
    out: String,
    /// How the reader writes now.
    pen: Cell,
    /// In origin mode the reader counts from the top of this region and does not leave it.
    region: Option<(usize, usize)>,
    /// The reader takes small letters for lines.
    drawing: bool,
}

/// `write!` to a `String` does not fail.
macro_rules! put {
    ($self:ident, $($format:tt)*) => {
        let _ = write!($self.out, $($format)*);
    };
}

impl<'a> Writer<'a> {
    fn new(terminal: &'a Terminal, lines: usize, links: bool) -> Self {
        Self {
            terminal,
            lines,
            links,
            out: String::new(),
            pen: Cell::default(),
            region: None,
            drawing: false,
        }
    }

    /// None: the rows are longer than `longest`.
    fn state(
        mut self,
        normal: &Grid<Cell>,
        alternate: Option<&Grid<Cell>>,
        longest: usize,
    ) -> Option<String> {
        let t = self.terminal;
        self.out.push_str("\x1bc");
        if !self.rows(normal, longest) {
            return None;
        }
        self.saved(normal, &t.saved[0]);
        if let Some(alternate) = alternate {
            self.margins(normal, &t.normal_margins);
            // Its place decides what a new size does to the rows.
            self.cursor(normal);
            // It is filled with the background colour in use.
            self.pen(&Cell::default());
            self.out.push_str("\x1b[?1047h\x1b[H");
            if !self.rows(alternate, longest) {
                return None;
            }
            self.saved(alternate, &t.saved[1]);
        }
        let g = alternate.unwrap_or(normal);
        self.margins(g, &t.margins);
        if t.term.mode().contains(TermMode::ORIGIN) {
            self.out.push_str("\x1b[?6h");
            self.region = Some(t.margins.region);
        }
        self.modes();
        // Restoring the cursor changes the charset in use but not what G0 to G3 are.
        let used = g.cursor.charsets[CharsetIndex::G0];
        let restored = used != t.charsets[t.charset];
        let saved = &t.saved[usize::from(alternate.is_some())];
        if restored && saved.charset == used {
            self.charsets(t.charsets);
            self.out.push_str("\x1b8");
            self.drawing = used != StandardCharset::Ascii;
            self.cursor(g);
        } else {
            self.cursor(g);
            let mut charsets = t.charsets;
            charsets[t.charset] = used;
            self.charsets(charsets);
        }
        if t.term.mode().contains(TermMode::INSERT) {
            self.out.push_str("\x1b[4h");
        }
        if t.synchronized {
            self.out.push_str("\x1b[?2026h");
        }
        // Last: any sequence after it ends what a combining character may join.
        if t.printed {
            self.last_character(g);
        }
        Some(self.out)
    }

    fn modes(&mut self) {
        let t = self.terminal;
        let mode = |m| t.term.mode().contains(m);
        for (on, sequence) in [
            (mode(TermMode::APP_CURSOR), "\x1b[?1h"),
            (mode(TermMode::APP_KEYPAD), "\x1b="),
            (mode(TermMode::BRACKETED_PASTE), "\x1b[?2004h"),
            (mode(TermMode::FOCUS_IN_OUT), "\x1b[?1004h"),
            (!mode(TermMode::SHOW_CURSOR), "\x1b[?25l"),
            (!mode(TermMode::LINE_WRAP), "\x1b[?7l"),
            (mode(TermMode::LINE_FEED_NEW_LINE), "\x1b[20h"),
            (t.reverse_wrap, "\x1b[?45h"),
            (!t.cursor_blinks, "\x1b[?12l"),
        ] {
            if on {
                self.out.push_str(sequence);
            }
        }
        for mode in [t.mouse, t.mouse_encoding] {
            if mode != 0 {
                put!(self, "\x1b[?{mode}h");
            }
        }
        if let Some(style) = t.cursor_style {
            let steady = match style.shape {
                CursorShape::Underline => UNDERLINE_CURSOR,
                CursorShape::Beam => BAR_CURSOR,
                _ => BLOCK_CURSOR,
            };
            put!(self, "\x1b[{} q", steady - u8::from(style.blinking));
        }
        for (index, [r, g, b]) in &t.colours {
            match index {
                0..=255 => {
                    put!(self, "\x1b]4;{index};rgb:{r:04x}/{g:04x}/{b:04x}\x07");
                }
                _ => {
                    put!(self, "\x1b]{};rgb:{r:04x}/{g:04x}/{b:04x}\x07", index - 246);
                }
            }
        }
        if !t.title.is_empty() {
            put!(self, "\x1b]2;{}\x07", t.title);
        }
    }

    fn margins(&mut self, g: &Grid<Cell>, margins: &Margins) {
        let tabs = &margins.tabs[..g.columns()];
        if tabs.iter().enumerate().any(|(c, t)| *t != (c % 8 == 0)) {
            self.out.push_str("\x1b[3g");
            for c in (0..tabs.len()).filter(|c| tabs[*c]) {
                put!(self, "\x1b[{}G\x1bH", c + 1);
            }
        }
        let (top, bottom) = margins.region;
        if (top, bottom) != (0, g.screen_lines() - 1) {
            put!(self, "\x1b[{};{}r", top + 1, bottom + 1);
        }
    }

    fn go_to(&mut self, line: Line, column: Column) {
        let top = self.region.map_or(0, |(top, _)| top);
        let row = (line.0.max(0) as usize + 1).saturating_sub(top);
        put!(self, "\x1b[{row};{}H", column.0 + 1);
    }

    fn saved(&mut self, g: &Grid<Cell>, saved: &Saved) {
        let line = Line(
            (saved.line - g.history_size() as i32)
                .min(g.bottommost_line().0)
                .max(0),
        );
        let drawing = saved.charset != StandardCharset::Ascii;
        if line == 0 && saved.column == 0 && !drawing && saved.pen == Cell::default() {
            return;
        }
        self.go_to(line, Column(saved.column));
        self.pen(&saved.pen);
        self.out.push_str(if drawing {
            "\x1b(0\x1b7\x1b(B"
        } else {
            "\x1b7"
        });
    }

    fn cursor(&mut self, g: &Grid<Cell>) {
        let cursor = &g.cursor;
        let mut at = cursor.point;
        if cursor.input_needs_wrap && self.can_write(g, at) {
            // Only writing the last character of the row leaves the cursor past it.
            if g[at].flags.contains(Flags::WIDE_CHAR_SPACER) {
                at.column -= 1;
            }
            self.go_to(at.line, at.column);
            self.cell(&g[at]);
        } else {
            self.go_to(at.line, at.column);
        }
        self.pen(&cursor.template);
    }

    fn charsets(&mut self, charsets: [StandardCharset; 4]) {
        for (charset, to) in charsets.iter().zip(['(', ')', '*', '+']) {
            if *charset != StandardCharset::Ascii {
                put!(self, "\x1b{to}0");
            }
        }
        let used = self.terminal.charset;
        self.out.push_str(["", "\x0e", "\x1bn", "\x1bo"][used]);
        self.drawing = charsets[used] != StandardCharset::Ascii;
    }

    /// Writes the last character once more: a combining one may follow, and joins only what was just written.
    fn last_character(&mut self, g: &Grid<Cell>) {
        let Some(Point { line, column }) = last_written(g) else {
            return;
        };
        let wide = g[line][column].flags.contains(Flags::WIDE_CHAR);
        let cursor = &g.cursor;
        let after = cursor.point.column + usize::from(cursor.input_needs_wrap);
        // A new size can have put the cursor somewhere else.
        if !self.can_write(g, Point { line, column }) || column + 1 + usize::from(wide) != after {
            return;
        }
        self.go_to(line, column);
        if self.terminal.term.mode().contains(TermMode::INSERT) {
            // Out first: it goes in where it was.
            put!(self, "\x1b[{}P", 1 + u8::from(wide));
        }
        self.cell(&g[line][column]);
    }

    fn pen(&mut self, c: &Cell) {
        let p = &self.pen;
        let (link, open) = (c.hyperlink(), p.hyperlink());
        if p.fg != c.fg
            || p.bg != c.bg
            || (p.flags ^ c.flags).intersects(STYLE)
            || p.underline_color() != c.underline_color()
        {
            self.out.push_str("\x1b[0");
            for (flag, code) in STYLES {
                if c.flags.contains(flag) {
                    self.out.push_str(code);
                }
            }
            self.colour(c.fg, 30);
            self.colour(c.bg, 40);
            match c.underline_color() {
                Some(Color::Indexed(i)) => {
                    put!(self, ";58;5;{i}");
                }
                Some(Color::Spec(c)) => {
                    put!(self, ";58;2;{};{};{}", c.r, c.g, c.b);
                }
                _ => {}
            }
            self.out.push('m');
        }
        if self.links && link != open {
            match link.and_then(|l| self.terminal.links.get(&l)) {
                Some(("", address)) => {
                    put!(self, "\x1b]8;;{address}\x07");
                }
                Some((id, address)) => {
                    put!(self, "\x1b]8;id={id};{address}\x07");
                }
                None => self.out.push_str("\x1b]8;;\x07"),
            }
        }
        self.pen = c.clone();
    }

    fn colour(&mut self, c: Color, base: u8) {
        match c {
            Color::Named(n) if (n as usize) < 8 => {
                put!(self, ";{}", base + n as u8);
            }
            Color::Named(n) if (n as usize) < 16 => {
                put!(self, ";{}", base + 60 + n as u8 - 8);
            }
            Color::Named(_) => {}
            Color::Indexed(i) => {
                put!(self, ";{};5;{i}", base + 8);
            }
            Color::Spec(c) => {
                put!(self, ";{};2;{};{};{}", base + 8, c.r, c.g, c.b);
            }
        }
    }

    /// Whether the cell can be written once more, now that the modes are set.
    fn can_write(&self, g: &Grid<Cell>, at: Point) -> bool {
        let row = at.line.0.max(0) as usize;
        let reaches = self
            .region
            .is_none_or(|(top, bottom)| (top..=bottom).contains(&row));
        reaches && !(self.drawing && ('_'..='~').contains(&g[at].c))
    }

    fn cell(&mut self, c: &Cell) {
        self.pen(c);
        self.out.push(shown(c.c));
        self.out.extend(c.zerowidth().into_iter().flatten());
    }

    /// Every row from the oldest. False when they are longer than `longest`.
    fn rows(&mut self, g: &Grid<Cell>, longest: usize) -> bool {
        let first = g.history_size().min(self.lines) as i32;
        let (last, columns) = (g.bottommost_line().0, g.columns());
        let mut wrapped = false;
        // The row is made by a wrap, for a character with a background colour: all of it has that colour already.
        let mut tinted = false;
        for l in -first..=last {
            let row = &g[Line(l)];
            let wraps = l < last && row[Column(columns - 1)].flags.contains(Flags::WRAPLINE);
            let mut end = columns;
            // The background of the row's end, erased instead of written.
            let tail = Cell {
                bg: row[Column(columns - 1)].bg,
                ..Cell::default()
            };
            if !wraps {
                while end > 0 {
                    let c = &row[Column(end - 1)];
                    if c.bg != tail.bg || !is_blank(c) {
                        break;
                    }
                    end -= 1;
                }
                if wrapped {
                    end = end.max(1);
                }
            }
            let mut skipped = 0;
            for x in 0..end {
                let c = &row[Column(x)];
                // Cells nothing was written to stay so (not where a line wraps: only writing wraps).
                if !tinted
                    && x > 0
                    && x + 1 < end
                    && !(wraps && x + 2 >= end)
                    && is_blank(c)
                    && c.bg == NO_COLOUR
                {
                    skipped += 1;
                    continue;
                }
                if skipped > 0 {
                    put!(self, "\x1b[{skipped}C");
                    skipped = 0;
                }
                let wide_next = || g[Line(l + 1)][Column(0)].flags.contains(Flags::WIDE_CHAR);
                let left_free = c.flags.contains(Flags::LEADING_WIDE_CHAR_SPACER)
                    && wraps
                    && x + 1 == columns
                    && c.extra.is_none()
                    && wide_next();
                if !left_free && !c.flags.contains(Flags::WIDE_CHAR_SPACER) {
                    self.cell(c);
                }
            }
            if end < columns && (tinted || tail.bg != NO_COLOUR) {
                self.pen(&tail);
                self.out.push_str("\x1b[K");
            }
            if l < last && !wraps {
                self.pen(&Cell::default());
                self.out.push_str("\r\n");
            }
            if self.out.len() > longest {
                return false;
            }
            wrapped = wraps;
            tinted = wraps && g[Line(l + 1)][Column(0)].bg != NO_COLOUR;
        }
        true
    }
}

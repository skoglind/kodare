//! Carries out the program's output as xterm.js does, on the rows of `alacritty_terminal`'s `Term`. What `Term` does in
//! the same way is passed on; what it does otherwise, or does not know, is done here.

use std::collections::BTreeMap;
use std::mem;

use alacritty_terminal::event::VoidListener;
use alacritty_terminal::grid::{Dimensions, Grid, Row};
use alacritty_terminal::index::{Column, Line, Point};
use alacritty_terminal::term::cell::{Cell, Flags};
use alacritty_terminal::term::{Config, Term, TermMode};
use alacritty_terminal::vte::ansi::{
    Attr, CharsetIndex, ClearMode, CursorShape, CursorStyle, Handler, LineClearMode, Mode,
    NamedMode, NamedPrivateMode, PrivateMode, StandardCharset, TabulationClearMode,
};

use super::links::Links;
use super::status::{Records, ANSWER};
use super::widths;

/// A space the program wrote, against a cell it never wrote or erased: xterm counts the first as content when it wraps
/// lines anew. A character for private use, which no program writes.
pub(super) const SPACE: char = '\u{10fffd}';
/// Combining characters kept in a cell. The longest in use, the flags made of tags, have six.
const COMBINING: usize = 16;
/// Of `colours`, after the 256 numbered ones: text, background and cursor (OSC 10 to 12).
const SPECIAL: usize = 256;

pub const BLOCK_CURSOR: u8 = 2;
pub const UNDERLINE_CURSOR: u8 = 4;
pub const BAR_CURSOR: u8 = 6;

/// Where the cursor was saved, and how it wrote.
#[derive(Clone)]
pub(super) struct Saved {
    /// From the top of the scrollback, not of the screen: what scrolls after it moves the place.
    pub line: i32,
    pub column: usize,
    pub pen: Cell,
    pub charset: StandardCharset,
}

impl Default for Saved {
    fn default() -> Self {
        Self {
            line: 0,
            column: 0,
            pen: Cell::default(),
            charset: StandardCharset::Ascii,
        }
    }
}

/// The scroll region (first and last row) and tab stops: xterm has them per screen, `Term` once.
#[derive(Clone)]
pub struct Margins {
    pub region: (usize, usize),
    /// Never shorter than a row; those beyond it come back when the rows get longer.
    pub tabs: Vec<bool>,
}

impl Margins {
    fn new(columns: usize, rows: usize) -> Self {
        Self {
            region: (0, rows - 1),
            tabs: (0..columns).map(|c| c % 8 == 0).collect(),
        }
    }

    /// Every new size gives a stop at each eighth column after the last one there is.
    fn resize(&mut self, columns: usize, rows: usize) {
        self.region = (0, rows - 1);
        if self.tabs.len() <= columns {
            self.tabs.resize(columns + 1, false);
        }
        let last = (0..=columns).rev().find(|c| self.tabs[*c]).unwrap_or(0);
        for c in (last..columns).step_by(8) {
            self.tabs[c] = true;
        }
    }
}

pub struct Terminal {
    pub term: Term<VoidListener>,
    pub title: String,
    pub links: Links,
    /// Of the screen that is shown.
    pub margins: Margins,
    /// The normal screen's while the alternate one is shown.
    pub(super) normal_margins: Margins,
    /// The normal and the alternate screen's.
    pub(super) saved: [Saved; 2],
    /// G0 to G3 and the one in use.
    pub(super) charsets: [StandardCharset; 4],
    pub(super) charset: usize,
    /// The mouse modes (9, 1000, 1002, 1003) and encodings (1006, 1016) exclude each other: 0 or the mode's number.
    pub mouse: u16,
    pub mouse_encoding: u16,
    pub reverse_wrap: bool,
    pub synchronized: bool,
    pub(super) cursor_style: Option<CursorStyle>,
    pub cursor_blinks: bool,
    pub(super) colours: BTreeMap<usize, [u16; 3]>,
    /// The last thing done was to write a character: only then does a combining one join it, or `CSI b` repeat it.
    pub(super) printed: bool,
    pub(super) answers: Vec<u8>,
    pub(super) records: Records,
}

impl Terminal {
    pub(super) fn new(size: &impl Dimensions, scrollback: usize) -> Self {
        let config = Config {
            scrolling_history: scrollback,
            ..Config::default()
        };
        let margins = Margins::new(size.columns(), size.screen_lines());
        Self {
            term: Term::new(config, size, VoidListener),
            title: String::new(),
            links: Links::default(),
            normal_margins: margins.clone(),
            margins,
            saved: Default::default(),
            charsets: [StandardCharset::Ascii; 4],
            charset: 0,
            mouse: 0,
            mouse_encoding: 0,
            reverse_wrap: false,
            synchronized: false,
            cursor_style: None,
            cursor_blinks: true,
            colours: BTreeMap::new(),
            printed: false,
            answers: Vec::new(),
            records: Records::default(),
        }
    }

    /// `Term` has its new size; the rest follows.
    pub(super) fn resized(&mut self) {
        let (columns, rows) = (self.term.columns(), self.term.screen_lines());
        self.margins.resize(columns, rows);
        self.normal_margins.resize(columns, rows);
        for saved in &mut self.saved {
            saved.column = saved.column.min(columns - 1);
        }
    }

    fn mode(&self, mode: TermMode) -> bool {
        self.term.mode().contains(mode)
    }

    /// Of `saved`: the screen that is shown.
    fn shown(&self) -> usize {
        usize::from(self.mode(TermMode::ALT_SCREEN))
    }

    fn answer(&mut self, text: &str) {
        self.answers.extend(text.as_bytes());
    }
}

/// The cell that was written last, when the cursor has not moved since.
pub(super) fn last_written(g: &Grid<Cell>) -> Option<Point> {
    let at = g.cursor.point;
    let past = at.column.0 + usize::from(g.cursor.input_needs_wrap);
    let last = past.checked_sub(1)?;
    let spacer = g[at.line][Column(last)]
        .flags
        .contains(Flags::WIDE_CHAR_SPACER);
    let first = last.saturating_sub(usize::from(spacer));
    Some(Point::new(at.line, Column(first)))
}

/// Half a wide character that a change left becomes blank.
pub(super) fn mend(g: &mut Grid<Cell>, l: Line) {
    let last = g.last_column();
    let on = g[l][last].flags & Flags::WRAPLINE;
    let blank = |half: &mut Cell| {
        *half = Cell {
            bg: half.bg,
            ..Cell::default()
        };
    };
    let mut wide = false;
    for x in 0..=last.0 {
        let flags = g[l][Column(x)].flags;
        let spacer = flags.contains(Flags::WIDE_CHAR_SPACER);
        if wide != spacer {
            blank(&mut g[l][Column(if spacer { x } else { x - 1 })]);
        }
        wide = flags.contains(Flags::WIDE_CHAR);
    }
    if wide {
        blank(&mut g[l][last]);
    }
    g[l][last].flags |= on;
}

/// Sequences `vte` does not know or that need an answer.
impl Terminal {
    /// A whole sequence that is not a string. False: `vte` reads it.
    pub(super) fn carry_out(&mut self, sequence: &[u8]) -> bool {
        match sequence {
            [0x1b, b'[', parameters @ .., last] => self.control(parameters, *last),
            [0x1b, rest @ ..] => self.escape(rest),
            _ => false,
        }
    }

    fn escape(&mut self, sequence: &[u8]) -> bool {
        match sequence {
            [b'D'] => self.index(),
            [b'E'] => {
                self.index();
                self.term.grid_mut().cursor.point.column = Column(0);
            }
            [b'~'] => self.use_charset(1),
            [b'n' | b'}'] => self.use_charset(2),
            [b'o' | b'|'] => self.use_charset(3),
            [b'%', b'@' | b'G'] => {
                self.charsets[0] = StandardCharset::Ascii;
                self.use_charset(0);
            }
            [to @ (b'(' | b')' | b'*' | b'+' | b'-' | b'.'), charset] => {
                let to = match to {
                    b'(' => 0,
                    b')' | b'-' => 1,
                    b'*' | b'.' => 2,
                    _ => 3,
                };
                self.charsets[to] = match charset {
                    b'0' => StandardCharset::SpecialCharacterAndLineDrawing,
                    // The national ones differ in a few signs and are taken for ASCII.
                    b'A' | b'B' | b'4' | b'C' | b'5' | b'R' | b'Q' | b'K' | b'Y' | b'E' | b'6'
                    | b'Z' | b'H' | b'7' | b'=' => StandardCharset::Ascii,
                    _ => return true,
                };
                if to == self.charset {
                    self.use_charset(to);
                }
            }
            _ => return false,
        }
        true
    }

    fn control(&mut self, parameters: &[u8], last: u8) -> bool {
        if !matches!(last, b'b' | b'c' | b'n' | b'p') {
            return false;
        }
        let digits = parameters
            .iter()
            .position(|b| !matches!(b, b'<'..=b'?'))
            .unwrap_or(parameters.len());
        let (prefix, rest) = parameters.split_at(digits);
        let end = rest
            .iter()
            .position(|b| matches!(b, b' '..=b'/'))
            .unwrap_or(rest.len());
        let (numbers, intermediates) = rest.split_at(end);
        let first = numbers
            .iter()
            .take_while(|b| b.is_ascii_digit())
            .fold(0usize, |n, b| {
                n.saturating_mul(10).saturating_add(usize::from(b - b'0'))
            });
        match (prefix, intermediates, last) {
            (b"", b"", b'b') => self.repeat(first.max(1)),
            (b"", b"", b'c') if first == 0 => self.answer("\x1b[?1;2c"),
            (b">", b"", b'c') if first == 0 => self.answer("\x1b[>0;276;0c"),
            (b"", b"", b'n') if first == 5 => self.answer("\x1b[0n"),
            (b"" | b"?", b"", b'n') if first == 6 => {
                let cursor = &self.term.grid().cursor;
                // Past the last column is a column of its own to xterm.
                let column = cursor.point.column.0 + usize::from(cursor.input_needs_wrap);
                let private = if prefix.is_empty() { "" } else { "?" };
                let place = format!("\x1b[{private}{};{}R", cursor.point.line.0 + 1, column + 1);
                self.answer(&place);
            }
            (b"", b"$", b'p') => {
                let state = match first {
                    4 => self.set_or_not(self.mode(TermMode::INSERT)),
                    20 => self.set_or_not(self.mode(TermMode::LINE_FEED_NEW_LINE)),
                    2 => 4,
                    12 => 3,
                    _ => 0,
                };
                self.answer(&format!("\x1b[{first};{state}$y"));
            }
            (b"?", b"$", b'p') => {
                let state = self.private_mode_state(first);
                self.answer(&format!("\x1b[?{first};{state}$y"));
            }
            (b"", b"!", b'p') => self.soft_reset(),
            _ => return false,
        }
        true
    }

    /// As DECRPM says it.
    fn set_or_not(&self, on: bool) -> u8 {
        if on {
            1
        } else {
            2
        }
    }

    fn private_mode_state(&self, mode: usize) -> u8 {
        let on = match mode {
            1 => self.mode(TermMode::APP_CURSOR),
            6 => self.mode(TermMode::ORIGIN),
            7 => self.mode(TermMode::LINE_WRAP),
            9 | 1000 | 1002 | 1003 => usize::from(self.mouse) == mode,
            12 => self.cursor_blinks,
            25 => self.mode(TermMode::SHOW_CURSOR),
            45 => self.reverse_wrap,
            47 | 1047 | 1049 => self.mode(TermMode::ALT_SCREEN),
            66 => self.mode(TermMode::APP_KEYPAD),
            1004 => self.mode(TermMode::FOCUS_IN_OUT),
            1006 | 1016 => usize::from(self.mouse_encoding) == mode,
            1048 => true,
            2004 => self.mode(TermMode::BRACKETED_PASTE),
            2026 => self.synchronized,
            8 => return 3,
            67 | 1005 | 1015 => return 4,
            _ => return 0,
        };
        self.set_or_not(on)
    }

    /// Writes the last character again. No more than fill the screen: the rest would only push the same text into the
    /// scrollback, for eight bytes of output.
    fn repeat(&mut self, count: usize) {
        let Some(at) = last_written(self.term.grid()).filter(|_| self.printed) else {
            return;
        };
        let cell = &self.term.grid()[at];
        let mut text = vec![super::shown(cell.c)];
        text.extend(cell.zerowidth().into_iter().flatten());
        let screen = self.term.columns() * self.term.screen_lines();
        for _ in 0..count.min(screen) {
            for c in &text {
                self.input(*c);
            }
        }
    }

    /// DECSTR
    fn soft_reset(&mut self) {
        use NamedPrivateMode::*;
        for mode in [CursorKeys, BracketedPaste, ReportFocusInOut] {
            self.term.unset_private_mode(mode.into());
        }
        for mode in [ShowCursor, LineWrap] {
            self.term.set_private_mode(mode.into());
        }
        self.term.unset_private_mode(Origin.into());
        self.term.unset_keypad_application_mode();
        self.term.unset_mode(NamedMode::Insert.into());
        self.reverse_wrap = false;
        self.synchronized = false;
        self.cursor_style = None;
        self.charsets = [StandardCharset::Ascii; 4];
        self.use_charset(0);
        self.margins.region = (0, self.term.screen_lines() - 1);
        self.use_region();
        self.term.grid_mut().cursor.template = Cell::default();
        self.saved[self.shown()] = Saved {
            line: self.term.history_size() as i32,
            ..Saved::default()
        };
    }

    /// OSC
    pub(super) fn command(&mut self, text: &str) {
        let (number, data) = text.split_once(';').unwrap_or((text, ""));
        match number {
            "0" | "2" => {
                self.title.clear();
                self.title.push_str(data);
            }
            "4" => {
                let mut fields = data.split(';');
                while let (Some(index), Some(colour)) = (fields.next(), fields.next()) {
                    if let (Some(index), Some(colour)) = (numbered(index), parse_colour(colour)) {
                        self.colours.insert(index, colour);
                    }
                }
            }
            "8" => self.link(data),
            "10" | "11" | "12" => {
                let first = usize::from(number.as_bytes()[1] - b'0');
                for (index, colour) in (first..3).zip(data.split(';')) {
                    if let Some(colour) = parse_colour(colour) {
                        self.colours.insert(SPECIAL + index, colour);
                    }
                }
            }
            "104" if data.is_empty() => self.colours.retain(|index, _| *index >= SPECIAL),
            "104" => {
                for index in data.split(';').filter_map(numbered) {
                    self.colours.remove(&index);
                }
            }
            "110" | "111" | "112" => {
                let index = usize::from(number.as_bytes()[2] - b'0');
                self.colours.remove(&(SPECIAL + index));
            }
            // The shell's mark of a new prompt.
            "133" if data.split(';').next() == Some("A") => self.records.prompt(),
            "7501" if data.trim() == "?" => self.answer(ANSWER),
            "7501" => self.records.report(data),
            _ => {}
        }
    }

    fn link(&mut self, data: &str) {
        let Some((parameters, address)) = data.split_once(';') else {
            return;
        };
        let mark = if !address.is_empty() {
            let id = parameters
                .trim()
                .split(':')
                .find_map(|p| p.strip_prefix("id="));
            Some(self.links.open(id.unwrap_or_default(), address))
        } else if parameters.trim().is_empty() {
            None
        } else {
            return;
        };
        self.term.grid_mut().cursor.template.set_hyperlink(mark);
    }

    /// DCS: only DECRQSS has an answer.
    pub(super) fn device(&mut self, text: &str) {
        let Some(asked) = text.strip_prefix("$q") else {
            return;
        };
        let (top, bottom) = self.margins.region;
        let answer = match asked {
            "\"q" => "1$r0\"q".to_owned(),
            "\"p" => "1$r61;1\"p".to_owned(),
            "r" => format!("1$r{};{}r", top + 1, bottom + 1),
            "m" => "1$r0m".to_owned(),
            // xterm answers with its settings, not with what the program chose.
            " q" => format!("1$r{} q", BLOCK_CURSOR - u8::from(self.cursor_blinks)),
            _ => "0$r".to_owned(),
        };
        self.answer(&format!("\x1bP{answer}\x1b\\"));
    }
}

fn numbered(index: &str) -> Option<usize> {
    index.parse().ok().filter(|i| *i < SPECIAL)
}

/// `rgb:r/g/b` and `#rgb` with one to four digits each, as xterm reads them, in 16 bits.
fn parse_colour(text: &str) -> Option<[u16; 3]> {
    let text = text.to_ascii_lowercase();
    let (parts, whole_scale) = if let Some(rgb) = text.strip_prefix("rgb:") {
        (rgb.split('/').collect::<Vec<_>>(), true)
    } else {
        let hex = text.strip_prefix('#')?;
        let digits = hex.len() / 3;
        if !hex.is_ascii() || digits == 0 || hex.len() % 3 != 0 {
            return None;
        }
        let part = |i: usize| &hex[i * digits..(i + 1) * digits];
        (vec![part(0), part(1), part(2)], false)
    };
    let digits = parts[0].len();
    let same = |p: &&str| p.len() == digits && p.bytes().all(|b| b.is_ascii_hexdigit());
    if parts.len() != 3 || !(1..=4).contains(&digits) || !parts.iter().all(same) {
        return None;
    }
    let mut colour = [0; 3];
    for (to, part) in colour.iter_mut().zip(parts) {
        let value = u32::from_str_radix(part, 16).ok()?;
        let most = (1u32 << (4 * digits)) - 1;
        // xterm keeps eight bits, rounded, or for `#` the first ones.
        let byte = if whole_scale {
            (value * 255 + most / 2) / most
        } else {
            (value << 4 >> (4 * (digits - 1))).min(255)
        };
        *to = byte as u16 * 257;
    }
    Some(colour)
}

/// Whether a line goes on in the next one: a mark in the last cell of the line above, where xterm has it on the line
/// itself. It stays when the cell is written or erased, as xterm's does.
impl Terminal {
    fn wraps(&self, l: Line) -> bool {
        let g = self.term.grid();
        l >= g.topmost_line() && g[l][g.last_column()].flags.contains(Flags::WRAPLINE)
    }

    fn set_wraps(&mut self, l: Line, on: bool) {
        let g = self.term.grid_mut();
        let last = g.last_column();
        if l >= g.topmost_line() && g[l][last].flags.contains(Flags::WRAPLINE) != on {
            g[l][last].flags.set(Flags::WRAPLINE, on);
        }
    }

    /// The cursor's line does not go on from the one above.
    fn unwrap_above(&mut self) {
        self.set_wraps(self.term.grid().cursor.point.line - 1i32, false);
    }

    /// Changes cells of the cursor's line; whether it goes on stays.
    fn change_line(&mut self, f: impl FnOnce(&mut Term<VoidListener>)) {
        let l = self.term.grid().cursor.point.line;
        let on = self.wraps(l);
        f(&mut self.term);
        mend(self.term.grid_mut(), l);
        self.set_wraps(l, on);
    }
}

impl Terminal {
    /// The place past the last column, where the next character would wrap, is given up for the last one.
    fn settle(&mut self) {
        self.term.grid_mut().cursor.input_needs_wrap = false;
    }

    /// One row down; at the end of the region it scrolls.
    fn index(&mut self) {
        self.settle();
        let line = self.term.grid().cursor.point.line;
        let (top, bottom) = self.margins.region;
        if line.0 as usize != bottom {
            self.term.linefeed();
        } else if top > 0 {
            self.shift_rows(top, 1, false);
        } else {
            // Into the scrollback. A row below the region stays, and goes on from what it did.
            let below = self.wraps(line);
            self.term.linefeed();
            self.set_wraps(line - 1i32, false);
            self.set_wraps(line, below);
        }
    }

    /// To the row in which a full one goes on.
    fn wrap(&mut self) {
        self.index();
        let cursor = &mut self.term.grid_mut().cursor;
        cursor.point.column = Column(0);
        let line = cursor.point.line;
        self.set_wraps(line - 1i32, true);
    }

    /// Moves the rows from `from` to the end of the region `count` rows, `down` or up, with blank ones in their place.
    /// Nothing reaches the scrollback, where `Term` puts what leaves the top of the screen.
    fn shift_rows(&mut self, from: usize, count: usize, down: bool) {
        let (top, bottom) = self.margins.region;
        if !(top..=bottom).contains(&from) {
            return;
        }
        let line = |row: usize| Line(row as i32);
        let count = count.min(bottom + 1 - from);
        let moved = bottom + 1 - from - count;
        let goes_on: Vec<bool> = (from..=bottom + 1)
            .map(|row| self.wraps(line(row) - 1i32))
            .collect();

        let g = self.term.grid_mut();
        // Rows are swapped through this one: a pointer each, whatever they hold.
        let mut spare = Row::new(1);
        let mut swap = |a: usize, b: usize| {
            mem::swap(&mut spare, &mut g[line(a)]);
            mem::swap(&mut spare, &mut g[line(b)]);
            mem::swap(&mut spare, &mut g[line(a)]);
        };
        let blank = if down {
            (from + count..=bottom)
                .rev()
                .for_each(|row| swap(row, row - count));
            from..from + count
        } else {
            (from..from + moved).for_each(|row| swap(row, row + count));
            from + moved..bottom + 1
        };
        g.reset_region(line(blank.start)..line(blank.end));

        for (i, row) in (from..=bottom).enumerate() {
            let source = if down {
                i.checked_sub(count)
            } else {
                Some(i + count)
            };
            let on = !blank.contains(&row) && source.is_some_and(|i| goes_on[i]);
            self.set_wraps(line(row) - 1i32, on);
        }
        self.set_wraps(line(bottom), goes_on[goes_on.len() - 1]);
    }

    /// IL and DL, which leave the cursor in the first column when they do something.
    fn shift_lines(&mut self, count: usize, down: bool) {
        self.settle();
        let row = self.term.grid().cursor.point.line.0 as usize;
        self.shift_rows(row, count, down);
        let (top, bottom) = self.margins.region;
        if (top..=bottom).contains(&row) {
            self.term.grid_mut().cursor.point.column = Column(0);
        }
    }

    fn use_region(&mut self) {
        let cursor = self.term.grid().cursor.clone();
        let (top, bottom) = self.margins.region;
        self.term.set_scrolling_region(top + 1, Some(bottom + 1));
        self.term.grid_mut().cursor = cursor;
    }

    /// `Term` only ever uses G0, which is the charset in use.
    fn use_charset(&mut self, charset: usize) {
        self.charset = charset;
        self.term.grid_mut().cursor.charsets[CharsetIndex::G0] = self.charsets[charset];
    }

    fn show_alternate(&mut self) {
        if self.mode(TermMode::ALT_SCREEN) {
            return;
        }
        self.term.swap_alt();
        let fresh = Margins::new(self.term.columns(), self.term.screen_lines());
        self.normal_margins = mem::replace(&mut self.margins, fresh);
        self.use_region();
    }

    fn show_normal(&mut self) {
        if !self.mode(TermMode::ALT_SCREEN) {
            return;
        }
        // The cursor is one and the same on both screens.
        let cursor = self.term.grid().cursor.clone();
        self.term.swap_alt();
        self.term.grid_mut().cursor = cursor;
        self.margins = self.normal_margins.clone();
        self.use_region();
    }

    fn next_tab(&self, column: usize) -> usize {
        let columns = self.term.columns();
        (column + 1..columns)
            .find(|c| self.margins.tabs[*c])
            .unwrap_or(columns - 1)
    }

    fn write(&mut self, c: char) {
        // Below it, soft hyphen aside, `Term` counts as xterm.
        let plain = c < '\u{300}' && c != '\u{ad}';
        let width = if plain { 1 } else { widths::of(c) };
        if width == 0 {
            if let Some(at) = last_written(self.term.grid()) {
                let cell = &mut self.term.grid_mut()[at];
                if cell.zerowidth().map_or(0, <[char]>::len) < COMBINING {
                    cell.push_zerowidth(c);
                }
            }
            return;
        }
        let cursor = &self.term.grid().cursor;
        let (at, past_the_end) = (cursor.point, cursor.input_needs_wrap);
        let no_room = width == 2 && at.column == self.term.last_column();
        if self.mode(TermMode::LINE_WRAP) {
            if no_room && !past_the_end {
                let pen = cursor.template.clone();
                self.term.grid_mut()[at] = Cell {
                    c: ' ',
                    flags: pen.flags | Flags::LEADING_WIDE_CHAR_SPACER,
                    ..pen
                };
                mend(self.term.grid_mut(), at.line);
            }
            if no_room || past_the_end {
                self.wrap();
            }
        } else if no_room {
            return self.settle();
        }
        // `Term` has its own table of widths: it writes one of the right width, then the character takes its place.
        let stand_in = match c {
            ' ' => SPACE,
            _ if plain => c,
            _ if width == 1 => 'x',
            _ => '漢',
        };
        // `Term` loses the flags of a wide one it inserts: it only writes, in the room made here.
        let inserts = self.mode(TermMode::INSERT);
        if inserts {
            self.change_line(|term| term.insert_blank(width as usize));
            self.term.unset_mode(NamedMode::Insert.into());
        }
        Handler::input(&mut self.term, stand_in);
        if inserts {
            self.term.set_mode(NamedMode::Insert.into());
        }
        if !plain {
            if let Some(at) = last_written(self.term.grid()) {
                self.term.grid_mut()[at].c = c;
            }
        }
    }
}

/// Passes calls to `Term` as they are.
macro_rules! same {
    ($($name:ident($($argument:ident: $type:ty),*);)*) => {
        $(fn $name(&mut self, $($argument: $type),*) {
            Handler::$name(&mut self.term, $($argument),*)
        })*
    };
}

impl Handler for Terminal {
    same! {
        goto(line: i32, column: usize);
        goto_line(line: i32);
        goto_col(column: usize);
        backspace();
        carriage_return();
        set_keypad_application_mode();
        unset_keypad_application_mode();
        set_mode(mode: Mode);
        unset_mode(mode: Mode);
    }

    fn input(&mut self, c: char) {
        let g = self.term.grid();
        let line = g.cursor.point.line;
        // The last cell has the mark that the line goes on, and is about to be written.
        let keeps = g.cursor.point.column.0 + 2 >= g.columns()
            && !g.cursor.input_needs_wrap
            && self.wraps(line);
        self.write(c);
        if keeps {
            self.set_wraps(line, true);
        }
    }

    /// xterm stops at the edge of the region the cursor is in.
    fn move_up(&mut self, count: usize) {
        let row = self.term.grid().cursor.point.line.0 as usize;
        let room = row.checked_sub(self.margins.region.0).unwrap_or(count);
        self.term.move_up(count.min(room));
    }
    fn move_down(&mut self, count: usize) {
        let row = self.term.grid().cursor.point.line.0 as usize;
        let room = self.margins.region.1.checked_sub(row).unwrap_or(count);
        self.term.move_down(count.min(room));
    }
    fn move_up_and_cr(&mut self, count: usize) {
        self.move_up(count);
        self.term.carriage_return();
    }
    fn move_down_and_cr(&mut self, count: usize) {
        self.move_down(count);
        self.term.carriage_return();
    }
    fn move_forward(&mut self, count: usize) {
        let at = self.term.grid().cursor.point;
        self.term.goto(at.line.0, at.column.0 + count);
    }
    fn move_backward(&mut self, count: usize) {
        let at = self.term.grid().cursor.point;
        self.term.goto(at.line.0, at.column.0.saturating_sub(count));
    }

    fn put_tab(&mut self, count: u16) {
        self.move_forward_tabs(count);
    }
    fn move_forward_tabs(&mut self, count: u16) {
        for _ in 0..count {
            let g = self.term.grid();
            if g.cursor.input_needs_wrap || g.cursor.point.column == g.last_column() {
                break;
            }
            let column = Column(self.next_tab(g.cursor.point.column.0));
            self.term.grid_mut().cursor.point.column = column;
        }
    }
    fn move_backward_tabs(&mut self, count: u16) {
        for _ in 0..count {
            let cursor = &self.term.grid().cursor;
            let column = cursor.point.column.0;
            if cursor.input_needs_wrap || column == 0 {
                break;
            }
            let tab = (0..column).rev().find(|c| self.margins.tabs[*c]);
            self.term.grid_mut().cursor.point.column = Column(tab.unwrap_or(0));
        }
    }
    fn set_horizontal_tabstop(&mut self) {
        let cursor = &self.term.grid().cursor;
        if !cursor.input_needs_wrap {
            self.margins.tabs[cursor.point.column.0] = true;
        }
    }
    fn clear_tabs(&mut self, mode: TabulationClearMode) {
        let cursor = &self.term.grid().cursor;
        match mode {
            TabulationClearMode::Current if cursor.input_needs_wrap => {}
            TabulationClearMode::Current => self.margins.tabs[cursor.point.column.0] = false,
            TabulationClearMode::All => self.margins.tabs.fill(false),
        }
    }

    fn linefeed(&mut self) {
        if self.mode(TermMode::LINE_FEED_NEW_LINE) {
            self.term.carriage_return();
        }
        let line = self.term.grid().cursor.point.line;
        self.index();
        if self.term.grid().cursor.point.line != line {
            self.unwrap_above();
        }
    }
    fn reverse_index(&mut self) {
        self.settle();
        if self.term.grid().cursor.point.line.0 as usize == self.margins.region.0 {
            self.shift_rows(self.margins.region.0, 1, true);
        } else {
            self.term.reverse_index();
        }
    }
    fn insert_blank_lines(&mut self, count: usize) {
        self.shift_lines(count, true);
    }
    fn delete_lines(&mut self, count: usize) {
        self.shift_lines(count, false);
    }
    fn scroll_up(&mut self, count: usize) {
        self.shift_rows(self.margins.region.0, count, false);
    }
    /// The only one that leaves rows without the background colour in use.
    fn scroll_down(&mut self, count: usize) {
        let pen = mem::take(&mut self.term.grid_mut().cursor.template);
        self.shift_rows(self.margins.region.0, count, true);
        self.term.grid_mut().cursor.template = pen;
    }

    fn insert_blank(&mut self, count: usize) {
        self.settle();
        self.change_line(|term| term.insert_blank(count));
    }
    fn erase_chars(&mut self, count: usize) {
        self.settle();
        self.change_line(|term| term.erase_chars(count));
    }
    fn delete_chars(&mut self, count: usize) {
        self.settle();
        // `Term` clears too many when there are fewer left.
        let left = self.term.columns() - self.term.grid().cursor.point.column.0;
        self.change_line(|term| term.delete_chars(count.min(left)));
    }
    fn clear_line(&mut self, mode: LineClearMode) {
        let cursor = &self.term.grid().cursor;
        let whole = match mode {
            LineClearMode::All => true,
            LineClearMode::Right => cursor.point.column.0 == 0,
            LineClearMode::Left => false,
        };
        self.change_line(|term| term.clear_line(mode));
        if whole {
            self.unwrap_above();
        }
    }
    fn clear_screen(&mut self, mode: ClearMode) {
        let cursor = &self.term.grid().cursor;
        let (at, past_the_end) = (cursor.point, cursor.input_needs_wrap);
        let last = self.term.last_column();
        match mode {
            // In place, where `Term` moves the screen to the scrollback.
            ClearMode::All => {
                self.term.grid_mut().reset_region(..);
                self.set_wraps(Line(-1), false);
            }
            ClearMode::Below => {
                if !past_the_end {
                    self.change_line(|term| term.clear_line(LineClearMode::Right));
                }
                if at.line < self.term.bottommost_line() {
                    self.term.grid_mut().reset_region(at.line + 1i32..);
                }
                self.set_wraps(at.line, false);
                if at.column == 0 {
                    self.unwrap_above();
                }
            }
            ClearMode::Above => {
                self.change_line(|term| term.clear_line(LineClearMode::Left));
                if at.line > 0 {
                    self.term.grid_mut().reset_region(..at.line);
                }
                if at.column == last {
                    self.set_wraps(at.line, false);
                }
                self.set_wraps(Line(-1), false);
            }
            ClearMode::Saved => self.term.clear_screen(ClearMode::Saved),
        }
    }
    fn decaln(&mut self) {
        let filled = Cell {
            c: 'E',
            extra: None,
            ..self.term.grid().cursor.template.clone()
        };
        let (rows, columns) = (self.term.screen_lines() as i32, self.term.columns());
        let g = self.term.grid_mut();
        for l in (0..rows).map(Line) {
            g[l][Column(0)..Column(columns)].fill(filled.clone());
        }
        self.set_wraps(Line(-1), false);
        self.term.goto(0, 0);
    }

    fn save_cursor_position(&mut self) {
        let g = self.term.grid();
        let cursor = &g.cursor;
        let saved = Saved {
            line: g.history_size() as i32 + cursor.point.line.0,
            column: cursor.point.column.0,
            pen: cursor.template.clone(),
            charset: cursor.charsets[CharsetIndex::G0],
        };
        self.saved[self.shown()] = saved;
    }
    fn restore_cursor_position(&mut self) {
        let saved = self.saved[self.shown()].clone();
        let origin = self.mode(TermMode::ORIGIN);
        let (top, bottom) = self.margins.region;
        let g = self.term.grid_mut();
        let last = g.bottommost_line().0;
        let rows = if origin {
            (top as i32, bottom as i32)
        } else {
            (0, last)
        };
        g.cursor.point.line = Line((saved.line - g.history_size() as i32).clamp(rows.0, rows.1));
        g.cursor.point.column = Column(saved.column);
        g.cursor.input_needs_wrap = false;
        g.cursor.template = saved.pen;
        g.cursor.charsets[CharsetIndex::G0] = saved.charset;
    }

    fn set_active_charset(&mut self, charset: CharsetIndex) {
        self.use_charset(charset as usize);
    }
    fn terminal_attribute(&mut self, attribute: Attr) {
        self.term.terminal_attribute(match attribute {
            // SGR 21, where the two disagree.
            Attr::CancelBold => Attr::DoubleUnderline,
            attribute => attribute,
        });
    }
    fn set_cursor_style(&mut self, style: Option<CursorStyle>) {
        self.cursor_style = style.filter(|s| {
            matches!(
                s.shape,
                CursorShape::Block | CursorShape::Underline | CursorShape::Beam
            )
        });
    }
    fn set_scrolling_region(&mut self, top: usize, bottom: Option<usize>) {
        let rows = self.term.screen_lines();
        let bottom = bottom.unwrap_or(rows).min(rows);
        if top < bottom {
            self.margins.region = (top.saturating_sub(1), bottom - 1);
            self.term.set_scrolling_region(top, Some(bottom));
        }
    }
    fn reset_state(&mut self) {
        let hidden = !self.mode(TermMode::SHOW_CURSOR);
        self.term.reset_state();
        // xterm's reset leaves a hidden cursor hidden.
        if hidden {
            self.term
                .unset_private_mode(NamedPrivateMode::ShowCursor.into());
        }
        self.margins = Margins::new(self.term.columns(), self.term.screen_lines());
        self.saved = Default::default();
        self.charsets = [StandardCharset::Ascii; 4];
        self.charset = 0;
        self.mouse = 0;
        self.mouse_encoding = 0;
        self.reverse_wrap = false;
        self.synchronized = false;
        self.cursor_style = None;
        self.records = Records::default();
    }

    fn set_private_mode(&mut self, mode: PrivateMode) {
        match mode.raw() {
            1 | 6 | 7 | 25 | 2004 => self.term.set_private_mode(mode),
            1004 => {
                self.term.set_private_mode(mode);
                // xterm says at once whether it has the focus. Nobody sees this terminal.
                self.answer("\x1b[O");
            }
            2 => {
                self.charsets = [StandardCharset::Ascii; 4];
                self.use_charset(self.charset);
            }
            9 | 1000 | 1002 | 1003 => self.mouse = mode.raw(),
            1006 | 1016 => self.mouse_encoding = mode.raw(),
            12 => self.cursor_blinks = true,
            45 => self.reverse_wrap = true,
            66 => self.term.set_keypad_application_mode(),
            47 | 1047 => self.show_alternate(),
            1048 => self.save_cursor_position(),
            1049 => {
                self.save_cursor_position();
                self.show_alternate();
            }
            2026 => self.synchronized = true,
            _ => {}
        }
    }
    fn unset_private_mode(&mut self, mode: PrivateMode) {
        match mode.raw() {
            1 | 7 | 25 | 1004 | 2004 => self.term.unset_private_mode(mode),
            6 => {
                self.term.unset_private_mode(mode);
                self.term.goto(0, 0);
            }
            9 | 1000 | 1002 | 1003 => self.mouse = 0,
            1006 | 1016 => self.mouse_encoding = 0,
            12 => self.cursor_blinks = false,
            45 => self.reverse_wrap = false,
            66 => self.term.unset_keypad_application_mode(),
            47 | 1047 => self.show_normal(),
            1048 => self.restore_cursor_position(),
            1049 => {
                self.show_normal();
                self.restore_cursor_position();
            }
            2026 => self.synchronized = false,
            _ => {}
        }
    }
}

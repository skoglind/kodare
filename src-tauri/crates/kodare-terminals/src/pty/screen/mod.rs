//! A terminal's screen and scrollback without a page: what xterm.js would show for the same bytes, and that state
//! written as escape sequences for a new xterm.js.
//!
//! `alacritty_terminal` holds the rows; `input` reads the bytes as xterm does, `terminal` carries them out where xterm
//! does otherwise, `snapshot` writes them. `tests/terminal-screen/compare.mjs` compiles this folder and compares it with
//! the xterm.js the page uses. The bytes come from any program: every size kept of them has a limit.

mod input;
mod links;
mod snapshot;
mod status;
mod terminal;
mod widths;

#[cfg(test)]
mod tests;

use std::ops::Range;

use alacritty_terminal::grid::{Dimensions, Grid};
use alacritty_terminal::index::{Column, Line, Point};
use alacritty_terminal::term::cell::{Cell, Flags};
use alacritty_terminal::term::TermMode;

pub use snapshot::shown;
pub use status::{Asks, Status};
pub use terminal::{Terminal, BAR_CURSOR, BLOCK_CURSOR, UNDERLINE_CURSOR};

/// Lines kept above the screen; the page keeps as many for a project in the background.
pub const SCROLLBACK: usize = 5_000;
/// xterm has no fewer than two columns. The upper ends are far above any display.
const COLUMNS: Range<usize> = 2..2_001;
const ROWS: Range<usize> = 1..1_001;

pub struct Screen {
    input: input::Reader,
    terminal: Terminal,
    scrollback: usize,
}

struct Size {
    columns: usize,
    rows: usize,
}

impl Size {
    fn new(columns: u16, rows: u16) -> Self {
        Self {
            columns: usize::from(columns).clamp(COLUMNS.start, COLUMNS.end - 1),
            rows: usize::from(rows).clamp(ROWS.start, ROWS.end - 1),
        }
    }
}

impl Dimensions for Size {
    fn total_lines(&self) -> usize {
        self.rows
    }
    fn screen_lines(&self) -> usize {
        self.rows
    }
    fn columns(&self) -> usize {
        self.columns
    }
}

impl Screen {
    pub fn new(columns: u16, rows: u16) -> Self {
        Self::with_scrollback(columns, rows, SCROLLBACK)
    }

    fn with_scrollback(columns: u16, rows: u16, scrollback: usize) -> Self {
        Self {
            input: input::Reader::default(),
            terminal: Terminal::new(&Size::new(columns, rows), scrollback),
            scrollback,
        }
    }

    /// Takes a piece of the program's output, cut anywhere, and returns what xterm would answer to the questions in it:
    /// to be sent to the program when no page does, else dropped. Not answered: the colours (OSC 4, 10 to 12), which only
    /// the page's theme knows.
    #[must_use = "the answers are for the program, or for nobody when a page answers"]
    pub fn feed(&mut self, bytes: &[u8]) -> Vec<u8> {
        self.input.read(bytes, &mut self.terminal);
        std::mem::take(&mut self.terminal.answers)
    }

    /// The size as the terminal has it, within the model's limits.
    pub fn size(&self) -> (usize, usize) {
        (
            self.terminal.term.columns(),
            self.terminal.term.screen_lines(),
        )
    }

    /// The title the program set last, or an empty one.
    pub fn title(&self) -> &str {
        &self.terminal.title
    }

    /// What the programs in it last said they do (OSC 7501); None: nothing. A program that has ended may not have taken it
    /// back.
    pub fn status(&self) -> Option<Status> {
        self.terminal.records.most()
    }

    /// The program that said it has ended.
    pub fn forget_status(&mut self) {
        self.terminal.records = Default::default();
    }

    /// Bytes for a new xterm.js of the same `size`, which then shows what this one does, also after the output that
    /// follows. A sequence or character that is not complete yet is last.
    pub fn snapshot(&mut self) -> Vec<u8> {
        let mut bytes = self.look(snapshot::write).into_bytes();
        bytes.extend(self.input.unfinished());
        bytes
    }

    /// As xterm's `clear`: only the cursor's line is left of the shown screen, at the top.
    pub fn clear(&mut self) {
        let grid = self.terminal.term.grid_mut();
        let (line, last) = (grid.cursor.point.line, grid.bottommost_line());
        let pen = std::mem::take(&mut grid.cursor.template);
        grid.scroll_up(&(Line(0)..last + 1), line.0 as usize);
        grid.reset_region(Line(1)..);
        grid.cursor.template = pen;
        grid.cursor.point.line = Line(0);
        grid.clear_history();
    }

    /// The rows of the shown screen, without the spaces at their ends.
    pub fn text(&self) -> String {
        let grid = self.terminal.term.grid();
        let mut text = String::new();
        for line in 0..grid.screen_lines() as i32 {
            if line > 0 {
                text.push('\n');
            }
            let row = text.len();
            for cell in (0..grid.columns()).map(|c| &grid[Line(line)][Column(c)]) {
                if !cell.flags.contains(Flags::WIDE_CHAR_SPACER) {
                    text.push(shown(cell.c));
                    text.extend(cell.zerowidth().into_iter().flatten());
                }
            }
            text.truncate(row + text[row..].trim_end_matches(' ').len());
        }
        text
    }

    /// The program asked for pastes to be marked.
    pub fn marks_pastes(&self) -> bool {
        self.terminal
            .term
            .mode()
            .contains(TermMode::BRACKETED_PASTE)
    }

    /// Whether the output so far ends inside a sequence or a character. For the comparison with xterm.js.
    pub fn is_inside(&self) -> bool {
        self.input.unfinished().next().is_some()
    }

    /// Calls `f` with the terminal, the normal screen and, when it is shown, the alternate one.
    pub fn look<R>(
        &mut self,
        f: impl FnOnce(&Terminal, &Grid<Cell>, Option<&Grid<Cell>>) -> R,
    ) -> R {
        self.on_normal(|terminal, alternate| f(terminal, terminal.term.grid(), alternate))
    }

    /// The normal screen, also while the alternate one is shown.
    fn normal<R>(&mut self, f: impl FnOnce(&mut Grid<Cell>) -> R) -> R {
        self.on_normal(|terminal, _| f(terminal.term.grid_mut()))
    }

    /// `f` with the normal screen shown, and the alternate one when it was. `Term` gives access to the shown one only,
    /// and clears the alternate one when it swaps them.
    fn on_normal<R>(&mut self, f: impl FnOnce(&mut Terminal, Option<&Grid<Cell>>) -> R) -> R {
        let terminal = &mut self.terminal;
        if !terminal.term.mode().contains(TermMode::ALT_SCREEN) {
            return f(terminal, None);
        }
        let alternate = terminal.term.grid().clone();
        terminal.term.swap_alt();
        let result = f(terminal, Some(&alternate));
        terminal.term.swap_alt();
        *terminal.term.grid_mut() = alternate;
        result
    }

    pub fn resize(&mut self, columns: u16, rows: u16) {
        let new = Size::new(columns, rows);
        let (old_columns, old_rows) = self.size();
        if (new.columns, new.rows) == (old_columns, old_rows) {
            return;
        }
        let past_the_end = move |g: &mut Grid<Cell>| {
            // The place after the last column is a column of its own to xterm: there is one more now, or it is lost.
            if std::mem::take(&mut g.cursor.input_needs_wrap) {
                g.cursor.point.column += 1;
            }
            // `Term` would take it for a cell it has.
            let column = &mut g.cursor.point.column;
            let beyond = *column >= old_columns;
            *column = (*column).min(Column(old_columns - 1));
            beyond && new.columns > old_columns
        };
        let alternate = self.terminal.term.mode().contains(TermMode::ALT_SCREEN);
        let alternate_beyond = alternate && past_the_end(self.terminal.term.grid_mut());
        let normal_beyond = self.normal(past_the_end);

        if alternate {
            // It has no scrollback: what leaves the top is gone, and the saved place moves with the rest.
            let cursor = self.terminal.term.grid().cursor.point.line.0;
            let gone = (cursor + 1 - new.rows as i32).max(0);
            self.terminal.saved[1].line -= gone;
        }
        // Rows first, as xterm does: what they push into the scrollback decides what fewer columns do.
        if new.rows != old_rows {
            self.resize_rows(old_columns, new.rows);
        }
        if new.columns != old_columns {
            self.resize_columns(&new);
        }

        let mend = |g: &mut Grid<Cell>| {
            (0..new.rows as i32).for_each(|l| terminal::mend(g, Line(l)));
        };
        mend(self.terminal.term.grid_mut());
        self.normal(mend);
        if alternate_beyond {
            self.terminal.term.grid_mut().cursor.point.column = Column(old_columns);
        }
        if normal_beyond {
            self.normal(|g| g.cursor.point.column = Column(old_columns));
        }
        self.terminal.resized();
    }

    /// xterm takes lines back from the scrollback only when the cursor is on the last row, `Term` always.
    fn resize_rows(&mut self, columns: usize, rows: usize) {
        let (history, on_last_row) =
            self.normal(|g| (g.history_size(), g.cursor.point.line == g.bottommost_line()));
        self.terminal.term.resize(Size { columns, rows });
        if on_last_row {
            return;
        }
        self.normal(|g| {
            let taken = history.saturating_sub(g.history_size());
            if taken > 0 {
                let screen = Line(0)..Line(g.screen_lines() as i32);
                g.scroll_up(&screen, taken);
                g.cursor.point.line = (g.cursor.point.line - taken).max(Line(0));
            }
        });
    }

    fn resize_columns(&mut self, new: &Size) {
        let (old, limit) = (self.terminal.term.columns(), self.scrollback);
        let narrower = new.columns < old;
        let last = Column(old - 1);
        let continued = |g: &Grid<Cell>, from: Line| {
            (from.0..=g.bottommost_line().0)
                .filter(|l| goes_on(g, Line(*l)))
                .count() as i32
        };
        let lines = |g: &Grid<Cell>| g.total_lines() as i32 - continued(g, g.topmost_line());
        // xterm cuts the line that holds the cursor instead of wrapping it anew: the program writes it again. Without
        // its marks `Term` leaves it alone too.
        let ((above, below, cut_rows), history, cursor, before) = self.normal(|g| {
            let cut = line_to_cut(g, new.columns);
            for l in cut.clone().map(Line) {
                g[l][last].flags.remove(Flags::WRAPLINE);
                for c in (new.columns..old).map(Column) {
                    g[l][c] = Cell::default();
                }
                if narrower {
                    let end = &mut g[l][Column(new.columns - 1)];
                    if end.flags.contains(Flags::WIDE_CHAR) {
                        *end = Cell::default();
                    }
                }
            }
            g.cursor.point.column = g.cursor.point.column.min(Column(new.columns - 1));
            let below = g.bottommost_line().0 + 1 - cut.end - continued(g, Line(cut.end));
            let all = lines(g);
            let before = continued(g, g.topmost_line());
            (
                (all - below - cut.len() as i32, below, cut.len() as i32),
                g.history_size() as i32,
                g.cursor.point,
                before,
            )
        });
        self.terminal.term.resize(Size {
            columns: new.columns,
            rows: new.rows,
        });
        // The saved place moves by the rows that came or went, wherever they are.
        self.terminal.saved[0].line += self.normal(|g| {
            let more = continued(g, g.topmost_line()) - before;
            let bottom = g.bottommost_line().0;
            // The line that was cut has its marks again.
            // Empty rows may have come at the end, and old ones gone at the start.
            let mut lines_above = if narrower {
                lines(g) - below - cut_rows
            } else {
                above
            };
            let mut l = g.topmost_line().0;
            while lines_above > 0 && l < bottom {
                lines_above -= i32::from(!goes_on(g, Line(l)));
                l += 1;
            }
            for l in l..(l + cut_rows - 1).min(bottom) {
                g[Line(l)][Column(new.columns - 1)]
                    .flags
                    .insert(Flags::WRAPLINE);
            }
            // xterm keeps the cursor's place in the window, not in the text, while there is a scrollback to take from.
            let mut line = cursor.line.0;
            let mut back = 0;
            if narrower && history == 0 {
                // The empty rows below the cursor are used before it scrolls.
                let scrolls = (line + more - bottom).max(0);
                line = (line + more).min(bottom);
                back = (g.history_size() as i32 - scrolls).max(0);
            } else if !narrower {
                line = (line + (history + more).min(0)).max(0);
            }
            if back > 0 {
                let now = g.history_size() as i32;
                for l in (back - now..=bottom).rev() {
                    g[Line(l)] = g[Line(l - back)].clone();
                }
                g.update_history((now - back) as usize);
                g.update_history(limit);
            }
            g.cursor.point = Point::new(Line(line), cursor.column);
            more
        });
    }
}

/// The line goes on in the next row.
fn goes_on(g: &Grid<Cell>, l: Line) -> bool {
    g[l][g.last_column()].flags.contains(Flags::WRAPLINE)
}

/// The rows of the line that xterm does not wrap anew for `columns`. It goes from the last line up and moves the
/// cursor by every row it adds: so it can be one below the cursor's own, or none.
fn line_to_cut(g: &Grid<Cell>, columns: usize) -> Range<i32> {
    let mut cursor = g.cursor.point.line.0;
    let first = |l: i32| {
        let on = |l: &i32| *l > g.topmost_line().0 && goes_on(g, Line(l - 1));
        std::iter::successors(Some(l), |l| Some(l - 1))
            .find(|l| !on(l))
            .unwrap_or(l)
    };
    if columns > g.columns() {
        let mut end = cursor;
        while end < g.bottommost_line().0 && goes_on(g, Line(end)) {
            end += 1;
        }
        return first(cursor)..end + 1;
    }
    let mut end = g.bottommost_line().0 + 1;
    while end > g.cursor.point.line.0 {
        let start = first(end - 1);
        if (start..end).contains(&cursor) {
            return start..end;
        }
        cursor += rows_for(g, start..end, columns) - (end - start);
        end = start;
    }
    end..end
}

/// How many rows of `columns` the line in `rows` takes.
fn rows_for(g: &Grid<Cell>, rows: Range<i32>, columns: usize) -> i32 {
    let (mut taken, mut at) = (1, 0);
    let mut empty = 0;
    for cell in rows.flat_map(|l| (0..g.columns()).map(move |c| &g[Line(l)][Column(c)])) {
        if cell.c == ' ' && !cell.flags.intersects(Flags::WIDE_CHAR_SPACER) {
            // Counted when something follows.
            empty += usize::from(!cell.flags.contains(Flags::LEADING_WIDE_CHAR_SPACER));
            continue;
        }
        if cell.flags.contains(Flags::WIDE_CHAR_SPACER) {
            continue;
        }
        let width = 1 + usize::from(cell.flags.contains(Flags::WIDE_CHAR));
        at += std::mem::take(&mut empty);
        taken += (at / columns) as i32;
        at %= columns;
        if at + width > columns {
            taken += 1;
            at = 0;
        }
        at += width;
    }
    taken
}

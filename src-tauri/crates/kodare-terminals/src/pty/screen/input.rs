//! The program's bytes, read as xterm.js reads them, for the parser of `alacritty_terminal` (`vte`).
//!
//! `vte` gets text, control characters and whole sequences only. It would keep an unfinished string without a limit,
//! lose a character that is cut in two (0.15), and it reads broken UTF-8, the control characters above U+0080 and
//! cancelled strings in other ways than xterm.

use alacritty_terminal::vte::ansi::{Processor, Timeout};

use super::terminal::Terminal;

/// The longest title, link or sequence that is carried out. A longer one is read to its end and ignored.
const LONGEST: usize = 16 << 10;

/// Never holds a synchronized update back: xterm carries it out at once too and only waits with the drawing.
#[derive(Default)]
struct AtOnce;

impl Timeout for AtOnce {
    fn set_timeout(&mut self, _: std::time::Duration) {}
    fn clear_timeout(&mut self) {}
    fn pending_timeout(&self) -> bool {
        false
    }
}

#[derive(Clone, Copy, PartialEq, Default)]
enum Inside {
    #[default]
    Nothing,
    Escape,
    /// CSI: ends with a letter.
    Control,
    /// OSC: titles, links and colours.
    Command,
    /// DCS, up to the letter that says what it is, and after it.
    DeviceHead,
    Device,
    /// SOS, PM and APC, which do nothing.
    Ignored,
}

#[derive(Default)]
pub struct Reader {
    parser: Processor<AtOnce>,
    inside: Inside,
    /// The sequence so far. xterm carries out control characters inside one at once and they are not here.
    sequence: Vec<u8>,
    /// It was longer than `LONGEST`: `sequence` is one that makes xterm ignore the rest as well.
    too_long: bool,
    /// The first bytes of a character.
    half: Vec<u8>,
}

enum Decoded {
    Char(u32, usize),
    /// So many bytes are no character; xterm drops them.
    Broken(usize),
    /// The bytes end inside a character.
    Cut,
}

fn length(first: u8) -> usize {
    match first {
        0xc0..=0xdf => 2,
        0xe0..=0xef => 3,
        0xf0..=0xf7 => 4,
        _ => 1,
    }
}

fn is_continuation(b: u8) -> bool {
    b & 0xc0 == 0x80
}

/// The character at the start of `bytes`, which is not ASCII.
fn decode(bytes: &[u8]) -> Decoded {
    const ORDER_MARK: char = '\u{feff}';
    let want = length(bytes[0]);
    let have = 1 + bytes[1..]
        .iter()
        .take(want - 1)
        .take_while(|b| is_continuation(**b))
        .count();
    if have < want {
        return if have == bytes.len() {
            Decoded::Cut
        } else {
            Decoded::Broken(have)
        };
    }
    match std::str::from_utf8(&bytes[..want]).map(|s| s.chars().next()) {
        Ok(Some(c)) if c != ORDER_MARK => Decoded::Char(c.into(), want),
        _ => Decoded::Broken(want),
    }
}

impl Reader {
    /// The bytes of a sequence or a character that is not complete.
    pub fn unfinished(&self) -> impl Iterator<Item = &u8> {
        self.sequence.iter().chain(&self.half)
    }

    pub fn read(&mut self, mut bytes: &[u8], terminal: &mut Terminal) {
        while !self.half.is_empty() {
            let Some((&b, rest)) = bytes.split_first() else {
                return;
            };
            if !is_continuation(b) {
                self.half.clear();
                break;
            }
            self.half.push(b);
            bytes = rest;
            if self.half.len() == length(self.half[0]) {
                let whole = std::mem::take(&mut self.half);
                self.read_characters(&whole, terminal);
            }
        }
        self.read_characters(bytes, terminal);
    }

    fn read_characters(&mut self, bytes: &[u8], terminal: &mut Terminal) {
        // Text not given yet begins here.
        let mut from = 0;
        let mut i = 0;
        while i < bytes.len() {
            if self.inside == Inside::Nothing {
                i += bytes[i..]
                    .iter()
                    .take_while(|b| (0x20..0x7f).contains(*b))
                    .count();
                if i == bytes.len() {
                    break;
                }
            }
            let (c, end) = match bytes[i] {
                b @ 0..=0x7f => (u32::from(b), i + 1),
                _ => match decode(&bytes[i..]) {
                    Decoded::Char(c, n) => (c, i + n),
                    Decoded::Broken(n) => {
                        self.text(&bytes[from..i], terminal);
                        i += n;
                        from = i;
                        continue;
                    }
                    Decoded::Cut => {
                        self.half.extend(&bytes[i..]);
                        break;
                    }
                },
            };
            if self.inside == Inside::Nothing && c >= 0xa0 {
                i = end;
                continue;
            }
            self.text(&bytes[from..i], terminal);
            self.step(c, &bytes[i..end], terminal);
            i = end;
            from = end;
        }
        self.text(&bytes[from..i], terminal);
    }

    fn text(&mut self, bytes: &[u8], terminal: &mut Terminal) {
        if !bytes.is_empty() {
            self.parser.advance(terminal, bytes);
            terminal.printed = true;
        }
    }

    /// A character that is not text, as in xterm's table of transitions.
    fn step(&mut self, c: u32, bytes: &[u8], terminal: &mut Terminal) {
        use Inside::*;
        match (self.inside, c) {
            (_, 0x18 | 0x1a) => {
                self.start(Nothing, b"");
                terminal.printed = false;
            }
            (_, 0x1b) => {
                self.finish_string(terminal);
                self.start(Escape, b"\x1b");
            }
            (_, 0x9c) | (Command, 0x07) => {
                self.finish_string(terminal);
                self.start(Nothing, b"");
            }
            (_, 0x90) => self.start(DeviceHead, b"\x1bP"),
            (_, 0x98 | 0x9e | 0x9f) => self.start(Ignored, b"\x1bX"),
            (_, 0x9b) => self.start(Control, b"\x1b["),
            (_, 0x9d) => self.start(Command, b"\x1b]"),
            // The other control characters above U+0080; xterm knows three of them.
            (_, 0x80..=0x9f) => {
                self.start(Nothing, b"");
                if matches!(c, 0x84 | 0x85 | 0x88) {
                    self.sequence.extend([0x1b, c as u8 - 0x40]);
                    self.finish(terminal);
                }
                terminal.printed = false;
            }
            (Nothing | Escape | Control, 0..=0x1f) => {
                self.parser.advance(terminal, bytes);
                terminal.printed = false;
            }
            (Device, 0..=0x1f) => self.push(bytes),
            (_, 0..=0x1f) => {}
            (Command, _) => self.push(bytes),
            (_, 0x7f) => {}
            (Escape | Control | DeviceHead | Ignored, 0xa0..) => self.start(Nothing, b""),
            (Escape, b) if self.sequence.len() == 1 => {
                self.push(bytes);
                match b as u8 {
                    b'[' => self.inside = Control,
                    b']' => self.inside = Command,
                    b'P' => self.inside = DeviceHead,
                    b'X' | b'^' | b'_' => self.inside = Ignored,
                    0x20..=0x2f => {}
                    _ => self.finish(terminal),
                }
            }
            (Escape, 0x30..) | (Control, 0x40..) => {
                self.push(bytes);
                self.finish(terminal);
            }
            (DeviceHead, 0x40..) => {
                self.push(bytes);
                self.inside = Device;
            }
            (Escape | Control | DeviceHead | Device, _) => self.push(bytes),
            (Ignored | Nothing, _) => {}
        }
    }

    fn start(&mut self, inside: Inside, sequence: &[u8]) {
        self.inside = inside;
        self.too_long = false;
        self.sequence.clear();
        self.sequence.extend(sequence);
    }

    fn push(&mut self, bytes: &[u8]) {
        if self.too_long {
            return;
        }
        if self.sequence.len() + bytes.len() <= LONGEST {
            return self.sequence.extend(bytes);
        }
        self.too_long = true;
        self.sequence.clear();
        self.sequence.extend(match self.inside {
            Inside::Control => b"\x1b[0<".as_slice(),
            Inside::Command => b"\x1b]9999;",
            Inside::DeviceHead | Inside::Device => b"\x1bPz",
            Inside::Escape | Inside::Ignored | Inside::Nothing => b"\x1b  ",
        });
    }

    fn finish(&mut self, terminal: &mut Terminal) {
        if !self.too_long && !terminal.carry_out(&self.sequence) {
            self.parser.advance(terminal, &self.sequence);
        }
        terminal.printed = false;
        self.start(Inside::Nothing, b"");
    }

    fn finish_string(&mut self, terminal: &mut Terminal) {
        let string = || std::str::from_utf8(&self.sequence[2..]).unwrap_or_default();
        match self.inside {
            _ if self.too_long => {}
            Inside::Command => terminal.command(string()),
            Inside::Device => terminal.device(string()),
            _ => {}
        }
        if matches!(self.inside, Inside::Command | Inside::Device) {
            terminal.printed = false;
        }
    }
}

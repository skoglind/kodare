//! `points`: plays a recording into the model and prints its state and a snapshot at each byte offset (`compare.mjs`).
//! `cost`: time and memory for a file of output (Linux).
#[path = "../../../src-tauri/crates/kodare-terminals/src/pty/screen/mod.rs"]
#[allow(dead_code)] // The app's module: only a part of it is used here.
mod screen;

use alacritty_terminal::grid::{Dimensions, Grid};
use alacritty_terminal::index::{Column, Line};
use alacritty_terminal::term::cell::{Cell, Flags};
use alacritty_terminal::term::TermMode;
use alacritty_terminal::vte::ansi::Color;
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use screen::{shown, Screen, Terminal};
use serde_json::{json, Value};

enum Event {
    Bytes(Vec<u8>),
    Size(u16, u16),
}

/// The first size, and what followed.
fn load(path: &str) -> ((u16, u16), Vec<Event>) {
    let mut first = (80, 24);
    let mut events = vec![];
    for line in std::fs::read_to_string(path).unwrap().lines() {
        let line: Value = serde_json::from_str(line).unwrap();
        let size = |key: &str| {
            let numbers = line[key].as_array()?;
            Some((numbers[0].as_u64()? as u16, numbers[1].as_u64()? as u16))
        };
        if let Some(size) = size("size") {
            first = size;
        }
        if let Some((columns, rows)) = size("resize") {
            events.push(Event::Size(columns, rows));
        }
        if let Some(bytes) = line["b"].as_str() {
            events.push(Event::Bytes(B64.decode(bytes).unwrap()));
        }
    }
    (first, events)
}

fn colour(c: Color) -> String {
    match c {
        Color::Named(n) if (n as usize) < 16 => format!("{}", n as usize),
        Color::Named(_) => "-".into(),
        Color::Indexed(i) => format!("{i}"),
        Color::Spec(c) => format!("#{:02x}{:02x}{:02x}", c.r, c.g, c.b),
    }
}

fn style(t: &Terminal, c: &Cell) -> String {
    let mut style = format!("{}/{}/", colour(c.fg), colour(c.bg));
    for (flag, name) in [
        (Flags::BOLD, "b"),
        (Flags::DIM, "d"),
        (Flags::ITALIC, "i"),
        (Flags::UNDERLINE, "u1"),
        (Flags::DOUBLE_UNDERLINE, "u2"),
        (Flags::UNDERCURL, "u3"),
        (Flags::DOTTED_UNDERLINE, "u4"),
        (Flags::DASHED_UNDERLINE, "u5"),
        (Flags::INVERSE, "v"),
        (Flags::HIDDEN, "h"),
        (Flags::STRIKEOUT, "s"),
    ] {
        if c.flags.contains(flag) {
            style += name;
        }
    }
    if let Some(c) = c.underline_color() {
        style += &format!("U{}", colour(c));
    }
    if let Some((_, address)) = c.hyperlink().and_then(|link| t.links.get(&link)) {
        style += &format!("L{address}");
    }
    style
}

fn grid(t: &Terminal, g: &Grid<Cell>) -> Value {
    let columns = g.columns();
    let last = |l: i32| &g[Line(l)][Column(columns - 1)];
    let first = g.topmost_line().0;
    let rows: Vec<Value> = (first..=g.bottommost_line().0)
        .map(|l| {
            let (mut texts, mut styles) = (vec![], vec![]);
            for x in 0..columns {
                let c = &g[Line(l)][Column(x)];
                let mut text = String::new();
                if !c.flags.contains(Flags::WIDE_CHAR_SPACER) {
                    text.push(shown(c.c));
                    text.extend(c.zerowidth().into_iter().flatten());
                }
                texts.push(text);
                styles.push(style(t, c));
            }
            let wrapped = l > first && last(l - 1).flags.contains(Flags::WRAPLINE);
            json!([texts.join("\u{1}"), styles.join("\u{1}"), wrapped])
        })
        .collect();
    let cursor = &g.cursor;
    json!({
        "rows": rows,
        "x": cursor.point.column.0 + usize::from(cursor.input_needs_wrap),
        "y": cursor.point.line.0,
        "h": g.history_size(),
    })
}

fn state(screen: &mut Screen) -> Value {
    screen.look(|t, normal, alternate| {
        let mode = |mode| t.term.mode().contains(mode);
        let (top, bottom) = t.margins.region;
        let tabs: Vec<usize> = (0..normal.columns())
            .filter(|c| t.margins.tabs[*c])
            .collect();
        json!({
            "main": grid(t, normal),
            "alt": alternate.map(|g| grid(t, g)),
            "title": t.title,
            "region": [top, bottom],
            "tabs": tabs,
            "pen": style(t, &alternate.unwrap_or(normal).cursor.template),
            "modes": {
                "appCursor": mode(TermMode::APP_CURSOR),
                "appKeypad": mode(TermMode::APP_KEYPAD),
                "paste": mode(TermMode::BRACKETED_PASTE),
                "origin": mode(TermMode::ORIGIN),
                "focus": mode(TermMode::FOCUS_IN_OUT),
                "wrap": mode(TermMode::LINE_WRAP),
                "insert": mode(TermMode::INSERT),
                "hidden": !mode(TermMode::SHOW_CURSOR),
                "mouse": t.mouse,
                "enc": t.mouse_encoding,
                "sync": t.synchronized,
                "revwrap": t.reverse_wrap,
                "blinks": t.cursor_blinks,
            },
        })
    })
}

/// Of this process, in kB.
fn memory() -> usize {
    let rollup = std::fs::read_to_string("/proc/self/smaps_rollup").unwrap();
    let line = rollup.lines().find(|l| l.starts_with("Pss:")).unwrap();
    line.split_whitespace().nth(1).unwrap().parse().unwrap()
}

/// <recording> <offset,offset,...>
fn points(arguments: &[String]) {
    let ((columns, rows), events) = load(&arguments[0]);
    let mut screen = Screen::new(columns, rows);
    let points: Vec<usize> = arguments[1]
        .split(',')
        .map(|x| x.parse().unwrap())
        .collect();
    let mut points = points.into_iter().peekable();
    let mut at = 0;
    let mut answers = vec![];
    for event in &events {
        let bytes = match event {
            Event::Size(columns, rows) => {
                screen.resize(*columns, *rows);
                continue;
            }
            Event::Bytes(bytes) => bytes,
        };
        let mut from = 0;
        while let Some(point) = points.next_if(|p| *p <= at + bytes.len()) {
            answers.extend(screen.feed(&bytes[from..point - at]));
            from = point - at;
            let before = state(&mut screen);
            let snapshot = screen.snapshot();
            assert_eq!(before, state(&mut screen), "a snapshot changes nothing");
            let (columns, rows) = screen.size();
            println!(
                "{}",
                json!({"at": point, "cols": columns, "rows": rows, "inside": screen.is_inside(), "state": before,
                    "snap": B64.encode(snapshot), "answers": String::from_utf8_lossy(&answers)})
            );
        }
        answers.extend(screen.feed(&bytes[from..]));
        at += bytes.len();
    }
}

/// <file of bytes> <columns> <rows>
fn cost(arguments: &[String]) {
    let data = std::fs::read(&arguments[0]).unwrap();
    let base = memory();
    let mut screen = Screen::new(arguments[1].parse().unwrap(), arguments[2].parse().unwrap());
    let start = std::time::Instant::now();
    for piece in data.chunks(65536) {
        let _ = screen.feed(piece);
    }
    let seconds = start.elapsed().as_secs_f64();
    println!(
        "{:.0} MB/s, {:.1} MB of memory",
        data.len() as f64 / seconds / 1e6,
        (memory() - base) as f64 / 1e3
    );
    let start = std::time::Instant::now();
    let snapshot = screen.snapshot();
    println!(
        "snapshot {:.1} ms, {:.2} MB",
        start.elapsed().as_secs_f64() * 1e3,
        snapshot.len() as f64 / 1e6
    );
}

fn main() {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    match arguments.first().map(String::as_str) {
        Some("points") => points(&arguments[1..]),
        Some("cost") => cost(&arguments[1..]),
        _ => panic!("points or cost"),
    }
}

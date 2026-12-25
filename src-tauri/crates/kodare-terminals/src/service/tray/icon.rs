//! The icon: Kodare's own, with a badge at the lower right whose shape tells the state, as colours alone do not.

use std::sync::OnceLock;

use crate::service::doing::Doing;

/// Width, height and the pixels: ARGB, the first byte is alpha.
pub type Pixmap = (i32, i32, Vec<u8>);

const PICTURES: [&[u8]; 2] = [
    include_bytes!("../../../../../icons/32x32.png"),
    include_bytes!("../../../../../icons/64x64.png"),
];

/// For the desktop to choose from.
pub fn pixmaps(doing: Doing) -> Vec<Pixmap> {
    static BASE: OnceLock<Vec<Pixmap>> = OnceLock::new();
    let mut maps = BASE
        .get_or_init(|| PICTURES.iter().filter_map(|png| decode(png)).collect())
        .clone();
    for map in &mut maps {
        badge(map, doing);
    }
    maps
}

fn decode(png: &[u8]) -> Option<Pixmap> {
    let mut reader = png::Decoder::new(std::io::Cursor::new(png))
        .read_info()
        .ok()?;
    let mut pixels = vec![0; reader.output_buffer_size()?];
    let info = reader.next_frame(&mut pixels).ok()?;
    if (info.color_type, info.bit_depth) != (png::ColorType::Rgba, png::BitDepth::Eight) {
        return None;
    }
    pixels.truncate(info.buffer_size());
    for pixel in pixels.as_chunks_mut::<4>().0 {
        pixel.rotate_right(1);
    }
    Some((info.width as i32, info.height as i32, pixels))
}

type Rgb = [u8; 3];
const WHITE: Rgb = [255, 255, 255];
const GREEN: Rgb = [46, 160, 67];
const AMBER: Rgb = [240, 173, 38];
const RED: Rgb = [218, 54, 51];

fn from_middle(x: f32, y: f32) -> f32 {
    (x * x + y * y).sqrt()
}

/// The badge's colour at a point, from its middle and in its radius. None: the icon is seen there.
fn at(doing: Doing, x: f32, y: f32) -> Option<Rgb> {
    let from = from_middle(x, y);
    if from > 1.0 {
        return None;
    }
    match doing {
        Doing::Rests => None,
        // A triangle that points on.
        Doing::Works | Doing::Runs => {
            let on = x > -0.35 && x < 0.6 && y.abs() < (0.6 - x) * 0.6;
            Some(if on { WHITE } else { GREEN })
        }
        // A ring.
        Doing::Waits => (from > 0.5).then_some(AMBER),
        // An exclamation mark.
        Doing::Asks => {
            let on = x.abs() < 0.17 && (-0.65..0.15).contains(&y) || from_middle(x, y - 0.48) < 0.2;
            Some(if on { WHITE } else { RED })
        }
    }
}

/// Points in a pixel, each way: for smooth edges.
const FINE: usize = 4;

fn badge((width, height, pixels): &mut Pixmap, doing: Doing) {
    if doing == Doing::Rests {
        return;
    }
    let (w, h) = (*width as usize, *height as usize);
    let radius = w as f32 * if doing == Doing::Asks { 0.32 } else { 0.27 };
    let (cx, cy) = (w as f32 - radius, h as f32 - radius);
    // Cut out around it, to stand apart from the icon.
    let gap = 1.0 + 0.05 * w as f32 / radius;
    for py in 0..h {
        for px in 0..w {
            let (mut colour, mut hits, mut cut) = ([0u32; 3], 0u32, 0u32);
            for i in 0..FINE * FINE {
                let at_point = |p: usize, i: usize| p as f32 + (i as f32 + 0.5) / FINE as f32;
                let x = (at_point(px, i % FINE) - cx) / radius;
                let y = (at_point(py, i / FINE) - cy) / radius;
                if let Some(rgb) = at(doing, x, y) {
                    hits += 1;
                    for (sum, part) in colour.iter_mut().zip(rgb) {
                        *sum += u32::from(part);
                    }
                } else if from_middle(x, y) < gap {
                    cut += 1;
                }
            }
            if hits + cut == 0 {
                continue;
            }
            let all = (FINE * FINE) as u32;
            let pixel = &mut pixels[(py * w + px) * 4..][..4];
            let below = u32::from(pixel[0]) * (all - hits - cut);
            let alpha = 255 * hits + below;
            for (part, sum) in pixel[1..].iter_mut().zip(colour) {
                let mixed = sum * 255 + u32::from(*part) * below;
                *part = (mixed / alpha.max(1)) as u8;
            }
            pixel[0] = (alpha / all) as u8;
        }
    }
}

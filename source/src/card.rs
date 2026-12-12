//! A weapon's stats card: its picture on top, its name, and its stats listed under it, as one PNG an agent sends to
//! any chat (the owner, 2026-12-11: "a picture of the weapon and all its stats listed below it").
use ab_glyph::{Font, FontRef, PxScale, ScaleFont};
use image::{imageops, Rgba, RgbaImage};

const W: u32 = 1080;
const PAD: i32 = 56;
const BG: [u8; 4] = [13, 17, 23, 255];
const PANEL: [u8; 4] = [22, 28, 37, 255];
const ACCENT: [u8; 4] = [127, 227, 255, 255];
const TEXT: [u8; 4] = [230, 237, 247, 255];
const DIM: [u8; 4] = [148, 163, 184, 255];
const RULE: [u8; 4] = [48, 58, 72, 255];

static REGULAR: &[u8] = include_bytes!("../assets/fonts/DejaVuSans.ttf");
static BOLD: &[u8] = include_bytes!("../assets/fonts/DejaVuSans-Bold.ttf");

/// One row of the card: a label and its value; a heading row has no value and starts a section.
pub struct Row {
    pub label: String,
    pub value: Option<String>,
}

fn fill(img: &mut RgbaImage, x: i32, y: i32, w: i32, h: i32, c: [u8; 4]) {
    for yy in y.max(0)..(y + h).min(img.height() as i32) {
        for xx in x.max(0)..(x + w).min(img.width() as i32) {
            img.put_pixel(xx as u32, yy as u32, Rgba(c));
        }
    }
}

fn blend(img: &mut RgbaImage, x: i32, y: i32, c: [u8; 4], a: f32) {
    if x < 0 || y < 0 || x >= img.width() as i32 || y >= img.height() as i32 || a <= 0.0 {
        return;
    }
    let p = img.get_pixel_mut(x as u32, y as u32);
    let a = a.min(1.0);
    for (o, n) in p.0.iter_mut().zip(c).take(3) {
        *o = (*o as f32 * (1.0 - a) + n as f32 * a).round() as u8;
    }
}

fn width(font: &FontRef, px: f32, s: &str) -> f32 {
    let f = font.as_scaled(PxScale::from(px));
    let mut w = 0.0;
    let mut last = None;
    for ch in s.chars() {
        let id = f.glyph_id(ch);
        if let Some(l) = last {
            w += f.kern(l, id);
        }
        w += f.h_advance(id);
        last = Some(id);
    }
    w
}

/// Text with its baseline at y; cut with an ellipsis to fit `max` pixels.
fn text(img: &mut RgbaImage, font: &FontRef, px: f32, (x, y): (f32, f32), c: [u8; 4], s: &str, max: f32) {
    let mut base: Vec<char> = s.chars().collect();
    let mut s = s.to_string();
    while width(font, px, &s) > max && base.len() > 1 {
        base.pop();
        s = format!("{}…", base.iter().collect::<String>().trim_end());
    }
    let f = font.as_scaled(PxScale::from(px));
    let mut cx = x;
    let mut last = None;
    for ch in s.chars() {
        let id = f.glyph_id(ch);
        if let Some(l) = last {
            cx += f.kern(l, id);
        }
        let g = id.with_scale_and_position(PxScale::from(px), ab_glyph::point(cx, y));
        if let Some(o) = font.outline_glyph(g) {
            let b = o.px_bounds();
            o.draw(|gx, gy, a| blend(img, b.min.x as i32 + gx as i32, b.min.y as i32 + gy as i32, c, a));
        }
        cx += f.h_advance(id);
        last = Some(id);
    }
}

/// The card. `photo` is the weapon's picture (PNG or JPEG bytes); without one the card is the stats alone.
pub fn weapon_card(photo: Option<&[u8]>, title: &str, subtitle: &str, rows: &[Row]) -> Result<Vec<u8>, String> {
    let regular = FontRef::try_from_slice(REGULAR).map_err(|e| e.to_string())?;
    let bold = FontRef::try_from_slice(BOLD).map_err(|e| e.to_string())?;
    let pic = photo.and_then(|b| image::load_from_memory(b).ok()).map(|i| i.to_rgba8());
    let pic_h: i32 = if pic.is_some() { 620 } else { 0 };
    let row_h = 58;
    let heads = rows.iter().filter(|r| r.value.is_none()).count() as i32;
    let h = pic_h + 40 + 70 + 50 + 30 + rows.len() as i32 * row_h + heads * 26 + PAD;
    let mut img = RgbaImage::from_pixel(W, h as u32, Rgba(BG));
    if let Some(p) = pic {
        fill(&mut img, 0, 0, W as i32, pic_h, PANEL);
        let (pw, ph) = (p.width() as f32, p.height() as f32);
        let k = ((W as f32 - 2.0 * PAD as f32) / pw).min((pic_h as f32 - 60.0) / ph);
        let (nw, nh) = ((pw * k).round().max(1.0) as u32, (ph * k).round().max(1.0) as u32);
        let r = imageops::resize(&p, nw, nh, imageops::FilterType::Lanczos3);
        imageops::overlay(&mut img, &r, ((W - nw) / 2) as i64, ((pic_h as u32 - nh) / 2) as i64);
        fill(&mut img, 0, pic_h - 4, W as i32, 4, ACCENT);
    }
    let maxw = (W as i32 - 2 * PAD) as f32;
    let mut y = pic_h + 40 + 58;
    text(&mut img, &bold, 60.0, (PAD as f32, y as f32), TEXT, title, maxw);
    y += 50;
    text(&mut img, &regular, 30.0, (PAD as f32, y as f32), ACCENT, subtitle, maxw);
    y += 30;
    for r in rows {
        match &r.value {
            None => {
                y += 26 + 44;
                text(&mut img, &bold, 26.0, (PAD as f32, y as f32), ACCENT, &r.label.to_uppercase(), maxw);
                y += row_h - 44;
            }
            Some(v) => {
                y += row_h;
                fill(&mut img, PAD, y - row_h + 6, W as i32 - 2 * PAD, 1, RULE);
                let vw = width(&bold, 34.0, v).min(maxw * 0.55);
                text(&mut img, &regular, 32.0, (PAD as f32, (y - 14) as f32), DIM, &r.label, maxw - vw - 24.0);
                text(&mut img, &bold, 34.0, (W as f32 - PAD as f32 - vw, (y - 14) as f32), TEXT, v, maxw * 0.55);
            }
        }
    }
    let mut out = std::io::Cursor::new(Vec::new());
    img.write_to(&mut out, image::ImageFormat::Png).map_err(|e| e.to_string())?;
    Ok(out.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_card_is_a_png_with_its_rows() {
        let rows = vec![Row { label: "Kills".into(), value: None }, Row { label: "Bots".into(), value: Some("7".into()) }];
        let png = weapon_card(None, "AKM Rifle", "#3 of 500", &rows).unwrap();
        assert_eq!(&png[1..4], b"PNG");
        let img = image::load_from_memory(&png).unwrap();
        assert_eq!(img.width(), W);
    }
}

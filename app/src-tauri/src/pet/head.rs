//! Each populated cell stores [contact x, contact y, clockwise radians, fitted width, fitted height].
use super::import::{CELL_HEIGHT, CELL_WIDTH};
use image::RgbaImage;

pub(super) type Anchors = Vec<Vec<Option<[f64; 5]>>>;

pub(super) fn estimate(sheet: &RgbaImage, counts: &[u8]) -> Anchors {
    counts
        .iter()
        .enumerate()
        .map(|(row, &count)| {
            (0..u32::from(count))
                .map(|col| estimate_cell(sheet, col * CELL_WIDTH, row as u32 * CELL_HEIGHT))
                .collect()
        })
        .collect()
}

// Same 4-connected opaque body and median of three roof samples as projected_anchor.
fn estimate_cell(sheet: &RgbaImage, left: u32, top: u32) -> Option<[f64; 5]> {
    const W: usize = CELL_WIDTH as usize;
    const H: usize = CELL_HEIGHT as usize;
    let mut solid = Vec::with_capacity(W * H);
    for y in 0..CELL_HEIGHT {
        for x in 0..CELL_WIDTH {
            solid.push(sheet.get_pixel(left + x, top + y)[3] >= 128);
        }
    }
    let mut largest = Vec::new();
    let mut component = Vec::new();
    for x in 0..W {
        for y in 0..H {
            let start = y * W + x;
            if !std::mem::take(&mut solid[start]) {
                continue;
            }
            component.clear();
            component.push(start);
            let mut index = 0;
            while let Some(&i) = component.get(index) {
                let mut visit = |n| {
                    if std::mem::take(&mut solid[n]) {
                        component.push(n);
                    }
                };
                if i % W > 0 {
                    visit(i - 1);
                }
                if i % W + 1 < W {
                    visit(i + 1);
                }
                if i >= W {
                    visit(i - W);
                }
                if i + W < W * H {
                    visit(i + W);
                }
                index += 1;
            }
            if component.len() > largest.len() {
                std::mem::swap(&mut largest, &mut component);
            }
        }
    }
    let peak = largest.iter().min()? / W;
    let mut roof = [H; W];
    let (mut min, mut max) = (W, 0);
    for i in largest {
        let (x, y) = (i % W, i / W);
        roof[x] = roof[x].min(y);
        if y <= peak + 13 {
            min = min.min(x);
            max = max.max(x);
        }
    }
    let x = (min + max) as f64 / 2.0 + 0.5;
    let mut heights: Vec<_> = [-2., 0., 2.]
        .iter()
        .filter_map(|shift| {
            roof.iter()
                .enumerate()
                .filter(|(col, y)| **y < H && (*col as f64 + 0.5 - x - shift).abs() <= 0.8)
                .map(|(_, y)| *y)
                .min()
        })
        .collect();
    heights.sort_unstable();
    if heights.is_empty() {
        return None;
    }
    let mut y = (heights[heights.len() / 2] + heights[(heights.len() - 1) / 2]) as f64 * 0.5 + 0.5;
    let (mut width, mut height) = (40., 22.);
    for _ in 0..5 {
        if x - width * 0.56 >= 0.75
            && x + width * 0.56 < W as f64 - 0.75
            && y - height >= 0.75
            && y + height * 0.19 < H as f64 - 0.75
        {
            break;
        }
        height *= 0.80;
        width *= 0.94;
        y += 0.65;
    }
    // Very tight edge cases: shrink around the detected contact, never push
    // the sticker sideways onto an unrelated part of the frame.
    width = width.min(((x - 0.75).min(W as f64 - 0.75 - x)) / 0.60);
    height = height.min(y - 0.75).min((H as f64 - 0.75 - y) / 0.22);
    (width >= 4. && height >= 2.).then_some([x, y, 0., width, height])
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn detached_pixels_and_translucent_frames_do_not_move_the_head() {
        let mut image = RgbaImage::new(CELL_WIDTH * 3, CELL_HEIGHT);
        for (col, dx) in [(0, 0), (1, 8)] {
            let left = CELL_WIDTH * col;
            image.put_pixel(left + 10, 2, image::Rgba([0, 0, 0, 255]));
            for x in 40..60 {
                for y in 50..90 {
                    image.put_pixel(left + x + dx, y + dx, image::Rgba([0, 0, 0, 255]));
                }
            }
        }
        image.put_pixel(2 * CELL_WIDTH + 10, 2, image::Rgba([0, 0, 0, 63]));
        let heads = estimate(&image, &[3]);
        assert_eq!(
            heads[0],
            [
                Some([50., 50.5, 0., 40., 22.]),
                Some([58., 58.5, 0., 40., 22.]),
                None
            ]
        );
    }
}

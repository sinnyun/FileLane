//! OKLab color conversion, quantization buckets, Delta-E distance, and dominant
//! color extraction from a small (e.g. 64x64) RGBA buffer without re-decoding originals.

use crate::shared::domain::AssetDominantColor;

const L_BINS: i32 = 6;
const A_BINS: i32 = 6;
const B_BINS: i32 = 6;

#[inline]
fn srgb_to_linear(c: f32) -> f32 {
    if c <= 0.04045 {
        c / 12.92
    } else {
        ((c + 0.055) / 1.055).powf(2.4)
    }
}

/// Convert sRGB bytes (0..=255) into OKLab `[L, a, b]`.
pub fn srgb_to_oklab(r: u8, g: u8, b: u8) -> [f32; 3] {
    let lr = srgb_to_linear(r as f32 / 255.0);
    let lg = srgb_to_linear(g as f32 / 255.0);
    let lb = srgb_to_linear(b as f32 / 255.0);

    let l = 0.41222147 * lr + 0.53633254 * lg + 0.051445995 * lb;
    let m = 0.2119035 * lr + 0.6806995 * lg + 0.10739696 * lb;
    let s = 0.08830246 * lr + 0.28171884 * lg + 0.6299787 * lb;

    let l_ = l.cbrt();
    let m_ = m.cbrt();
    let s_ = s.cbrt();

    [
        0.21045426 * l_ + 0.7936178 * m_ - 0.004072047 * s_,
        1.9779985 * l_ - 2.4285922 * m_ + 0.4505937 * s_,
        0.025904037 * l_ + 0.78277177 * m_ - 0.80867577 * s_,
    ]
}

/// Parse `#RGB` or `#RRGGBB` hex string into `(r, g, b)`.
pub fn parse_hex_color(hex: &str) -> Option<(u8, u8, u8)> {
    let trimmed = hex.trim().trim_start_matches('#');
    match trimmed.len() {
        3 => {
            let r = u8::from_str_radix(&trimmed[0..1], 16).ok()?;
            let g = u8::from_str_radix(&trimmed[1..2], 16).ok()?;
            let b = u8::from_str_radix(&trimmed[2..3], 16).ok()?;
            Some((r * 17, g * 17, b * 17))
        }
        6 => {
            let r = u8::from_str_radix(&trimmed[0..2], 16).ok()?;
            let g = u8::from_str_radix(&trimmed[2..4], 16).ok()?;
            let b = u8::from_str_radix(&trimmed[4..6], 16).ok()?;
            Some((r, g, b))
        }
        _ => None,
    }
}

/// Quantize OKLab coordinates into a compact 6x6x6 integer bucket ID (0..215)
/// for fast indexed SQLite coarse filtering.
pub fn oklab_bucket(l: f32, a: f32, b: f32) -> i32 {
    let li = ((l.clamp(0.0, 0.9999) * L_BINS as f32) as i32).clamp(0, L_BINS - 1);
    let ai = ((((a + 0.35) / 0.70).clamp(0.0, 0.9999) * A_BINS as f32) as i32).clamp(0, A_BINS - 1);
    let bi = ((((b + 0.35) / 0.70).clamp(0.0, 0.9999) * B_BINS as f32) as i32).clamp(0, B_BINS - 1);
    (li * A_BINS + ai) * B_BINS + bi
}

/// Return all bucket IDs within Manhattan/Chebyshev `radius` of `(l, a, b)`.
pub fn nearby_buckets(l: f32, a: f32, b: f32, radius: i32) -> Vec<i32> {
    let li = ((l.clamp(0.0, 0.9999) * L_BINS as f32) as i32).clamp(0, L_BINS - 1);
    let ai = ((((a + 0.35) / 0.70).clamp(0.0, 0.9999) * A_BINS as f32) as i32).clamp(0, A_BINS - 1);
    let bi = ((((b + 0.35) / 0.70).clamp(0.0, 0.9999) * B_BINS as f32) as i32).clamp(0, B_BINS - 1);
    let r = radius.clamp(0, 3);
    let mut out = Vec::new();
    for dl in -r..=r {
        let nl = li + dl;
        if !(0..L_BINS).contains(&nl) {
            continue;
        }
        for da in -r..=r {
            let na = ai + da;
            if !(0..A_BINS).contains(&na) {
                continue;
            }
            for db in -r..=r {
                let nb = bi + db;
                if !(0..B_BINS).contains(&nb) {
                    continue;
                }
                out.push((nl * A_BINS + na) * B_BINS + nb);
            }
        }
    }
    out
}

#[inline]
pub fn oklab_delta_e_sq(c1: [f32; 3], c2: [f32; 3]) -> f32 {
    let dl = c1[0] - c2[0];
    let da = c1[1] - c2[1];
    let db = c1[2] - c2[2];
    dl * dl + da * da + db * db
}

/// Extract up to `max_colors` dominant colors from an RGBA buffer (recommended <= 64x64).
/// Uses a fast 4-bit-per-channel histogram quantization with greedy merge in OKLab space.
pub fn extract_dominant_colors_from_rgba(
    rgba: &[u8],
    width: u32,
    height: u32,
    max_colors: usize,
) -> Vec<AssetDominantColor> {
    if width == 0 || height == 0 || max_colors == 0 || rgba.len() < (width as usize * height as usize * 4) {
        return Vec::new();
    }

    // 4-bit quantization per channel (16x16x16 = 4096 bins), sample stride keeps work bounded.
    let total_pixels = width as usize * height as usize;
    let stride = (total_pixels / 4096).max(1);
    let mut bins = std::collections::HashMap::<u16, (u64, u64, u64, u64)>::new();
    let mut sampled: u64 = 0;

    let mut idx = 0;
    while idx < total_pixels {
        let base = idx * 4;
        let a = rgba[base + 3];
        if a >= 32 {
            let r = rgba[base];
            let g = rgba[base + 1];
            let b = rgba[base + 2];
            let key = (((r >> 4) as u16) << 8) | (((g >> 4) as u16) << 4) | ((b >> 4) as u16);
            let entry = bins.entry(key).or_insert((0, 0, 0, 0));
            entry.0 += r as u64;
            entry.1 += g as u64;
            entry.2 += b as u64;
            entry.3 += 1;
            sampled += 1;
        }
        idx += stride;
    }

    if sampled == 0 {
        return Vec::new();
    }

    let mut candidates: Vec<(u8, u8, u8, [f32; 3], u64)> = bins
        .into_values()
        .map(|(sr, sg, sb, count)| {
            let r = (sr / count) as u8;
            let g = (sg / count) as u8;
            let b = (sb / count) as u8;
            let lab = srgb_to_oklab(r, g, b);
            (r, g, b, lab, count)
        })
        .collect();
    candidates.sort_by(|a, b| b.4.cmp(&a.4));

    // Greedily pick well-separated colors in OKLab space, merging close neighbors into the peak.
    let merge_dist_sq = 0.06_f32 * 0.06_f32;
    let mut selected: Vec<(u8, u8, u8, [f32; 3], u64)> = Vec::new();
    for (r, g, b, lab, count) in candidates {
        if let Some(existing) = selected
            .iter_mut()
            .find(|(_, _, _, elab, _)| oklab_delta_e_sq(*elab, lab) < merge_dist_sq)
        {
            existing.4 += count;
        } else if selected.len() < max_colors {
            selected.push((r, g, b, lab, count));
        }
    }

    selected.sort_by(|a, b| b.4.cmp(&a.4));
    let weight_sum: f32 = selected.iter().map(|c| c.4 as f32).sum::<f32>().max(1.0);
    selected
        .into_iter()
        .map(|(r, g, b, lab, count)| AssetDominantColor {
            hex: format!("#{r:02x}{g:02x}{b:02x}"),
            lab,
            bucket: oklab_bucket(lab[0], lab[1], lab[2]),
            weight: (count as f32 / weight_sum * 1000.0).round() / 1000.0,
        })
        .collect()
}

/// Compute a 64-bit difference hash (dHash) from an RGBA image buffer by sampling
/// a 9x8 grayscale grid and comparing horizontally adjacent pixels.
pub fn compute_dhash_from_rgba(rgba: &[u8], width: u32, height: u32) -> Option<u64> {
    if width < 2 || height < 2 || rgba.len() < (width as usize * height as usize * 4) {
        return None;
    }
    let mut gray = [0.0f32; 9 * 8];
    for gy in 0..8usize {
        let sy = ((gy as f32 + 0.5) * height as f32 / 8.0) as u32;
        let y = sy.min(height - 1) as usize;
        for gx in 0..9usize {
            let sx = ((gx as f32 + 0.5) * width as f32 / 9.0) as u32;
            let x = sx.min(width - 1) as usize;
            let base = (y * width as usize + x) * 4;
            let r = rgba[base] as f32;
            let g = rgba[base + 1] as f32;
            let b = rgba[base + 2] as f32;
            gray[gy * 9 + gx] = 0.299 * r + 0.587 * g + 0.114 * b;
        }
    }
    let mut hash = 0u64;
    for gy in 0..8usize {
        for gx in 0..8usize {
            if gray[gy * 9 + gx] > gray[gy * 9 + gx + 1] {
                hash |= 1u64 << (gy * 8 + gx);
            }
        }
    }
    Some(hash)
}

#[inline]
pub fn format_phash(hash: u64) -> String {
    format!("{hash:016x}")
}

#[inline]
pub fn parse_phash(hex: &str) -> Option<u64> {
    u64::from_str_radix(hex.trim(), 16).ok()
}

#[inline]
pub fn hamming_distance_u64(a: u64, b: u64) -> u32 {
    (a ^ b).count_ones()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_dominant_colors_from_solid_and_split_rgba() {
        let mut rgba = Vec::with_capacity(16 * 16 * 4);
        for y in 0..16 {
            for _x in 0..16 {
                if y < 12 {
                    rgba.extend_from_slice(&[220, 40, 40, 255]);
                } else {
                    rgba.extend_from_slice(&[30, 80, 220, 255]);
                }
            }
        }
        let colors = extract_dominant_colors_from_rgba(&rgba, 16, 16, 5);
        assert_eq!(colors.len(), 2);
        assert_eq!(colors[0].hex, "#dc2828");
        assert!(colors[0].weight > 0.7);
        assert_eq!(colors[1].hex, "#1e50dc");
    }

    #[test]
    fn nearby_buckets_contains_self_and_neighbors() {
        let lab = srgb_to_oklab(200, 50, 50);
        let center = oklab_bucket(lab[0], lab[1], lab[2]);
        let near = nearby_buckets(lab[0], lab[1], lab[2], 1);
        assert!(near.contains(&center));
        assert!(near.len() >= 8);
    }
}

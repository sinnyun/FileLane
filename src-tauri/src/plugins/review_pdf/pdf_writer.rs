//! Review deck host-side image decoding facade. Encoding is a pure module.
use std::path::PathBuf;

use super::pdf_encoder::encode_decoded_images_to_a3_pdf;
pub use super::pdf_encoder::{
    A3_LONG_PT, A3_SHORT_PT, DPI_LADDER, PAGE_MARGIN_PT, PdfOrientation, QUALITY_MAX, QUALITY_MIN,
};

/// Encode images into an A3 PDF, stepping down DPI and binary-searching JPEG
/// quality so the output stays at or below `max_bytes` whenever possible.
pub fn encode_images_to_a3_pdf<F>(
    image_paths: &[PathBuf],
    orientation: PdfOrientation,
    max_bytes: u64,
    on_progress: F,
) -> Result<(Vec<u8>, u32, u8), String>
where
    F: Fn(String),
{
    if image_paths.is_empty() {
        return Err("没有可合成为 PDF 的页面图片".to_string());
    }

    let mut images = Vec::with_capacity(image_paths.len());
    for (idx, path) in image_paths.iter().enumerate() {
        on_progress(format!(
            "正在读取第 {}/{} 页图片…",
            idx + 1,
            image_paths.len()
        ));
        let img =
            image::open(path).map_err(|e| format!("无法解码图片 ({}): {e}", path.display()))?;
        images.push(img);
    }

    encode_decoded_images_to_a3_pdf(&images, orientation, max_bytes, on_progress)
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageBuffer, Rgb};
    use std::path::Path;

    #[test]
    fn builds_valid_two_page_a3_pdf_and_compresses_under_target() {
        let dir = tempfile::tempdir().unwrap();
        let img1 = dir.path().join("p1.png");
        let img2 = dir.path().join("p2.png");

        let make_img = |path: &Path, seed: u8| {
            let buf: ImageBuffer<Rgb<u8>, Vec<u8>> = ImageBuffer::from_fn(640, 480, |x, y| {
                Rgb([
                    ((x + u32::from(seed)) % 256) as u8,
                    ((y * 2) % 256) as u8,
                    (((x ^ y) + u32::from(seed)) % 256) as u8,
                ])
            });
            buf.save(path).unwrap();
        };
        make_img(&img1, 10);
        make_img(&img2, 90);

        let (pdf, dpi, quality) = encode_images_to_a3_pdf(
            &[img1.clone(), img2.clone()],
            PdfOrientation::Landscape,
            19 * 1024 * 1024,
            |_| {},
        )
        .unwrap();
        assert!(pdf.starts_with(b"%PDF-1.4"));
        assert!(pdf.ends_with(b"%%EOF\n"));
        assert_eq!(dpi, 200);
        assert_eq!(quality, QUALITY_MAX);
        assert!(String::from_utf8_lossy(&pdf).contains("/Count 2"));

        // Tight budget triggers adaptive compression.
        let (compact, _c_dpi, c_q) = encode_images_to_a3_pdf(
            &[img1, img2],
            PdfOrientation::Portrait,
            (pdf.len() / 2) as u64,
            |_| {},
        )
        .unwrap();
        assert!(compact.len() < pdf.len());
        assert!(c_q <= QUALITY_MAX);
    }
    #[test]
    fn pure_encoded_candidate_preserves_order_orientation_and_xref() {
        let rgb = ImageBuffer::from_fn(37, 11, |x, y| Rgb([x as u8, y as u8, 7]));
        let second = ImageBuffer::from_fn(17, 29, |x, y| Rgb([y as u8, 4, x as u8]));
        let first = image::DynamicImage::ImageRgb8(rgb.clone());
        let second = image::DynamicImage::ImageRgb8(second);
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("first.png");
        let b = dir.path().join("second.png");
        first.save(&a).unwrap();
        second.save(&b).unwrap();
        let snapshots = [std::fs::read(&a).unwrap(), std::fs::read(&b).unwrap()];

        let direct = encode_decoded_images_to_a3_pdf(
            &[first, second],
            PdfOrientation::Portrait,
            19 << 20,
            |_| {},
        )
        .unwrap();
        let builtin = encode_images_to_a3_pdf(
            &[a.clone(), b.clone()],
            PdfOrientation::Portrait,
            19 << 20,
            |_| {},
        )
        .unwrap();
        assert_eq!(direct, builtin);
        let pdf = direct.0;
        let text = String::from_utf8_lossy(&pdf);
        assert!(text.contains("/MediaBox [0 0 841.89 1190.55]"));
        assert!(text.contains("/Count 2"));
        let x1 = text.find("/Width 37 /Height 11").unwrap();
        let x2 = text.find("/Width 17 /Height 29").unwrap();
        assert!(x1 < x2);

        // Xref offsets are binary positions, not character/string offsets.
        let trailer = text.rsplit_once("startxref\n").unwrap().1;
        let index = trailer.lines().next().unwrap().parse::<usize>().unwrap();
        let xref = std::str::from_utf8(&pdf[index..]).unwrap();
        let mut rows = xref.lines();
        assert_eq!(rows.next(), Some("xref"));
        assert_eq!(rows.next(), Some("0 9"));
        assert!(rows.next().unwrap().ends_with("f "));
        for id in 1..=8 {
            let offset = rows
                .next()
                .unwrap()
                .split_whitespace()
                .next()
                .unwrap()
                .parse::<usize>()
                .unwrap();
            let marker = format!("{id} 0 obj\n");
            assert!(pdf[offset..].starts_with(marker.as_bytes()));
        }
        assert_eq!(std::fs::read(a).unwrap(), snapshots[0]);
        assert_eq!(std::fs::read(b).unwrap(), snapshots[1]);
        assert!(
            encode_decoded_images_to_a3_pdf(&[], PdfOrientation::Landscape, 1, |_| {}).is_err()
        );
    }
}

//! Pure PDF encoder used by the built-in ReviewDeck path.
//! Takes ordered decoded images and bounded encoding settings, returns bytes.
//! No filesystem, host service, project state, or final publication.
use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{DynamicImage, GenericImageView};
use serde::{Deserialize, Serialize};
use std::io::Cursor;

pub const A3_LONG_PT: f64 = 1190.55; // 420 mm
pub const A3_SHORT_PT: f64 = 841.89; // 297 mm
pub const PAGE_MARGIN_PT: f64 = 18.0;
pub const DPI_LADDER: [u32; 5] = [200, 150, 120, 96, 72];
pub const QUALITY_MAX: u8 = 88;
pub const QUALITY_MIN: u8 = 40;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum PdfOrientation {
    #[default]
    Landscape,
    Portrait,
}

impl PdfOrientation {
    pub fn page_size_pt(self) -> (f64, f64) {
        match self {
            PdfOrientation::Landscape => (A3_LONG_PT, A3_SHORT_PT),
            PdfOrientation::Portrait => (A3_SHORT_PT, A3_LONG_PT),
        }
    }
}

fn encode_jpeg_for_dpi(
    img: &DynamicImage,
    max_px_long: u32,
    quality: u8,
) -> Result<(Vec<u8>, u32, u32), String> {
    let (w, h) = img.dimensions();
    let longest = w.max(h);
    let resized = if longest > max_px_long && max_px_long > 0 {
        let scale = f64::from(max_px_long) / f64::from(longest);
        let nw = (f64::from(w) * scale).round().max(1.0) as u32;
        let nh = (f64::from(h) * scale).round().max(1.0) as u32;
        img.resize_exact(nw, nh, FilterType::Triangle)
    } else {
        img.clone()
    };
    let rgb = resized.to_rgb8();
    let (rw, rh) = rgb.dimensions();
    let mut buf = Vec::new();
    let mut encoder = JpegEncoder::new_with_quality(Cursor::new(&mut buf), quality);
    encoder
        .encode(rgb.as_raw(), rw, rh, image::ColorType::Rgb8.into())
        .map_err(|e| format!("JPEG 编码失败：{e}"))?;
    Ok((buf, rw, rh))
}

fn build_pdf_document(pages: &[(Vec<u8>, u32, u32)], orientation: PdfOrientation) -> Vec<u8> {
    let (page_w, page_h) = orientation.page_size_pt();
    let usable_w = (page_w - PAGE_MARGIN_PT * 2.0).max(72.0);
    let usable_h = (page_h - PAGE_MARGIN_PT * 2.0).max(72.0);

    // Object numbering:
    // 1: Catalog
    // 2: Pages
    // For page i (0-based):
    //   3 + i*3     : Page object
    //   3 + i*3 + 1 : Content stream
    //   3 + i*3 + 2 : Image XObject
    let total_objs = 2 + pages.len() * 3;
    let mut offsets = vec![0usize; total_objs + 1];
    let mut out = Vec::new();
    out.extend_from_slice(b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");

    let push_obj = |buf: &mut Vec<u8>, offsets: &mut [usize], id: usize, body: &[u8]| {
        offsets[id] = buf.len();
        buf.extend_from_slice(format!("{id} 0 obj\n").as_bytes());
        buf.extend_from_slice(body);
        buf.extend_from_slice(b"\nendobj\n");
    };

    // 1: Catalog
    push_obj(
        &mut out,
        &mut offsets,
        1,
        b"<< /Type /Catalog /Pages 2 0 R >>",
    );

    // 2: Pages
    let kids: Vec<String> = (0..pages.len())
        .map(|i| format!("{} 0 R", 3 + i * 3))
        .collect();
    push_obj(
        &mut out,
        &mut offsets,
        2,
        format!(
            "<< /Type /Pages /Kids [{}] /Count {} >>",
            kids.join(" "),
            pages.len()
        )
        .as_bytes(),
    );

    for (i, (jpeg, img_w, img_h)) in pages.iter().enumerate() {
        let page_id = 3 + i * 3;
        let content_id = page_id + 1;
        let image_id = page_id + 2;

        let iw = f64::from((*img_w).max(1));
        let ih = f64::from((*img_h).max(1));
        let scale = (usable_w / iw).min(usable_h / ih);
        let draw_w = iw * scale;
        let draw_h = ih * scale;
        let x = (page_w - draw_w) / 2.0;
        let y = (page_h - draw_h) / 2.0;

        let page_body = format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {page_w:.2} {page_h:.2}] /Resources << /XObject << /Im0 {image_id} 0 R >> >> /Contents {content_id} 0 R >>"
        );
        push_obj(&mut out, &mut offsets, page_id, page_body.as_bytes());

        let stream = format!("q\n{draw_w:.2} 0 0 {draw_h:.2} {x:.2} {y:.2} cm\n/Im0 Do\nQ\n");
        let content_body = format!("<< /Length {} >>\nstream\n{stream}endstream", stream.len());
        push_obj(&mut out, &mut offsets, content_id, content_body.as_bytes());

        offsets[image_id] = out.len();
        let img_header = format!(
            "{image_id} 0 obj\n<< /Type /XObject /Subtype /Image /Width {img_w} /Height {img_h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length {} >>\nstream\n",
            jpeg.len()
        );
        out.extend_from_slice(img_header.as_bytes());
        out.extend_from_slice(jpeg);
        out.extend_from_slice(b"\nendstream\nendobj\n");
    }

    let xref_offset = out.len();
    out.extend_from_slice(format!("xref\n0 {}\n", total_objs + 1).as_bytes());
    out.extend_from_slice(b"0000000000 65535 f \n");
    for offset in &offsets[1..] {
        out.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }
    out.extend_from_slice(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref_offset}\n%%EOF\n",
            total_objs + 1
        )
        .as_bytes(),
    );

    out
}

fn try_encode_all(
    images: &[DynamicImage],
    orientation: PdfOrientation,
    dpi: u32,
    quality: u8,
) -> Result<Vec<u8>, String> {
    let max_px_long = ((A3_LONG_PT / 72.0) * f64::from(dpi)).round() as u32;
    let mut encoded = Vec::with_capacity(images.len());
    for img in images {
        encoded.push(encode_jpeg_for_dpi(img, max_px_long, quality)?);
    }
    Ok(build_pdf_document(&encoded, orientation))
}

/// Encode already decoded images. The caller owns source decoding and
/// publication. max_bytes is the existing target (not a hard output limit).
pub(super) fn encode_decoded_images_to_a3_pdf<F>(
    images: &[DynamicImage],
    orientation: PdfOrientation,
    max_bytes: u64,
    on_progress: F,
) -> Result<(Vec<u8>, u32, u8), String>
where
    F: Fn(String),
{
    if images.is_empty() {
        return Err("没有可合成为 PDF 的页面图片".to_string());
    }

    let mut smallest: Option<(Vec<u8>, u32, u8)> = None;

    for &dpi in &DPI_LADDER {
        on_progress(format!("尝试按 {dpi} DPI 合成 A3 PDF…"));
        let high = try_encode_all(images, orientation, dpi, QUALITY_MAX)?;
        if (high.len() as u64) <= max_bytes {
            return Ok((high, dpi, QUALITY_MAX));
        }
        if smallest
            .as_ref()
            .is_none_or(|(b, _, _)| high.len() < b.len())
        {
            smallest = Some((high, dpi, QUALITY_MAX));
        }

        let low = try_encode_all(images, orientation, dpi, QUALITY_MIN)?;
        if (low.len() as u64) > max_bytes {
            if smallest
                .as_ref()
                .is_none_or(|(b, _, _)| low.len() < b.len())
            {
                smallest = Some((low, dpi, QUALITY_MIN));
            }
            continue;
        }

        // Binary search the highest JPEG quality that fits within `max_bytes`.
        let mut lo = QUALITY_MIN;
        let mut hi = QUALITY_MAX;
        let mut best_bytes = low;
        let mut best_q = QUALITY_MIN;

        while lo + 1 < hi {
            let mid = (lo + hi) / 2;
            let candidate = try_encode_all(images, orientation, dpi, mid)?;
            if (candidate.len() as u64) <= max_bytes {
                best_bytes = candidate;
                best_q = mid;
                lo = mid;
            } else {
                hi = mid;
            }
        }
        return Ok((best_bytes, dpi, best_q));
    }

    Ok(smallest.expect("DPI ladder is non-empty"))
}

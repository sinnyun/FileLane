//! L2 lightweight visual similarity matching using 64-bit difference hash (dHash).
//!
//! Only runs on unassigned image files (e.g. `01.jpg`, `导出/01/*.jpg`, `xuan/*`)
//! and never fails when paths do not exist on disk (safe for metadata-only tests).

//! Tier-1 local pairwise visual & OCR relationship analyzer.
//!
//! Combines:
//! 1. Global structural fingerprint (64-bit dHash)
//! 2. Color palette histogram cosine similarity (style/theme match across aspect ratios)
//! 3. Aligned 64x64 pixel-level difference ratio (detects localized text/price edits)
//! 4. Lazy Windows OCR token Jaccard overlap (`rf_win::ocr`) for ambiguous / cross-aspect pairs
//! 5. File metadata signals (`mtime_ms` batch-export vs. revision time window)
//!
//! Runs in parallel via `rayon` over already-cached `.filelane/thumbnails/` PNGs
//! (falling back to `preview::decode_path_preview(..., 256)`), never blocking on
//! full-resolution originals and never failing when paths do not exist on disk.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;

use image::imageops::FilterType;
use rayon::prelude::*;

use crate::core::preview;
use crate::shared::domain::{
    EdgeConfidence, EvolutionEdge, EvolutionKind, FolderInferencePolicy,
};

use super::rules::WorkingFile;

const MAX_IMAGE_BYTES: u64 = 20 * 1024 * 1024;
const MAX_OCR_CALLS_PER_RUN: usize = 32;
const DHASH_MAX_DISTANCE: u32 = 12;
const DHASH_PREVIEW_DIM: u32 = 256;
const DIFF_GRID_SIZE: u32 = 64;
const PIXEL_DIFF_THRESHOLD: u8 = 18;
const ASPECT_RATIO_TOLERANCE: f32 = 0.08;
const COLOR_HIST_BINS: usize = 24; // 8 bins per R/G/B channel
const BATCH_EXPORT_WINDOW_MS: u64 = 30_000;
const COARSE_COLOR_PREFILTER: f32 = 0.80;

/// Compact per-image visual fingerprint extracted from a 256px thumbnail.
#[derive(Debug, Clone)]
pub struct VisualFingerprint {
    pub dhash: u64,
    pub width: u32,
    pub height: u32,
    /// 64x64 grayscale pixels used for aligned pixel-level diff ratio.
    pub luma64: Vec<u8>,
    /// L2-normalized 24-bin RGB color histogram for cross-aspect style matching.
    pub color_hist: [f32; COLOR_HIST_BINS],
}

/// Pairwise relationship classification produced by Tier-1 local analysis.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PairwiseVerdict {
    /// Virtually identical image (e.g. re-export / duplicate).
    ExactDuplicate,
    /// Same layout with localized edits (text, date, price tweaks).
    VersionIteration,
    /// Same campaign/style across different aspect ratios or recomposed layouts.
    FormatAdaptation,
    /// Unrelated images that merely share a folder or numeric naming pattern.
    UnrelatedCoincidence,
    /// Gray zone suitable for optional Tier-2 VLM stitched-image comparison.
    Ambiguous,
}

#[derive(Debug, Clone)]
pub struct PairwiseComparison {
    pub verdict: PairwiseVerdict,
    pub dhash_similarity: f32,
    pub color_similarity: f32,
    pub same_aspect_ratio: bool,
    pub pixel_diff_ratio: Option<f32>,
    pub ocr_jaccard: Option<f32>,
    pub mtime_delta_ms: u64,
}

fn dhash_from_image(img: &image::DynamicImage) -> u64 {
    let small = img.resize_exact(9, 8, FilterType::Triangle).to_luma8();
    let mut hash = 0u64;
    let mut bit = 0u32;
    for y in 0..8 {
        for x in 0..8 {
            let left = small.get_pixel(x, y)[0];
            let right = small.get_pixel(x + 1, y)[0];
            if left > right {
                hash |= 1u64 << bit;
            }
            bit += 1;
        }
    }
    hash
}

fn color_hist_from_image(img: &image::DynamicImage) -> [f32; COLOR_HIST_BINS] {
    let rgb = img.resize_exact(32, 32, FilterType::Triangle).to_rgb8();
    let mut bins = [0f32; COLOR_HIST_BINS];
    for px in rgb.pixels() {
        bins[(px[0] as usize) >> 5] += 1.0;
        bins[8 + ((px[1] as usize) >> 5)] += 1.0;
        bins[16 + ((px[2] as usize) >> 5)] += 1.0;
    }
    let norm = bins.iter().map(|v| v * v).sum::<f32>().sqrt();
    if norm > 0.0 {
        for v in &mut bins {
            *v /= norm;
        }
    }
    bins
}

pub fn fingerprint_from_image(img: &image::DynamicImage) -> VisualFingerprint {
    let dhash = dhash_from_image(img);
    let luma64 = img
        .resize_exact(DIFF_GRID_SIZE, DIFF_GRID_SIZE, FilterType::Triangle)
        .to_luma8()
        .into_raw();
    let color_hist = color_hist_from_image(img);
    VisualFingerprint {
        dhash,
        width: img.width().max(1),
        height: img.height().max(1),
        luma64,
        color_hist,
    }
}

/// Load a 256px preview image for a project file, preferring cached project thumbnails.
fn load_preview_image(
    project_root: Option<&Path>,
    path: &Path,
    mtime_ms: u64,
) -> Option<image::DynamicImage> {
    if let Some(root) = project_root
        && let Some(thumb) = preview::find_fresh_project_thumbnail(root, path, mtime_ms)
        && let Ok(img) = image::open(thumb)
    {
        return Some(img);
    }
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_IMAGE_BYTES {
        return None;
    }
    preview::decode_path_preview(path, DHASH_PREVIEW_DIM).ok()
}

pub fn compute_fingerprint_for_project_file(
    project_root: &Path,
    path: &Path,
    mtime_ms: u64,
) -> Option<VisualFingerprint> {
    let img = load_preview_image(Some(project_root), path, mtime_ms)?;
    Some(fingerprint_from_image(&img))
}

/// Compute a 64-bit horizontal difference hash (dHash) from an image file.
pub fn compute_dhash_for_project_file(
    project_root: &Path,
    path: &Path,
    mtime_ms: u64,
) -> Option<u64> {
    compute_fingerprint_for_project_file(project_root, path, mtime_ms).map(|fp| fp.dhash)
}

/// Compute a 64-bit horizontal difference hash (dHash) from an image file.
pub fn compute_dhash_from_path(path: &Path) -> Option<u64> {
    load_preview_image(None, path, 0).map(|img| dhash_from_image(&img))
}

pub fn hamming_distance(a: u64, b: u64) -> u32 {
    (a ^ b).count_ones()
}

pub fn dhash_similarity(a: u64, b: u64) -> f32 {
    1.0 - (hamming_distance(a, b) as f32 / 64.0)
}

pub fn color_similarity(a: &[f32; COLOR_HIST_BINS], b: &[f32; COLOR_HIST_BINS]) -> f32 {
    a.iter()
        .zip(b.iter())
        .map(|(x, y)| x * y)
        .sum::<f32>()
        .clamp(0.0, 1.0)
}

pub fn same_aspect_ratio(a: &VisualFingerprint, b: &VisualFingerprint) -> bool {
    let ra = a.width as f32 / a.height.max(1) as f32;
    let rb = b.width as f32 / b.height.max(1) as f32;
    let max_r = ra.max(rb).max(0.001);
    (ra - rb).abs() / max_r <= ASPECT_RATIO_TOLERANCE
}

/// Fraction of pixels in the aligned 64x64 grayscale grid that differ by more than
/// `PIXEL_DIFF_THRESHOLD`. Returns a value in `[0.0, 1.0]`.
pub fn pixel_diff_ratio(a: &[u8], b: &[u8]) -> f32 {
    let total = a.len().min(b.len());
    if total == 0 {
        return 1.0;
    }
    let changed = a
        .iter()
        .zip(b.iter())
        .filter(|(pa, pb)| pa.abs_diff(**pb) > PIXEL_DIFF_THRESHOLD)
        .count();
    changed as f32 / total as f32
}

/// Tokenize OCR text into a set of meaningful CJK characters and alphanumeric words
/// for fast bag-of-words Jaccard overlap.
pub fn tokenize_ocr_text(text: &str) -> HashSet<String> {
    let mut tokens = HashSet::new();
    let mut ascii_word = String::new();
    for ch in text.chars() {
        if ch.is_ascii_alphanumeric() {
            ascii_word.push(ch.to_ascii_lowercase());
        } else {
            if ascii_word.len() >= 2 {
                tokens.insert(std::mem::take(&mut ascii_word));
            } else {
                ascii_word.clear();
            }
            if ('\u{4E00}'..='\u{9FFF}').contains(&ch) {
                tokens.insert(ch.to_string());
            }
        }
    }
    if ascii_word.len() >= 2 {
        tokens.insert(ascii_word);
    }
    tokens
}

pub fn ocr_jaccard(a: &HashSet<String>, b: &HashSet<String>) -> Option<f32> {
    if a.is_empty() || b.is_empty() {
        return None;
    }
    let inter = a.intersection(b).count();
    let union = a.union(b).count();
    if union == 0 {
        None
    } else {
        Some(inter as f32 / union as f32)
    }
}

/// Lazily extract OCR tokens from a cached thumbnail (or preview) on Windows.
fn extract_ocr_tokens(project_root: &Path, path: &Path, mtime_ms: u64) -> HashSet<String> {
    #[cfg(not(windows))]
    {
        let _ = (project_root, path, mtime_ms);
        HashSet::new()
    }
    #[cfg(windows)]
    {
        let bytes = if let Some(thumb) =
            preview::find_fresh_project_thumbnail(project_root, path, mtime_ms)
        {
            std::fs::read(thumb).ok()
        } else {
            let meta = std::fs::metadata(path).ok();
            if meta.is_some_and(|m| m.is_file() && m.len() > 0 && m.len() <= 4 * 1024 * 1024) {
                std::fs::read(path).ok()
            } else {
                None
            }
        };
        let Some(bytes) = bytes else {
            return HashSet::new();
        };
        rf_win::ocr::recognize_encoded(&bytes)
            .ok()
            .map(|res| tokenize_ocr_text(&res.all()))
            .unwrap_or_default()
    }
}

/// Pure Tier-1 classifier combining visual, pixel-diff, OCR, and mtime signals.
pub fn classify_pair(
    a: &VisualFingerprint,
    b: &VisualFingerprint,
    ocr_overlap: Option<f32>,
    mtime_delta_ms: u64,
) -> PairwiseComparison {
    let d_sim = dhash_similarity(a.dhash, b.dhash);
    let c_sim = color_similarity(&a.color_hist, &b.color_hist);
    let same_ar = same_aspect_ratio(a, b);
    let diff = same_ar.then(|| pixel_diff_ratio(&a.luma64, &b.luma64));

    let verdict = if same_ar {
        let px_diff = diff.unwrap_or(1.0);
        if px_diff < 0.005 && d_sim >= 0.95 {
            PairwiseVerdict::ExactDuplicate
        } else if (d_sim >= 0.85 && px_diff <= 0.25)
            || (px_diff <= 0.15 && c_sim >= 0.85)
        {
            PairwiseVerdict::VersionIteration
        } else if ((d_sim < 0.65 && c_sim < 0.72) || (px_diff > 0.45 && c_sim < 0.60))
            && ocr_overlap.unwrap_or(0.0) < 0.25
        {
            PairwiseVerdict::UnrelatedCoincidence
        } else if ocr_overlap.unwrap_or(0.0) >= 0.45 && c_sim >= 0.78 {
            PairwiseVerdict::FormatAdaptation
        } else {
            PairwiseVerdict::Ambiguous
        }
    } else if c_sim >= 0.82
        && (ocr_overlap.unwrap_or(0.0) >= 0.35
            || (mtime_delta_ms <= BATCH_EXPORT_WINDOW_MS && c_sim >= 0.88))
    {
        PairwiseVerdict::FormatAdaptation
    } else if d_sim < 0.65 && c_sim < 0.72 && ocr_overlap.unwrap_or(0.0) < 0.25 {
        PairwiseVerdict::UnrelatedCoincidence
    } else {
        PairwiseVerdict::Ambiguous
    };

    PairwiseComparison {
        verdict,
        dhash_similarity: d_sim,
        color_similarity: c_sim,
        same_aspect_ratio: same_ar,
        pixel_diff_ratio: diff,
        ocr_jaccard: ocr_overlap,
        mtime_delta_ms,
    }
}

fn join_abs(root: &str, rel: &str) -> std::path::PathBuf {
    Path::new(root).join(rel)
}

fn format_evidence(cmp: &PairwiseComparison) -> String {
    match cmp.verdict {
        PairwiseVerdict::ExactDuplicate => {
            let pct = cmp.pixel_diff_ratio.unwrap_or(0.0) * 100.0;
            format!("视觉一致 (差异 {pct:.1}%)")
        }
        PairwiseVerdict::VersionIteration => {
            let pct = cmp.pixel_diff_ratio.unwrap_or(0.0) * 100.0;
            format!("视觉版本微调 (差异 {pct:.1}%)")
        }
        PairwiseVerdict::FormatAdaptation => {
            let color_pct = cmp.color_similarity * 100.0;
            if let Some(ocr) = cmp.ocr_jaccard {
                format!("同系列延展 (色板 {color_pct:.0}%, 文字重合 {:.0}%)", ocr * 100.0)
            } else {
                format!("同系列延展 (色板 {color_pct:.0}%, 同批导出)")
            }
        }
        PairwiseVerdict::Ambiguous | PairwiseVerdict::UnrelatedCoincidence => {
            "视觉相似 (dHash)".to_string()
        }
    }
}

/// Find Tier-1 visual relationship edges:
/// 1. Unassigned images matched against material-assigned anchors.
/// 2. Intra-folder pairwise comparison (e.g. `01-1.png` vs `01-2.png`) distinguishing
///    localized version edits, cross-aspect series adaptations, and unrelated coincidences.
pub fn infer_visual_candidate_edges(
    root_path: &str,
    items: &[WorkingFile],
    existing_edges: &[EvolutionEdge],
    rejected: &HashSet<(String, String)>,
) -> Vec<EvolutionEdge> {
    let root = Path::new(root_path);
    if !root.is_dir() {
        return Vec::new();
    }

    let mut existing_pairs: HashSet<(String, String)> = existing_edges
        .iter()
        .map(|e| (e.source_rel_path.clone(), e.target_rel_path.clone()))
        .collect();

    // 1. Collect all unfolded image candidates (no arbitrary file-count truncation).
    //    Files already folded by L1 rules (backups / stacked exports) are skipped.
    let anchor_candidates: Vec<&WorkingFile> = items
        .iter()
        .filter(|wf| {
            wf.parsed.is_image
                && wf.backup_of.is_none()
                && wf.stacked_under.is_none()
                && !wf.file.is_backup
                && !wf.file.materials.is_empty()
                && wf.file.policy == FolderInferencePolicy::Full
        })
        .collect();

    let unassigned_candidates: Vec<&WorkingFile> = items
        .iter()
        .filter(|wf| {
            wf.parsed.is_image
                && wf.backup_of.is_none()
                && wf.stacked_under.is_none()
                && !wf.file.is_backup
                && !wf.file.is_package
                && wf.file.policy != FolderInferencePolicy::Ignore
                && wf.file.materials.is_empty()
        })
        .collect();

    let mut by_folder: BTreeMap<&str, Vec<&WorkingFile>> = BTreeMap::new();
    for wf in items {
        if wf.parsed.is_image
            && wf.backup_of.is_none()
            && wf.stacked_under.is_none()
            && !wf.file.is_backup
            && !wf.file.is_package
            && wf.file.policy != FolderInferencePolicy::Ignore
        {
            by_folder
                .entry(wf.file.folder_rel_path.as_str())
                .or_default()
                .push(wf);
        }
    }

    // Deduplicate files to fingerprint in parallel.
    let mut to_hash: Vec<&WorkingFile> = Vec::new();
    let mut seen_rel: HashSet<&str> = HashSet::new();
    if !anchor_candidates.is_empty() && !unassigned_candidates.is_empty() {
        for wf in anchor_candidates.iter().chain(unassigned_candidates.iter()) {
            if seen_rel.insert(wf.file.rel_path.as_str()) {
                to_hash.push(*wf);
            }
        }
    }
    for group in by_folder.values() {
        if group.len() < 2 {
            continue;
        }
        for wf in group {
            if seen_rel.insert(wf.file.rel_path.as_str()) {
                to_hash.push(*wf);
            }
        }
    }

    if to_hash.is_empty() {
        return Vec::new();
    }

    let fingerprints: HashMap<&str, VisualFingerprint> = to_hash
        .par_iter()
        .filter_map(|wf| {
            let full = join_abs(root_path, &wf.file.rel_path);
            let fp = compute_fingerprint_for_project_file(root, &full, wf.file.mtime_ms)?;
            Some((wf.file.rel_path.as_str(), fp))
        })
        .collect();

    if fingerprints.is_empty() {
        return Vec::new();
    }

    let mut out = Vec::new();

    // 2. Unassigned images -> best material-assigned anchor (keeps L2 visual assignment fast).
    if !anchor_candidates.is_empty() && !unassigned_candidates.is_empty() {
        for wf in &unassigned_candidates {
            let Some(fp) = fingerprints.get(wf.file.rel_path.as_str()) else {
                continue;
            };
            let best = anchor_candidates
                .iter()
                .filter(|anc| anc.file.rel_path != wf.file.rel_path)
                .filter_map(|anc| {
                    let anc_fp = fingerprints.get(anc.file.rel_path.as_str())?;
                    let dist = hamming_distance(anc_fp.dhash, fp.dhash);
                    (dist <= DHASH_MAX_DISTANCE).then_some((anc, anc_fp, dist))
                })
                .min_by_key(|(_, _, dist)| *dist);

            if let Some((anc, anc_fp, _dist)) = best {
                let delta = anc.file.mtime_ms.abs_diff(wf.file.mtime_ms);
                let cmp = classify_pair(anc_fp, fp, None, delta);
                if cmp.verdict == PairwiseVerdict::UnrelatedCoincidence {
                    continue;
                }
                let key = (anc.file.rel_path.clone(), wf.file.rel_path.clone());
                if !rejected.contains(&key) && existing_pairs.insert(key.clone()) {
                    out.push(EvolutionEdge {
                        source_rel_path: key.0,
                        target_rel_path: key.1,
                        kind: EvolutionKind::Export,
                        confidence: EdgeConfidence::Candidate,
                        evidence: format_evidence(&cmp),
                    });
                }
            }
        }
    }

    // 3. Intra-folder coarse-to-fine comparison:
    //    - Stage A (nanoseconds): dHash Hamming distance OR color histogram prefilter
    //      immediately eliminates unrelated pairs without pixel diff or OCR.
    //    - Stage B (microseconds): 64x64 pixel diff + aspect ratio classifies duplicates/edits.
    //    - Stage C (budgeted): lazy Windows OCR only for ambiguous / cross-aspect candidates.
    let mut ocr_cache: HashMap<&str, HashSet<String>> = HashMap::new();
    let mut ocr_calls = 0usize;
    for group in by_folder.values() {
        if group.len() < 2 {
            continue;
        }
        for i in 0..group.len() {
            let a = group[i];
            let Some(fp_a) = fingerprints.get(a.file.rel_path.as_str()) else {
                continue;
            };
            for b in &group[(i + 1)..] {
                let Some(fp_b) = fingerprints.get(b.file.rel_path.as_str()) else {
                    continue;
                };

                // Stage A: ultra-fast coarse reject before any pixel diff / string allocation / OCR.
                let dist = hamming_distance(fp_a.dhash, fp_b.dhash);
                if dist > DHASH_MAX_DISTANCE
                    && color_similarity(&fp_a.color_hist, &fp_b.color_hist) < COARSE_COLOR_PREFILTER
                {
                    continue;
                }

                // Skip pairs that already have an edge in either direction.
                let fwd = (a.file.rel_path.clone(), b.file.rel_path.clone());
                let rev = (b.file.rel_path.clone(), a.file.rel_path.clone());
                if existing_pairs.contains(&fwd)
                    || existing_pairs.contains(&rev)
                    || rejected.contains(&fwd)
                    || rejected.contains(&rev)
                {
                    continue;
                }

                // Stage B: aligned 64x64 pixel diff & aspect-ratio classification.
                let delta = a.file.mtime_ms.abs_diff(b.file.mtime_ms);
                let mut cmp = classify_pair(fp_a, fp_b, None, delta);

                // Stage C: lazy OCR disambiguation (budgeted) only for cross-aspect or gray zone.
                let needs_ocr = cmp.verdict == PairwiseVerdict::Ambiguous
                    || (!cmp.same_aspect_ratio && cmp.color_similarity >= COARSE_COLOR_PREFILTER);
                if needs_ocr && ocr_calls < MAX_OCR_CALLS_PER_RUN {
                    let tok_a = if let Some(cached) = ocr_cache.get(a.file.rel_path.as_str()) {
                        cached.clone()
                    } else {
                        ocr_calls += 1;
                        let full = join_abs(root_path, &a.file.rel_path);
                        let tokens = extract_ocr_tokens(root, &full, a.file.mtime_ms);
                        ocr_cache.insert(a.file.rel_path.as_str(), tokens.clone());
                        tokens
                    };
                    let tok_b = if let Some(cached) = ocr_cache.get(b.file.rel_path.as_str()) {
                        cached.clone()
                    } else if ocr_calls < MAX_OCR_CALLS_PER_RUN {
                        ocr_calls += 1;
                        let full = join_abs(root_path, &b.file.rel_path);
                        let tokens = extract_ocr_tokens(root, &full, b.file.mtime_ms);
                        ocr_cache.insert(b.file.rel_path.as_str(), tokens.clone());
                        tokens
                    } else {
                        HashSet::new()
                    };
                    if let Some(jaccard) = ocr_jaccard(&tok_a, &tok_b) {
                        cmp = classify_pair(fp_a, fp_b, Some(jaccard), delta);
                    }
                }

                let (kind, confidence) = match cmp.verdict {
                    PairwiseVerdict::VersionIteration | PairwiseVerdict::ExactDuplicate => {
                        (EvolutionKind::Version, EdgeConfidence::Inferred)
                    }
                    PairwiseVerdict::FormatAdaptation => {
                        (EvolutionKind::Derive, EdgeConfidence::Candidate)
                    }
                    PairwiseVerdict::UnrelatedCoincidence | PairwiseVerdict::Ambiguous => continue,
                };

                // Orient edge from earlier file to later file (deterministic tie-break by path).
                let (src, dst) = if a.file.mtime_ms < b.file.mtime_ms
                    || (a.file.mtime_ms == b.file.mtime_ms && a.file.rel_path <= b.file.rel_path)
                {
                    (a.file.rel_path.clone(), b.file.rel_path.clone())
                } else {
                    (b.file.rel_path.clone(), a.file.rel_path.clone())
                };

                let key = (src, dst);
                if !rejected.contains(&key) && existing_pairs.insert(key.clone()) {
                    out.push(EvolutionEdge {
                        source_rel_path: key.0,
                        target_rel_path: key.1,
                        kind,
                        confidence,
                        evidence: format_evidence(&cmp),
                    });
                }
            }
        }
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{DynamicImage, ImageBuffer, Rgb};

    fn make_poster(w: u32, h: u32, patch_corner: bool) -> DynamicImage {
        let img = ImageBuffer::from_fn(w, h, |x, y| {
            if patch_corner && x > (w * 3) / 4 && y > (h * 3) / 4 {
                Rgb([245u8, 240u8, 220u8]) // localized date/price edit in bottom-right
            } else {
                let r = ((x * 200) / w.max(1) + 40).min(255) as u8;
                let g = ((y * 120) / h.max(1) + 20).min(255) as u8;
                let b = 35u8;
                Rgb([r, g, b])
            }
        });
        DynamicImage::ImageRgb8(img)
    }

    #[test]
    fn classifies_version_iteration_from_localized_pixel_diff() {
        let v1 = fingerprint_from_image(&make_poster(240, 160, false));
        let v2 = fingerprint_from_image(&make_poster(240, 160, true));

        let cmp = classify_pair(&v1, &v2, Some(0.9), 2 * 3600 * 1000);
        assert_eq!(cmp.verdict, PairwiseVerdict::VersionIteration);
        assert!(cmp.same_aspect_ratio);
        let diff = cmp.pixel_diff_ratio.unwrap();
        assert!(diff > 0.02 && diff < 0.15, "expected localized diff, got {diff}");
    }

    #[test]
    fn classifies_format_adaptation_across_different_aspect_ratios() {
        let banner = fingerprint_from_image(&make_poster(320, 120, false));
        let standee = fingerprint_from_image(&make_poster(120, 320, false));

        let cmp = classify_pair(&banner, &standee, Some(0.65), 3_000);
        assert_eq!(cmp.verdict, PairwiseVerdict::FormatAdaptation);
        assert!(!cmp.same_aspect_ratio);
        assert!(cmp.color_similarity >= 0.85);
    }

    #[test]
    fn rejects_unrelated_coincidence_with_different_visuals_and_text() {
        let red = fingerprint_from_image(&make_poster(240, 160, false));
        let blue = DynamicImage::ImageRgb8(ImageBuffer::from_fn(240, 160, |x, y| {
            let stripe = if (x / 16 + y / 16) % 2 == 0 { 220 } else { 30 };
            Rgb([20u8, stripe as u8, 240u8])
        }));
        let blue_fp = fingerprint_from_image(&blue);

        let cmp = classify_pair(&red, &blue_fp, Some(0.0), 60_000);
        assert_eq!(cmp.verdict, PairwiseVerdict::UnrelatedCoincidence);
    }

    #[test]
    fn tokenizes_cjk_and_ascii_ocr_text_for_jaccard() {
        let a = tokenize_ocr_text("黄金酱酒 2024中秋促销 9月15日");
        let b = tokenize_ocr_text("黄金酱酒 2024中秋促销 9月20日");
        let sim = ocr_jaccard(&a, &b).unwrap();
        assert!(sim > 0.65, "expected high OCR Jaccard, got {sim}");
    }

    #[test]
    fn folds_visually_identical_images_with_different_names_into_one_group() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("导出");
        std::fs::create_dir_all(&folder).unwrap();

        let poster = make_poster(240, 160, false);
        let p1 = folder.join("资源 162@10x.png");
        let p2 = folder.join("资源 9@10x.jpg");
        let p3 = folder.join("资源 9@10x.png");
        poster.save(&p1).unwrap();
        poster.save(&p2).unwrap();
        poster.save(&p3).unwrap();

        let make_entry = |name: &str, path: &Path, mtime_ms: u64| crate::shared::domain::IndexedEntrySummary {
            id: name.to_string(),
            name: name.to_string(),
            path: path.to_string_lossy().to_string(),
            kind: crate::shared::domain::CanvasItemKind::Image,
            size: std::fs::metadata(path).unwrap().len(),
            mtime_ms,
            mime_type: None,
        };
        let entries = vec![
            make_entry("资源 162@10x.png", &p1, 1_000),
            make_entry("资源 9@10x.jpg", &p2, 2_000),
            make_entry("资源 9@10x.png", &p3, 3_000),
        ];
        let defaults = crate::plugins::project_intelligence::rules::builtin_default_folder_rules();
        let snap = crate::plugins::project_intelligence::analyze_entries(
            &dir.path().to_string_lossy(),
            &entries,
            &defaults,
            &crate::shared::domain::ProjectIntelligenceConfig::default(),
        );

        let fold = snap
            .folder_folds
            .iter()
            .find(|f| f.folder_rel_path == "导出")
            .expect("expected 导出 folder fold");
        assert_eq!(fold.visible_count, 1, "all 3 identical images should fold to 1 visible card: {fold:?}");
        assert_eq!(fold.folded_groups.len(), 1);
        assert_eq!(fold.folded_groups[0].hidden_rel_paths.len(), 2);
    }
}

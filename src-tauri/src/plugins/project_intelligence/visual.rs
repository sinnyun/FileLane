//! L2 lightweight visual similarity matching using 64-bit difference hash (dHash).
//!
//! Only runs on unassigned image files (e.g. `01.jpg`, `导出/01/*.jpg`, `xuan/*`)
//! and never fails when paths do not exist on disk (safe for metadata-only tests).

use std::collections::HashSet;
use std::path::Path;

use image::imageops::FilterType;

use crate::shared::domain::{
    EdgeConfidence, EvolutionEdge, EvolutionKind, FolderInferencePolicy,
};

use super::rules::WorkingFile;

const MAX_VISUAL_FILES: usize = 64;
const MAX_IMAGE_BYTES: u64 = 20 * 1024 * 1024;
const DHASH_MAX_DISTANCE: u32 = 12;

/// Compute a 64-bit horizontal difference hash (dHash) from an image file.
pub fn compute_dhash_from_path(path: &Path) -> Option<u64> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_IMAGE_BYTES {
        return None;
    }
    let img = image::open(path).ok()?;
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
    Some(hash)
}

pub fn hamming_distance(a: u64, b: u64) -> u32 {
    (a ^ b).count_ones()
}

fn join_abs(root: &str, rel: &str) -> std::path::PathBuf {
    Path::new(root).join(rel)
}

/// Find `Candidate` visual similarity edges linking unassigned images to
/// material-assigned images that already exist on disk.
pub fn infer_visual_candidate_edges(
    root_path: &str,
    items: &[WorkingFile],
    existing_edges: &[EvolutionEdge],
    rejected: &HashSet<(String, String)>,
) -> Vec<EvolutionEdge> {
    let mut existing_pairs: HashSet<(String, String)> = existing_edges
        .iter()
        .map(|e| (e.source_rel_path.clone(), e.target_rel_path.clone()))
        .collect();

    // Collect reference dHashes from material-assigned images (capped for speed).
    let mut anchors: Vec<(&str, u64)> = Vec::new();
    for wf in items {
        if anchors.len() >= MAX_VISUAL_FILES {
            break;
        }
        if wf.parsed.is_image
            && !wf.file.is_backup
            && !wf.file.materials.is_empty()
            && wf.file.policy == FolderInferencePolicy::Full
        {
            let full = join_abs(root_path, &wf.file.rel_path);
            if let Some(hash) = compute_dhash_from_path(&full) {
                anchors.push((wf.file.rel_path.as_str(), hash));
            }
        }
    }
    if anchors.is_empty() {
        return Vec::new();
    }

    // Compare unassigned images against anchors.
    let mut out = Vec::new();
    let mut checked = 0usize;
    for wf in items {
        if checked >= MAX_VISUAL_FILES {
            break;
        }
        if !wf.parsed.is_image
            || wf.file.is_backup
            || wf.file.is_package
            || wf.file.policy == FolderInferencePolicy::Ignore
            || !wf.file.materials.is_empty()
        {
            continue;
        }
        let full = join_abs(root_path, &wf.file.rel_path);
        let Some(hash) = compute_dhash_from_path(&full) else {
            continue;
        };
        checked += 1;

        let best = anchors
            .iter()
            .filter(|(rel, _)| *rel != wf.file.rel_path.as_str())
            .map(|(rel, h)| (*rel, hamming_distance(*h, hash)))
            .filter(|(_, dist)| *dist <= DHASH_MAX_DISTANCE)
            .min_by_key(|(_, dist)| *dist);

        if let Some((src_rel, _dist)) = best {
            let key = (src_rel.to_string(), wf.file.rel_path.clone());
            if !rejected.contains(&key) && existing_pairs.insert(key.clone()) {
                out.push(EvolutionEdge {
                    source_rel_path: key.0,
                    target_rel_path: key.1,
                    kind: EvolutionKind::Export,
                    confidence: EdgeConfidence::Candidate,
                    evidence: "视觉相似 (dHash)".to_string(),
                });
            }
        }
    }

    out
}

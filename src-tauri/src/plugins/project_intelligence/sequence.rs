//! Two-level folder folding:
//! 1. Evolution folding (backups, superseded versions, same-folder exported images)
//! 2. Sequence atlas folding (>= 5 sequentially numbered images in the same folder)

use std::collections::{BTreeMap, HashMap, HashSet};

use crate::shared::domain::{
    EvolutionEdge, EvolutionKind, FolderFoldSummary, FoldedFileGroup, SequenceAtlasGroup,
};

use super::parser::parse_sequence_stem;
use super::rules::WorkingFile;

const SEQUENCE_MIN_COUNT: usize = 5;

pub fn build_folder_folds(items: &[WorkingFile], edges: &[EvolutionEdge]) -> Vec<FolderFoldSummary> {
    let idx_by_rel: HashMap<&str, usize> = items
        .iter()
        .enumerate()
        .map(|(i, wf)| (wf.file.rel_path.as_str(), i))
        .collect();

    // Determine superseded version files (same folder `Version` edge source).
    let mut superseded_by: HashMap<usize, usize> = HashMap::new();
    for edge in edges {
        if edge.kind == EvolutionKind::Version
            && let (Some(&s_idx), Some(&d_idx)) = (
                idx_by_rel.get(edge.source_rel_path.as_str()),
                idx_by_rel.get(edge.target_rel_path.as_str()),
            )
            && items[s_idx].file.folder_rel_path == items[d_idx].file.folder_rel_path
        {
            superseded_by.insert(s_idx, d_idx);
        }
    }

    // Resolve root primary file index for folded backups / versions / exports.
    let resolve_primary = |start: usize| -> usize {
        let mut curr = start;
        for _ in 0..32 {
            if let Some(m) = items[curr].backup_of {
                curr = m;
            } else if let Some(s) = items[curr].stacked_under {
                curr = s;
            } else if let Some(&next) = superseded_by.get(&curr) {
                curr = next;
            } else {
                break;
            }
        }
        curr
    };

    // Group entries by folder.
    let mut by_folder: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
    for (idx, wf) in items.iter().enumerate() {
        by_folder
            .entry(wf.file.folder_rel_path.as_str())
            .or_default()
            .push(idx);
    }

    let mut summaries = Vec::with_capacity(by_folder.len());
    for (folder, indices) in by_folder {
        let total_count = indices.len();
        let stage = items[indices[0]].file.stage;
        let policy = items[indices[0]].file.policy;
        let collapse_seq = items[indices[0]].collapse_sequence;

        let mut hidden_set: HashSet<usize> = HashSet::new();
        let mut folded_map: BTreeMap<usize, Vec<String>> = BTreeMap::new();

        for &idx in &indices {
            let wf = &items[idx];
            let is_folded = wf.backup_of.is_some()
                || wf.stacked_under.is_some()
                || superseded_by.contains_key(&idx);
            if is_folded {
                let primary = resolve_primary(idx);
                if primary != idx && items[primary].file.folder_rel_path == folder {
                    hidden_set.insert(idx);
                    folded_map
                        .entry(primary)
                        .or_default()
                        .push(wf.file.rel_path.clone());
                }
            }
        }

        // Sequence atlas folding for folders with `collapse_sequence == true`.
        let mut atlas_groups: Vec<SequenceAtlasGroup> = Vec::new();
        let mut atlas_hidden = 0usize;
        let mut atlas_card_count = 0usize;

        if collapse_seq {
            let mut seq_buckets: BTreeMap<String, Vec<(u32, usize)>> = BTreeMap::new();
            for &idx in &indices {
                if hidden_set.contains(&idx) {
                    continue;
                }
                let wf = &items[idx];
                if wf.parsed.is_image
                    && let Some((prefix, num)) = parse_sequence_stem(&wf.parsed.stem)
                {
                    seq_buckets.entry(prefix).or_default().push((num, idx));
                }
            }

            for (prefix, mut members) in seq_buckets {
                if members.len() < SEQUENCE_MIN_COUNT {
                    continue;
                }
                members.sort_by_key(|(num, _)| *num);
                let cover_rel_path = items[members[0].1].file.rel_path.clone();
                let member_rel_paths: Vec<String> = members
                    .iter()
                    .map(|(_, i)| {
                        hidden_set.insert(*i);
                        items[*i].file.rel_path.clone()
                    })
                    .collect();
                let count = member_rel_paths.len();
                atlas_hidden += count;
                atlas_card_count += 1;
                atlas_groups.push(SequenceAtlasGroup {
                    folder_rel_path: folder.to_string(),
                    prefix,
                    count,
                    cover_rel_path,
                    member_rel_paths,
                });
            }
        }

        let folded_groups: Vec<FoldedFileGroup> = folded_map
            .into_iter()
            .map(|(p_idx, mut hidden_rel_paths)| {
                hidden_rel_paths.sort();
                FoldedFileGroup {
                    primary_rel_path: items[p_idx].file.rel_path.clone(),
                    hidden_rel_paths,
                }
            })
            .collect();

        let remaining_visible = total_count.saturating_sub(hidden_set.len());
        let visible_count = remaining_visible + atlas_card_count;
        let _ = atlas_hidden;

        summaries.push(FolderFoldSummary {
            folder_rel_path: folder.to_string(),
            stage,
            policy,
            total_count,
            visible_count,
            folded_groups,
            atlas_groups,
        });
    }

    summaries
}

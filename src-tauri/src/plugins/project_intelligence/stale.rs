//! Cross-session stale/review alert computation, delivery matching, material
//! progress summaries, and cross-directory pair aggregations.

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};

use crate::shared::domain::{
    DeliveryRecord, DirectoryPairSummary, EvolutionEdge, EvolutionKind, MaterialBranchSummary,
    MaterialSummary, StaleAlert, StaleAlertKind, WorkStage,
};

use super::rules::{stage_rank, WorkingFile};

/// Same-session grace window (30 minutes) to avoid false positives when a user
/// saves a source CDR right after exporting its derivative PNG/JPG.
pub const CROSS_SESSION_GRACE_MS: u64 = 30 * 60 * 1_000;

fn root_material<'a>(name: &'a str, parent_of: &'a HashMap<String, String>) -> &'a str {
    let mut curr = name;
    for _ in 0..8 {
        if let Some(p) = parent_of.get(curr) {
            curr = p.as_str();
        } else {
            break;
        }
    }
    curr
}

/// Apply delivery snapshots and compute stale alerts (`modified_after_delivery` & `upstream_updated`).
pub fn compute_deliveries_and_stale(
    items: &mut [WorkingFile],
    edges: &[EvolutionEdge],
    deliveries: &[DeliveryRecord],
) -> Vec<StaleAlert> {
    let idx_by_rel: HashMap<String, usize> = items
        .iter()
        .enumerate()
        .map(|(i, wf)| (wf.file.rel_path.clone(), i))
        .collect();

    let mut delivered_snapshot: HashMap<usize, (u64, u64)> = HashMap::new();
    for rec in deliveries {
        for snap in &rec.files {
            if let Some(&idx) = idx_by_rel.get(&snap.rel_path) {
                items[idx].file.delivered = true;
                delivered_snapshot
                    .entry(idx)
                    .and_modify(|cur| {
                        if snap.mtime_ms > cur.0 {
                            *cur = (snap.mtime_ms, snap.size);
                        }
                    })
                    .or_insert((snap.mtime_ms, snap.size));
            }
        }
    }

    let mut upstream_adj: HashMap<usize, Vec<usize>> = HashMap::new();
    let mut alerts: Vec<StaleAlert> = Vec::new();
    let mut alert_seen: HashSet<(StaleAlertKind, usize, usize)> = HashSet::new();

    for edge in edges {
        let (Some(&s_idx), Some(&d_idx)) = (
            idx_by_rel.get(&edge.source_rel_path),
            idx_by_rel.get(&edge.target_rel_path),
        ) else {
            continue;
        };
        upstream_adj.entry(d_idx).or_default().push(s_idx);

        // Un-delivered cross-session check: skip pure export edges.
        if edge.kind == EvolutionKind::Export {
            continue;
        }
        let s_mtime = items[s_idx].file.mtime_ms;
        let d_mtime = items[d_idx].file.mtime_ms;
        if s_mtime > d_mtime.saturating_add(CROSS_SESSION_GRACE_MS)
            && alert_seen.insert((StaleAlertKind::UpstreamUpdated, d_idx, s_idx))
        {
            items[d_idx].file.needs_review = true;
            alerts.push(StaleAlert {
                kind: StaleAlertKind::UpstreamUpdated,
                file_rel_path: items[d_idx].file.rel_path.clone(),
                source_rel_path: items[s_idx].file.rel_path.clone(),
                reason: format!("上游 {} 更新时间晚于下游超过 30 分钟", items[s_idx].file.name),
                source_mtime_ms: s_mtime,
                target_mtime_ms: d_mtime,
            });
        }
    }

    // Delivery snapshot check: file itself or any transitive upstream modified after delivery.
    for (&d_idx, &(snap_mtime, snap_size)) in &delivered_snapshot {
        let cur_mtime = items[d_idx].file.mtime_ms;
        let cur_size = items[d_idx].file.size;
        if (cur_mtime > snap_mtime || cur_size != snap_size)
            && alert_seen.insert((StaleAlertKind::ModifiedAfterDelivery, d_idx, d_idx))
        {
            items[d_idx].file.needs_review = true;
            alerts.push(StaleAlert {
                kind: StaleAlertKind::ModifiedAfterDelivery,
                file_rel_path: items[d_idx].file.rel_path.clone(),
                source_rel_path: items[d_idx].file.rel_path.clone(),
                reason: "文件在发出记录后被修改".to_string(),
                source_mtime_ms: cur_mtime,
                target_mtime_ms: snap_mtime,
            });
        }

        // BFS upstream.
        let mut visited: HashSet<usize> = HashSet::from([d_idx]);
        let mut q: VecDeque<usize> = VecDeque::from([d_idx]);
        while let Some(curr) = q.pop_front() {
            if let Some(parents) = upstream_adj.get(&curr) {
                for &p_idx in parents {
                    if !visited.insert(p_idx) {
                        continue;
                    }
                    let p_mtime = items[p_idx].file.mtime_ms;
                    if p_mtime > snap_mtime
                        && alert_seen.insert((StaleAlertKind::ModifiedAfterDelivery, d_idx, p_idx))
                    {
                        items[d_idx].file.needs_review = true;
                        alerts.push(StaleAlert {
                            kind: StaleAlertKind::ModifiedAfterDelivery,
                            file_rel_path: items[d_idx].file.rel_path.clone(),
                            source_rel_path: items[p_idx].file.rel_path.clone(),
                            reason: format!(
                                "上游 {} 在发出后被修改",
                                items[p_idx].file.name
                            ),
                            source_mtime_ms: p_mtime,
                            target_mtime_ms: snap_mtime,
                        });
                    }
                    q.push_back(p_idx);
                }
            }
        }
    }

    alerts
}

/// Group inferred files into primary and auxiliary MaterialSummary records.
pub fn build_material_summaries(
    items: &[WorkingFile],
    parent_of: &HashMap<String, String>,
    planned_materials: Option<&[String]>,
) -> Vec<MaterialSummary> {
    let planned_set: HashSet<&str> = planned_materials
        .map(|list| list.iter().map(String::as_str).collect())
        .unwrap_or_default();

    let mut groups: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    let mut sub_names: BTreeMap<String, HashSet<String>> = BTreeMap::new();

    for (idx, wf) in items.iter().enumerate() {
        for m in &wf.file.materials {
            let root = root_material(m, parent_of).to_string();
            groups.entry(root.clone()).or_default().push(idx);
            if m != &root {
                sub_names.entry(root).or_default().insert(m.clone());
            }
        }
    }

    let mut out = Vec::with_capacity(groups.len());
    for (name, mut indices) in groups {
        indices.sort_unstable();
        indices.dedup();

        let has_design = indices
            .iter()
            .any(|&i| matches!(items[i].file.stage, WorkStage::Design | WorkStage::ThreeD));
        let has_production = indices
            .iter()
            .any(|&i| items[i].file.stage == WorkStage::Production);
        let has_order = indices
            .iter()
            .any(|&i| items[i].file.stage == WorkStage::Order);
        let distinct_stages: HashSet<WorkStage> =
            indices.iter().map(|&i| items[i].file.stage).collect();

        let is_auxiliary = !has_production
            && !has_order
            && !planned_set.contains(name.as_str())
            && distinct_stages.len() < 2;

        let latest_for = |pred: &dyn Fn(WorkStage) -> bool| -> Option<String> {
            indices
                .iter()
                .copied()
                .filter(|&i| pred(items[i].file.stage) && !items[i].file.is_backup)
                .max_by_key(|&i| (items[i].parsed.is_design, items[i].file.mtime_ms))
                .map(|i| items[i].file.rel_path.clone())
        };

        let code = indices
            .iter()
            .find_map(|&i| items[i].file.code.clone());
        let delivered = indices.iter().any(|&i| items[i].file.delivered);
        let needs_review = indices.iter().any(|&i| items[i].file.needs_review);

        let mut subs: Vec<String> = sub_names
            .remove(&name)
            .map(|s| s.into_iter().collect())
            .unwrap_or_default();
        subs.sort();

        // Build branch summaries (main material + each sub-material).
        let mut branch_map: BTreeMap<String, Vec<usize>> = BTreeMap::new();
        for &i in &indices {
            let b_name = items[i]
                .file
                .materials
                .iter()
                .find(|m| root_material(m, parent_of) == name)
                .cloned()
                .unwrap_or_else(|| name.clone());
            branch_map.entry(b_name).or_default().push(i);
        }
        let branches: Vec<MaterialBranchSummary> = branch_map
            .into_iter()
            .map(|(b_name, b_idxs)| {
                let highest_stage = b_idxs
                    .iter()
                    .map(|&i| items[i].file.stage)
                    .max_by_key(|&s| stage_rank(s))
                    .unwrap_or(WorkStage::Other);
                let latest_rel_path = b_idxs
                    .iter()
                    .copied()
                    .max_by_key(|&i| {
                        (
                            stage_rank(items[i].file.stage),
                            items[i].parsed.is_design,
                            items[i].file.mtime_ms,
                        )
                    })
                    .map(|i| items[i].file.rel_path.clone());
                MaterialBranchSummary {
                    name: b_name,
                    file_rel_paths: b_idxs.iter().map(|&i| items[i].file.rel_path.clone()).collect(),
                    latest_rel_path,
                    highest_stage,
                    delivered: b_idxs.iter().any(|&i| items[i].file.delivered),
                    needs_review: b_idxs.iter().any(|&i| items[i].file.needs_review),
                }
            })
            .collect();

        out.push(MaterialSummary {
            name,
            code,
            is_auxiliary,
            sub_materials: subs,
            file_count: indices.len(),
            has_design,
            has_production,
            has_order,
            delivered,
            needs_review,
            latest_design_rel_path: latest_for(&|s| matches!(s, WorkStage::Design | WorkStage::ThreeD)),
            latest_production_rel_path: latest_for(&|s| s == WorkStage::Production),
            latest_order_rel_path: latest_for(&|s| s == WorkStage::Order),
            file_rel_paths: indices.iter().map(|&i| items[i].file.rel_path.clone()).collect(),
            branches,
        });
    }

    out.sort_by(|a, b| {
        a.is_auxiliary
            .cmp(&b.is_auxiliary)
            .then_with(|| b.file_count.cmp(&a.file_count))
            .then_with(|| a.name.cmp(&b.name))
    });
    out
}

/// Aggregate cross-directory evolution edges into `(sourceFolder, targetFolder)` pairs.
pub fn build_directory_pairs(edges: &[EvolutionEdge]) -> Vec<DirectoryPairSummary> {
    let mut map: BTreeMap<(String, String), Vec<EvolutionEdge>> = BTreeMap::new();
    for edge in edges {
        let src_dir = super::rules::folder_of_rel(&edge.source_rel_path);
        let dst_dir = super::rules::folder_of_rel(&edge.target_rel_path);
        if src_dir == dst_dir {
            continue;
        }
        map.entry((src_dir, dst_dir))
            .or_default()
            .push(edge.clone());
    }
    let mut out: Vec<DirectoryPairSummary> = map
        .into_iter()
        .map(|((source_folder, target_folder), pairs)| DirectoryPairSummary {
            count: pairs.len(),
            source_folder,
            target_folder,
            pairs,
        })
        .collect();
    out.sort_by(|a, b| b.count.cmp(&a.count));
    out
}

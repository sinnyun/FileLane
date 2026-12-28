//! Folder rule matching, material discovery, and evolution edge inference.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;

use crate::shared::domain::{
    AnalyzedFile, EdgeConfidence, EvolutionEdge, EvolutionKind, FolderInferencePolicy, FolderRule,
    IndexedEntrySummary, IntelligenceOverrides, ProjectIntelligenceConfig, WorkStage,
};

use super::parser::{is_version_tail, parse_file_name, ParsedFileName};

pub const DEFAULT_RULES_FILENAME: &str = "folder-rules.json";

/// Built-in default folder rules reflecting the designer's actual workflow:
/// - `0`, `参考`, `素材`, `废稿`: ignore (no inference)
/// - `资料`, `客户资料`: passive (client materials; no auto new materials)
/// - `xuan`, `渲染`, `3D`: passive + sequence atlas folding
/// - `导图`, `导出`: proposal (client review exports & PDFs), passive + sequence atlas folding
/// - `平面设计文件`, `延展画面`: design, full inference
/// - `制作文件`: production, full inference
/// - `下单文件`, `一次下单文件`, `二次下单文件`, `已经下单`: order, full inference
pub fn builtin_default_folder_rules() -> Vec<FolderRule> {
    vec![
        rule("0", WorkStage::Reference, FolderInferencePolicy::Ignore, Some(false)),
        rule("参考", WorkStage::Reference, FolderInferencePolicy::Ignore, Some(false)),
        rule("素材", WorkStage::Reference, FolderInferencePolicy::Ignore, Some(false)),
        rule("废稿", WorkStage::Archive, FolderInferencePolicy::Ignore, Some(false)),
        rule("资料", WorkStage::Client, FolderInferencePolicy::Passive, Some(false)),
        rule("客户资料", WorkStage::Client, FolderInferencePolicy::Passive, Some(false)),
        rule("3D", WorkStage::ThreeD, FolderInferencePolicy::Passive, Some(true)),
        rule("xuan", WorkStage::Render, FolderInferencePolicy::Passive, Some(true)),
        rule("渲染", WorkStage::Render, FolderInferencePolicy::Passive, Some(true)),
        rule("导图", WorkStage::Proposal, FolderInferencePolicy::Passive, Some(true)),
        rule("导出", WorkStage::Proposal, FolderInferencePolicy::Passive, Some(true)),
        rule("平面设计文件", WorkStage::Design, FolderInferencePolicy::Full, Some(false)),
        rule("平面设计文件/10x", WorkStage::Reference, FolderInferencePolicy::Ignore, Some(false)),
        rule("延展画面", WorkStage::Design, FolderInferencePolicy::Full, Some(false)),
        rule("制作文件", WorkStage::Production, FolderInferencePolicy::Full, Some(false)),
        rule("下单文件", WorkStage::Order, FolderInferencePolicy::Full, Some(false)),
        rule("一次下单文件", WorkStage::Order, FolderInferencePolicy::Full, Some(false)),
        rule("二次下单文件", WorkStage::Order, FolderInferencePolicy::Full, Some(false)),
        rule("已经下单", WorkStage::Order, FolderInferencePolicy::Full, Some(false)),
        rule("OCG打包文件", WorkStage::Order, FolderInferencePolicy::Full, Some(false)),
    ]
}

fn rule(
    pattern: &str,
    stage: WorkStage,
    inference: FolderInferencePolicy,
    collapse_sequence: Option<bool>,
) -> FolderRule {
    FolderRule {
        pattern: pattern.to_string(),
        stage,
        inference,
        collapse_sequence,
    }
}

pub fn load_default_folder_rules(config_dir: &Path) -> Vec<FolderRule> {
    let path = config_dir.join(DEFAULT_RULES_FILENAME);
    match std::fs::read_to_string(&path) {
        Ok(raw) => serde_json::from_str::<Vec<FolderRule>>(&raw)
            .ok()
            .filter(|v| !v.is_empty())
            .unwrap_or_else(builtin_default_folder_rules),
        Err(_) => builtin_default_folder_rules(),
    }
}

pub fn save_default_folder_rules(config_dir: &Path, rules: &[FolderRule]) -> Result<(), String> {
    let path = config_dir.join(DEFAULT_RULES_FILENAME);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|err| format!("Failed to create config dir: {err}"))?;
    }
    let json = serde_json::to_string_pretty(rules)
        .map_err(|err| format!("Failed to serialize folder rules: {err}"))?;
    std::fs::write(&path, json).map_err(|err| format!("Failed to write folder rules: {err}"))
}

pub fn stage_rank(stage: WorkStage) -> u8 {
    match stage {
        WorkStage::Reference | WorkStage::Client | WorkStage::Archive | WorkStage::Other => 0,
        WorkStage::Design | WorkStage::ThreeD => 1,
        WorkStage::Render | WorkStage::Proposal => 2,
        WorkStage::Production => 3,
        WorkStage::Order => 4,
    }
}

pub fn normalize_rel_path(root: &str, full: &str) -> String {
    let r = root.replace('\\', "/");
    let r_trimmed = r.trim_end_matches('/');
    let f = full.replace('\\', "/");
    if let Some(rest) = f.strip_prefix(r_trimmed) {
        return rest.trim_start_matches('/').to_string();
    }
    let r_lower = r_trimmed.to_ascii_lowercase();
    let f_lower = f.to_ascii_lowercase();
    if f_lower.starts_with(&r_lower) && f.is_char_boundary(r_trimmed.len()) {
        return f[r_trimmed.len()..].trim_start_matches('/').to_string();
    }
    f
}

pub fn folder_of_rel(rel: &str) -> String {
    match rel.rsplit_once('/') {
        Some((folder, _)) => folder.to_string(),
        None => String::new(),
    }
}

#[derive(Debug, Clone, Copy)]
pub struct ResolvedFolderRule {
    pub stage: WorkStage,
    pub policy: FolderInferencePolicy,
    pub collapse_sequence: bool,
}

/// Match a folder relative path against merged default + project rules.
/// Deeper path matches always win; exact segment rules override ancestors.
pub fn resolve_folder_rule(folder_rel: &str, rules: &[FolderRule]) -> ResolvedFolderRule {
    if folder_rel.is_empty() {
        return ResolvedFolderRule {
            stage: WorkStage::Other,
            policy: FolderInferencePolicy::Full,
            collapse_sequence: false,
        };
    }

    let parts: Vec<&str> = folder_rel.split('/').filter(|s| !s.is_empty()).collect();
    let folder_lower = folder_rel.to_ascii_lowercase();

    // Score = (depth_of_match, pattern_specificity, rule_order)
    let mut best: Option<((usize, usize, usize), &FolderRule)> = None;

    for (order, r) in rules.iter().enumerate() {
        let pat = r.pattern.replace('\\', "/");
        let pat = pat.trim_matches('/');
        if pat.is_empty() {
            continue;
        }
        let pat_lower = pat.to_ascii_lowercase();

        let matched_score = if pat_lower.contains('/') {
            if folder_lower == pat_lower || folder_lower.starts_with(&format!("{pat_lower}/")) {
                let depth = pat.split('/').count();
                Some((depth, pat.len() + 100, order))
            } else {
                None
            }
        } else {
            parts
                .iter()
                .enumerate()
                .filter(|(_, seg)| seg.to_ascii_lowercase() == pat_lower)
                .map(|(idx, _)| (idx + 1, pat.len(), order))
                .last()
        };

        if let Some(score) = matched_score
            && best.is_none_or(|(b_score, _)| score >= b_score)
        {
            best = Some((score, r));
        }
    }

    if let Some((_, r)) = best {
        ResolvedFolderRule {
            stage: r.stage,
            policy: r.inference,
            collapse_sequence: r.collapse_sequence.unwrap_or(false),
        }
    } else {
        ResolvedFolderRule {
            stage: WorkStage::Other,
            policy: FolderInferencePolicy::Full,
            collapse_sequence: false,
        }
    }
}

/// Merge global default rules with project-level overrides (project rules come later so they win ties).
pub fn merge_rules(defaults: &[FolderRule], project_rules: &[FolderRule]) -> Vec<FolderRule> {
    let mut merged = Vec::with_capacity(defaults.len() + project_rules.len());
    merged.extend(defaults.iter().cloned());
    merged.extend(project_rules.iter().cloned());
    merged
}

pub struct WorkingFile {
    pub file: AnalyzedFile,
    pub parsed: ParsedFileName,
    pub collapse_sequence: bool,
    pub backup_of: Option<usize>,
    pub stacked_under: Option<usize>,
}

fn apply_alias(name: &str, aliases: &BTreeMap<String, String>) -> String {
    let mut current = name.to_string();
    for _ in 0..4 {
        if let Some(mapped) = aliases.get(&current) {
            if mapped == &current {
                break;
            }
            current = mapped.clone();
        } else {
            break;
        }
    }
    current
}

fn split_composite_delims(core: &str) -> Option<Vec<String>> {
    for sep in ['及', '和', '、'] {
        if core.contains(sep) {
            let parts: Vec<String> = core
                .split(sep)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .collect();
            if parts.len() > 1 {
                return Some(parts);
            }
        }
    }
    None
}

pub struct InferenceResult {
    pub items: Vec<WorkingFile>,
    pub edges: Vec<EvolutionEdge>,
    pub parent_of: HashMap<String, String>,
    pub composite_map: HashMap<String, Vec<String>>,
}

/// Run L1 deterministic inference over indexed project files.
pub fn run_inference(
    root_path: &str,
    entries: &[IndexedEntrySummary],
    rules: &[FolderRule],
    config: &ProjectIntelligenceConfig,
) -> InferenceResult {
    let overrides: &IntelligenceOverrides = &config.overrides;
    let ignored_mats: HashSet<&str> = overrides
        .ignored_materials
        .iter()
        .map(String::as_str)
        .collect();

    // 1. Parse all non-folder entries and resolve folder rules.
    let mut items: Vec<WorkingFile> = Vec::new();
    for entry in entries {
        if matches!(entry.kind, crate::shared::domain::CanvasItemKind::Folder | crate::shared::domain::CanvasItemKind::Group) {
            continue;
        }
        let rel_path = normalize_rel_path(root_path, &entry.path);
        if rel_path.split('/').any(|s| s == ".filelane" || s == ".lane") {
            continue;
        }
        let folder_rel_path = folder_of_rel(&rel_path);
        let resolved = resolve_folder_rule(&folder_rel_path, rules);
        let parsed = parse_file_name(&entry.name);

        items.push(WorkingFile {
            file: AnalyzedFile {
                id: entry.id.clone(),
                rel_path,
                folder_rel_path,
                name: entry.name.clone(),
                ext: parsed.ext.clone(),
                size: entry.size,
                mtime_ms: entry.mtime_ms,
                first_seen_ms: entry.mtime_ms,
                stage: resolved.stage,
                policy: resolved.policy,
                core: parsed.core.clone(),
                code: parsed.code.clone(),
                version: parsed.version,
                procs: parsed.procs.clone(),
                spec: parsed.spec.clone(),
                is_backup: parsed.is_backup,
                is_noise: parsed.is_noise,
                is_package: parsed.is_package,
                materials: Vec::new(),
                material_evidence: None,
                delivered: false,
                needs_review: false,
            },
            parsed,
            collapse_sequence: resolved.collapse_sequence,
            backup_of: None,
            stacked_under: None,
        });
    }

    // 2. Link backups to their main file in the same folder and pull `first_seen_ms` earlier.
    let mut main_by_folder_stem: HashMap<(String, String), usize> = HashMap::new();
    for (idx, wf) in items.iter().enumerate() {
        if !wf.file.is_backup {
            main_by_folder_stem.insert(
                (wf.file.folder_rel_path.clone(), wf.parsed.base_stem.clone()),
                idx,
            );
        }
    }
    let backup_links: Vec<(usize, usize, u64)> = items
        .iter()
        .enumerate()
        .filter(|(_, wf)| wf.file.is_backup)
        .filter_map(|(b_idx, wf)| {
            let key = (wf.file.folder_rel_path.clone(), wf.parsed.base_stem.clone());
            main_by_folder_stem
                .get(&key)
                .map(|&m_idx| (b_idx, m_idx, wf.file.mtime_ms))
        })
        .collect();
    for (b_idx, m_idx, b_mtime) in backup_links {
        items[b_idx].backup_of = Some(m_idx);
        if b_mtime < items[m_idx].file.first_seen_ms {
            items[m_idx].file.first_seen_ms = b_mtime;
        }
    }

    // 3. Discover materials strictly from `full` policy directories (never `ignore` or `passive`).
    let mut materials: HashSet<String> = HashSet::new();
    for wf in &items {
        if wf.file.policy == FolderInferencePolicy::Full
            && !wf.file.is_backup
            && !wf.file.is_noise
            && !wf.file.is_package
            && wf.file.core.chars().count() >= 2
        {
            let name = apply_alias(&wf.file.core, &overrides.material_aliases);
            if !ignored_mats.contains(name.as_str()) {
                materials.insert(name);
            }
        }
    }
    if let Some(planned) = &config.planned_materials {
        for p in planned {
            let trimmed = apply_alias(p.trim(), &overrides.material_aliases);
            if !trimmed.is_empty() && !ignored_mats.contains(trimmed.as_str()) {
                materials.insert(trimmed);
            }
        }
    }

    // 4. Identify composite filenames (e.g. 麦标手卡 = 麦标 + 手卡) and prefix sub-materials.
    let mut composite_map: HashMap<String, Vec<String>> = HashMap::new();
    let mat_vec: Vec<String> = materials.iter().cloned().collect();
    for c in &mat_vec {
        if let Some(parts) = split_composite_delims(c) {
            composite_map.insert(c.clone(), parts);
            continue;
        }
        for a in &mat_vec {
            if a != c
                && let Some(rest) = c.strip_prefix(a.as_str())
                && materials.contains(rest)
            {
                composite_map.insert(c.clone(), vec![a.clone(), rest.to_string()]);
                break;
            }
        }
    }

    let mut parent_of: HashMap<String, String> = HashMap::new();
    for c in &mat_vec {
        if composite_map.contains_key(c) {
            continue;
        }
        let mut best: Option<&str> = None;
        for a in &mat_vec {
            if a != c
                && !composite_map.contains_key(a)
                && c.starts_with(a.as_str())
                && a.chars().count() >= 2
                && best.is_none_or(|b| a.len() > b.len())
            {
                best = Some(a.as_str());
            }
        }
        if let Some(p) = best {
            parent_of.insert(c.clone(), p.to_string());
        }
    }

    let mut mat_names_by_len: Vec<String> = materials
        .iter()
        .filter(|m| !composite_map.contains_key(*m))
        .cloned()
        .collect();
    mat_names_by_len.sort_by_key(|m| std::cmp::Reverse(m.len()));

    // 5. Assign materials to files (skip `ignore` folders; `passive` only matches existing materials).
    for wf in &mut items {
        if wf.file.is_backup || wf.file.is_package {
            continue;
        }
        if let Some(manual) = overrides.file_materials.get(&wf.file.rel_path) {
            wf.file.materials = manual.clone();
            wf.file.material_evidence = Some("手动指定".to_string());
            continue;
        }
        if wf.file.policy == FolderInferencePolicy::Ignore || wf.file.is_noise {
            continue;
        }
        let aliased_core = apply_alias(&wf.file.core, &overrides.material_aliases);
        if let Some(parts) = composite_map.get(&aliased_core) {
            wf.file.materials = parts.clone();
            wf.file.material_evidence = Some("组合文件名".to_string());
        } else if materials.contains(&aliased_core) {
            wf.file.materials = vec![aliased_core];
            wf.file.material_evidence = Some("文件名".to_string());
        } else if let Some(hit) = mat_names_by_len
            .iter()
            .find(|m| m.chars().count() >= 3 && wf.file.core.contains(m.as_str()))
        {
            wf.file.materials = vec![hit.clone()];
            wf.file.material_evidence = Some("文件名包含物料名".to_string());
        } else if wf.file.policy == FolderInferencePolicy::Passive {
            // Passive directories (like 资料) can link to an existing material via folder path.
            let combined = format!("{}/{}", wf.file.folder_rel_path, wf.file.core);
            if let Some(hit) = mat_names_by_len
                .iter()
                .find(|m| m.chars().count() >= 3 && combined.contains(m.as_str()))
            {
                wf.file.materials = vec![hit.clone()];
                wf.file.material_evidence = Some("路径包含物料名(被动)".to_string());
            }
        }
    }

    // 6. Infer evolution edges.
    let rejected: HashSet<(&str, &str, Option<EvolutionKind>)> = overrides
        .rejected_edges
        .iter()
        .map(|e| {
            (
                e.source_rel_path.as_str(),
                e.target_rel_path.as_str(),
                e.kind,
            )
        })
        .collect();

    let live_indices: Vec<usize> = items
        .iter()
        .enumerate()
        .filter(|(_, wf)| {
            !wf.file.is_backup
                && !wf.file.is_noise
                && !wf.file.is_package
                && wf.file.policy != FolderInferencePolicy::Ignore
        })
        .map(|(i, _)| i)
        .collect();

    let mut edges: Vec<EvolutionEdge> = Vec::new();
    let mut edge_seen: HashSet<(String, String)> = HashSet::new();

    for &dst_idx in &live_indices {
        let dst = &items[dst_idx];
        let mut chosen: Option<(usize, EvolutionKind, EdgeConfidence, &'static str)> = None;

        // 6.1 Same folder, exact same base_stem: image exported from design file (ignore mtime order).
        if dst.parsed.is_image {
            for &src_idx in &live_indices {
                if src_idx == dst_idx {
                    continue;
                }
                let src = &items[src_idx];
                if src.parsed.is_design
                    && src.file.folder_rel_path == dst.file.folder_rel_path
                    && src.parsed.base_stem == dst.parsed.base_stem
                {
                    chosen = Some((src_idx, EvolutionKind::Export, EdgeConfidence::Inferred, "同目录同名"));
                    break;
                }
            }
        }

        // 6.2 Prefix match (e.g. A -> A-1 / A-制作文件 / A-转图 / A-转曲X4).
        // Skip for passive directories unless it's a proposal PDF version sequence (handled in 6.5).
        if chosen.is_none() && dst.file.policy == FolderInferencePolicy::Full {
            let s = &dst.parsed.base_stem;
            let mut best_len = 0usize;
            let mut cands: Vec<usize> = Vec::new();
            for &src_idx in &live_indices {
                if src_idx == dst_idx {
                    continue;
                }
                let src = &items[src_idx];
                if src.file.policy == FolderInferencePolicy::Ignore {
                    continue;
                }
                // Hard constraint: plain images can never be the parent of a design source file.
                if dst.parsed.is_design && !src.parsed.is_design {
                    continue;
                }
                let cs = &src.parsed.base_stem;
                if cs.len() < s.len()
                    && let Some(rest) = s.strip_prefix(cs.as_str())
                    && rest.starts_with(['-', '_', ' ', '（', '('])
                {
                    if cs.len() > best_len {
                        best_len = cs.len();
                        cands.clear();
                        cands.push(src_idx);
                    } else if cs.len() == best_len {
                        cands.push(src_idx);
                    }
                }
            }
            if !cands.is_empty() {
                let mut parent_idx = *cands
                    .iter()
                    .max_by_key(|&&i| (items[i].parsed.is_design, items[i].file.mtime_ms))
                    .unwrap();
                let tail = &s[best_len..];
                let kind = if is_version_tail(tail) {
                    EvolutionKind::Version
                } else if tail.contains("转曲") || tail.contains("转图") || tail.contains("制作") {
                    EvolutionKind::Derive
                } else {
                    EvolutionKind::Split
                };
                let mut ev = "文件名前缀";
                if matches!(kind, EvolutionKind::Derive | EvolutionKind::Split) && tail.contains("制作") {
                    // Pick the latest version of the same (folder, code, core, procs) at or before dst appeared.
                    let p_ref = &items[parent_idx];
                    let sibs: Vec<usize> = live_indices
                        .iter()
                        .copied()
                        .filter(|&i| {
                            let c = &items[i];
                            c.file.folder_rel_path == p_ref.file.folder_rel_path
                                && c.file.core == p_ref.file.core
                                && c.file.code == p_ref.file.code
                                && c.file.procs == p_ref.file.procs
                                && c.parsed.is_design
                        })
                        .collect();
                    let eligible: Vec<usize> = sibs
                        .iter()
                        .copied()
                        .filter(|&i| items[i].file.first_seen_ms <= dst.file.first_seen_ms + 1_800_000)
                        .collect();
                    let pool = if eligible.is_empty() { &sibs } else { &eligible };
                    if let Some(&latest_idx) = pool.iter().max_by_key(|&&i| items[i].file.mtime_ms)
                        && latest_idx != parent_idx
                    {
                        parent_idx = latest_idx;
                        ev = "文件名前缀 + 取当时最新版本";
                    }
                }
                chosen = Some((parent_idx, kind, EdgeConfidence::Inferred, ev));
            }
        }

        // 6.3 Cross-folder exact same core design progression (design -> production -> order).
        if chosen.is_none()
            && dst.file.policy == FolderInferencePolicy::Full
            && dst.parsed.is_design
            && !dst.file.core.is_empty()
        {
            let best_src = live_indices
                .iter()
                .copied()
                .filter(|&i| {
                    if i == dst_idx {
                        return false;
                    }
                    let c = &items[i];
                    c.file.policy == FolderInferencePolicy::Full
                        && c.parsed.is_design
                        && c.file.core == dst.file.core
                        && (stage_rank(c.file.stage), c.file.first_seen_ms)
                            < (stage_rank(dst.file.stage), dst.file.first_seen_ms)
                })
                .max_by_key(|&i| (stage_rank(items[i].file.stage), items[i].file.first_seen_ms));
            if let Some(src_idx) = best_src {
                let kind = if items[src_idx].file.stage == dst.file.stage {
                    EvolutionKind::Version
                } else {
                    EvolutionKind::Derive
                };
                chosen = Some((src_idx, kind, EdgeConfidence::Inferred, "同物料名 + 阶段顺序"));
            }
        }

        // 6.4 Sub-material / composite split (e.g. 601-麦标手卡.cdr -> 601-手卡.jpg / 602-麦标.jpg).
        if chosen.is_none()
            && dst.file.policy == FolderInferencePolicy::Full
            && !dst.file.materials.is_empty()
            && (dst.parsed.is_design || dst.parsed.is_image)
        {
            let parent_mats: HashSet<&str> = dst
                .file
                .materials
                .iter()
                .filter_map(|m| parent_of.get(m).map(String::as_str))
                .collect();
            let dst_mats: HashSet<&str> = dst.file.materials.iter().map(String::as_str).collect();
            let is_comp = composite_map.contains_key(&dst.file.core);

            let best_src = live_indices
                .iter()
                .copied()
                .filter(|&i| {
                    if i == dst_idx {
                        return false;
                    }
                    let c = &items[i];
                    if c.file.policy != FolderInferencePolicy::Full || !c.parsed.is_design {
                        return false;
                    }
                    if stage_rank(c.file.stage) > stage_rank(dst.file.stage) {
                        return false;
                    }
                    if c.file.first_seen_ms > dst.file.first_seen_ms + 1_800_000 {
                        return false;
                    }
                    let c_shares_parent = c
                        .file
                        .materials
                        .iter()
                        .any(|m| parent_mats.contains(m.as_str()));
                    let c_is_comp_for_dst = !is_comp
                        && composite_map.contains_key(&c.file.core)
                        && c.file.materials.iter().any(|m| dst_mats.contains(m.as_str()));
                    c_shares_parent || c_is_comp_for_dst
                })
                .max_by_key(|&i| (stage_rank(items[i].file.stage), items[i].file.first_seen_ms));

            if let Some(src_idx) = best_src {
                chosen = Some((
                    src_idx,
                    EvolutionKind::Split,
                    EdgeConfidence::Inferred,
                    "父物料/组合文件 + 时间",
                ));
            }
        }

        // 6.5 Cross-folder exported image matching a design file with same (code, core).
        if chosen.is_none() && dst.parsed.is_image && !dst.file.core.is_empty() {
            let best_src = live_indices
                .iter()
                .copied()
                .filter(|&i| {
                    let c = &items[i];
                    c.parsed.is_design
                        && c.file.policy == FolderInferencePolicy::Full
                        && c.file.core == dst.file.core
                        && c.file.code == dst.file.code
                })
                .min_by_key(|&i| {
                    let c = &items[i];
                    let d1 = c.file.first_seen_ms.abs_diff(dst.file.mtime_ms);
                    let d2 = c.file.mtime_ms.abs_diff(dst.file.mtime_ms);
                    d1.min(d2)
                });
            if let Some(src_idx) = best_src {
                chosen = Some((
                    src_idx,
                    EvolutionKind::Export,
                    EdgeConfidence::Inferred,
                    "同名跨目录 + 时间最近",
                ));
            }
        }

        // 6.6 Same folder, same core/ext/procs version chain (works in `proposal` PDF folders too).
        if chosen.is_none()
            && !dst.file.core.is_empty()
            && (dst.file.policy == FolderInferencePolicy::Full
                || (dst.file.stage == WorkStage::Proposal && dst.file.ext == "pdf"))
        {
            let prev = live_indices
                .iter()
                .copied()
                .filter(|&i| {
                    if i == dst_idx {
                        return false;
                    }
                    let c = &items[i];
                    c.file.folder_rel_path == dst.file.folder_rel_path
                        && c.file.core == dst.file.core
                        && c.file.ext == dst.file.ext
                        && c.file.procs == dst.file.procs
                        && c.file.mtime_ms < dst.file.mtime_ms
                })
                .max_by_key(|&i| items[i].file.mtime_ms);
            if let Some(src_idx) = prev {
                chosen = Some((
                    src_idx,
                    EvolutionKind::Version,
                    EdgeConfidence::Inferred,
                    "同目录同名 + 时间顺序",
                ));
            }
        }

        if let Some((src_idx, kind, confidence, evidence)) = chosen {
            let src_rel = items[src_idx].file.rel_path.clone();
            let dst_rel = items[dst_idx].file.rel_path.clone();
            if rejected.contains(&(src_rel.as_str(), dst_rel.as_str(), None))
                || rejected.contains(&(src_rel.as_str(), dst_rel.as_str(), Some(kind)))
            {
                continue;
            }
            if edge_seen.insert((src_rel.clone(), dst_rel.clone())) {
                if kind == EvolutionKind::Export
                    && items[src_idx].file.folder_rel_path == items[dst_idx].file.folder_rel_path
                {
                    items[dst_idx].stacked_under = Some(src_idx);
                }
                edges.push(EvolutionEdge {
                    source_rel_path: src_rel,
                    target_rel_path: dst_rel,
                    kind,
                    confidence,
                    evidence: evidence.to_string(),
                });
            }
        }
    }

    // 7. Merge user-confirmed overrides (always highest priority).
    for ov in &overrides.confirmed_edges {
        let key = (ov.source_rel_path.clone(), ov.target_rel_path.clone());
        if let Some(existing) = edges.iter_mut().find(|e| {
            e.source_rel_path == key.0
                && e.target_rel_path == key.1
                && ov.kind.is_none_or(|k| k == e.kind)
        }) {
            existing.confidence = EdgeConfidence::Confirmed;
            if let Some(k) = ov.kind {
                existing.kind = k;
            }
            existing.evidence = "用户确认".to_string();
        } else {
            edges.push(EvolutionEdge {
                source_rel_path: ov.source_rel_path.clone(),
                target_rel_path: ov.target_rel_path.clone(),
                kind: ov.kind.unwrap_or(EvolutionKind::Derive),
                confidence: EdgeConfidence::Confirmed,
                evidence: "用户手建".to_string(),
            });
        }
    }

    InferenceResult {
        items,
        edges,
        parent_of,
        composite_map,
    }
}

//! Backend `cordis-rs` plugin providing L0/L1 project intelligence:
//! - Default & per-project folder rules (`full` / `passive` / `ignore` + sequence folding)
//! - Deterministic filename parsing, material discovery, and evolution chain inference
//! - Two-level folder folding (versions/backups/exports + sequential image atlases)
//! - Cross-session and post-delivery stale/review alerts

pub mod normalize;
pub mod parser;
pub mod rules;
pub mod sequence;
pub mod stale;
pub mod visual;

use std::borrow::Cow;
use std::collections::HashMap;
use std::convert::Infallible;
use std::sync::{Arc, RwLock};
use std::time::{SystemTime, UNIX_EPOCH};

use cordis::{Context, FiberHandle, InjectSpec, Plugin, PreparedPlugin, Service};

use crate::core::fs_walk::{WalkPolicy, collect_files_parallel};
use crate::core::{BoxFuture, BridgeRegistry, EventBus, HostPaths, IndexSnapshotService};
use crate::shared::domain::{
    CanvasItemKind, FolderRule, IndexedEntrySummary, IntelligenceSnapshot,
    ProjectIntelligenceConfig,
};
use crate::shared::protocol::{
    AnalyzeProjectRequest, GetSnapshotRequest, IntelSnapshotReadyPayload,
    SetDefaultFolderRulesRequest, SetIntelligenceConfigRequest, commands, events,
};

use self::normalize::suggest_material_aliases;
use self::rules::{
    load_default_folder_rules, merge_rules, run_inference, save_default_folder_rules,
};
use self::sequence::build_folder_folds;
use self::stale::{build_directory_pairs, build_material_summaries, compute_deliveries_and_stale};
use self::visual::infer_visual_candidate_edges;

#[derive(Default)]
struct IntelState {
    configs: HashMap<String, ProjectIntelligenceConfig>,
    snapshots: HashMap<String, IntelligenceSnapshot>,
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0)
}

fn normalize_key(root_path: &str) -> String {
    root_path
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_ascii_lowercase()
}

fn classify_entry_kind(name: &str) -> CanvasItemKind {
    let ext = name
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default();
    if matches!(
        ext.as_str(),
        "png"
            | "jpg"
            | "jpeg"
            | "webp"
            | "gif"
            | "bmp"
            | "ico"
            | "avif"
            | "heic"
            | "heif"
            | "tif"
            | "tiff"
            | "svg"
    ) {
        CanvasItemKind::Image
    } else if matches!(
        ext.as_str(),
        "zip" | "rar" | "7z" | "tar" | "gz" | "tgz" | "bz2" | "xz"
    ) {
        CanvasItemKind::Archive
    } else {
        CanvasItemKind::File
    }
}

/// Fallback direct disk walk when `IndexSnapshotService` has not yet indexed `root_path`
/// (e.g. Browse Mode or first switch to the Material Track Board before scan finishes).
pub(crate) fn collect_entries_from_disk(root_path: &str) -> Vec<IndexedEntrySummary> {
    let root = std::path::Path::new(root_path);
    let Ok(walked) = collect_files_parallel(root, WalkPolicy::project_intelligence()) else {
        return Vec::new();
    };
    let root_norm = root_path.replace('\\', "/");
    let root_trimmed = root_norm.trim_end_matches('/');

    walked
        .into_iter()
        .map(|entry| {
            let name = entry
                .path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned();
            let full_path = entry.path.to_string_lossy().into_owned();
            let full_norm = full_path.replace('\\', "/");
            let rel_norm = rules::normalize_rel_path(root_trimmed, &full_norm);
            let kind = classify_entry_kind(&name);
            IndexedEntrySummary {
                id: format!("disk:{rel_norm}"),
                name,
                path: full_path,
                kind,
                size: entry.size,
                mtime_ms: entry.mtime_ms,
                mime_type: None,
            }
        })
        .collect()
}

/// Pure function running the full L1 analysis pipeline over a list of indexed entries.
pub fn analyze_entries(
    root_path: &str,
    entries: &[IndexedEntrySummary],
    default_rules: &[FolderRule],
    config: &ProjectIntelligenceConfig,
) -> IntelligenceSnapshot {
    let rules = merge_rules(default_rules, &config.folder_rules);
    let mut inf = run_inference(root_path, entries, &rules, config);
    let rejected_set: std::collections::HashSet<(String, String)> = config
        .overrides
        .rejected_edges
        .iter()
        .filter(|e| e.kind.is_none())
        .map(|e| (e.source_rel_path.clone(), e.target_rel_path.clone()))
        .collect();
    let visual_edges =
        infer_visual_candidate_edges(root_path, &inf.items, &inf.edges, &rejected_set);
    inf.edges.extend(visual_edges.into_iter().filter(|edge| {
        !config.overrides.rejected_edges.iter().any(|r| {
            r.kind == Some(edge.kind)
                && r.source_rel_path == edge.source_rel_path
                && r.target_rel_path == edge.target_rel_path
        })
    }));
    let stale_alerts = compute_deliveries_and_stale(&mut inf.items, &inf.edges, &config.deliveries);
    let folder_folds = build_folder_folds(&inf.items, &inf.edges);
    let materials = build_material_summaries(
        &inf.items,
        &inf.parent_of,
        config.planned_materials.as_deref(),
    );
    let alias_suggestions = suggest_material_aliases(&materials, &config.overrides);
    let directory_pairs = build_directory_pairs(&inf.edges);
    let visible_files_after_fold: usize = folder_folds.iter().map(|f| f.visible_count).sum();
    let total_files = inf.items.len();

    IntelligenceSnapshot {
        root_path: root_path.to_string(),
        analyzed_at_ms: now_epoch_ms(),
        total_files,
        visible_files_after_fold,
        files: inf.items.into_iter().map(|w| w.file).collect(),
        edges: inf.edges,
        materials,
        folder_folds,
        directory_pairs,
        stale_alerts,
        alias_suggestions,
    }
}

fn snapshot_file_path(root_path: &str) -> std::path::PathBuf {
    std::path::Path::new(root_path)
        .join(".filelane")
        .join("intelligence-snapshot.json")
}

fn load_persisted_snapshot(root_path: &str) -> Option<IntelligenceSnapshot> {
    let path = snapshot_file_path(root_path);
    let raw = std::fs::read_to_string(path).ok()?;
    serde_json::from_str::<IntelligenceSnapshot>(&raw).ok()
}

fn save_persisted_snapshot(root_path: &str, snapshot: &IntelligenceSnapshot) {
    let root = std::path::Path::new(root_path);
    if !root.is_dir() {
        return;
    }
    let path = snapshot_file_path(root_path);
    if let Some(parent) = path.parent() {
        if std::fs::create_dir_all(parent).is_err() {
            return;
        }
    }
    let Ok(json) = serde_json::to_string(snapshot) else {
        return;
    };
    let tmp = path.with_extension("json.tmp");
    if std::fs::write(&tmp, json).is_ok() {
        let _ = std::fs::rename(&tmp, &path);
    }
}

#[derive(Default)]
pub struct ProjectIntelligencePlugin;

impl Plugin for ProjectIntelligencePlugin {
    type Config = ();
    type Input = ();
    type PrepareError = Infallible;
    type ApplyError = std::io::Error;

    fn name(&self) -> Cow<'_, str> {
        Cow::Borrowed("project_intelligence")
    }

    fn inject(&self) -> InjectSpec {
        InjectSpec::none()
            .require(BridgeRegistry::NAME)
            .require(EventBus::NAME)
            .require(HostPaths::NAME)
    }

    fn prepare(&self, _config: Self::Config) -> Result<Self::Input, Self::PrepareError> {
        Ok(())
    }

    async fn apply(&self, ctx: Context, _input: &Self::Input) -> Result<(), Self::ApplyError> {
        let bridge = ctx
            .try_service::<BridgeRegistry>()
            .map_err(|err| std::io::Error::other(format!("BridgeRegistry unavailable: {err}")))?;
        let events = ctx
            .try_service::<EventBus>()
            .map_err(|err| std::io::Error::other(format!("EventBus unavailable: {err}")))?;
        let paths = ctx
            .try_service::<HostPaths>()
            .map_err(|err| std::io::Error::other(format!("HostPaths unavailable: {err}")))?;

        let state = Arc::new(RwLock::new(IntelState::default()));

        // intel:get-default-rules
        let get_rules_paths = Arc::clone(&paths);
        let dispose_get_rules = bridge.register_typed(
            commands::INTEL_GET_DEFAULT_RULES,
            move |_req: serde_json::Value| {
                let dir = get_rules_paths.config_dir.clone();
                async move {
                    tokio::task::spawn_blocking(move || load_default_folder_rules(&dir))
                        .await
                        .map_err(|err| format!("intel:get-default-rules join error: {err}"))
                }
            },
        );

        // intel:set-default-rules
        let set_rules_paths = Arc::clone(&paths);
        let dispose_set_rules = bridge.register_typed(
            commands::INTEL_SET_DEFAULT_RULES,
            move |req: SetDefaultFolderRulesRequest| {
                let dir = set_rules_paths.config_dir.clone();
                async move {
                    tokio::task::spawn_blocking(move || {
                        save_default_folder_rules(&dir, &req.rules)?;
                        Ok::<Vec<FolderRule>, String>(req.rules)
                    })
                    .await
                    .map_err(|err| format!("intel:set-default-rules join error: {err}"))?
                }
            },
        );

        // intel:get-snapshot (checks memory first, then <project>/.filelane/intelligence-snapshot.json)
        let get_snap_state = Arc::clone(&state);
        let dispose_get_snap = bridge.register_typed(
            commands::INTEL_GET_SNAPSHOT,
            move |req: GetSnapshotRequest| {
                let state = Arc::clone(&get_snap_state);
                async move {
                    let key = normalize_key(&req.root_path);
                    if let Ok(guard) = state.read() {
                        if let Some(cached) = guard.snapshots.get(&key) {
                            return Ok::<Option<IntelligenceSnapshot>, String>(Some(cached.clone()));
                        }
                    }
                    let root_path = req.root_path.clone();
                    let persisted = tokio::task::spawn_blocking(move || {
                        load_persisted_snapshot(&root_path)
                    })
                    .await
                    .map_err(|err| format!("intel:get-snapshot join error: {err}"))?;
                    if let Some(ref snap) = persisted {
                        if let Ok(mut guard) = state.write() {
                            guard.snapshots.insert(key, snap.clone());
                        }
                    }
                    Ok::<Option<IntelligenceSnapshot>, String>(persisted)
                }
            },
        );

        // intel:analyze-project
        let an_ctx = ctx.clone();
        let an_events = Arc::clone(&events);
        let an_paths = Arc::clone(&paths);
        let an_state = Arc::clone(&state);
        let dispose_analyze = bridge.register_typed(
            commands::INTEL_ANALYZE_PROJECT,
            move |req: AnalyzeProjectRequest| {
                let ctx = an_ctx.clone();
                let events = Arc::clone(&an_events);
                let config_dir = an_paths.config_dir.clone();
                let state = Arc::clone(&an_state);
                async move {
                    let key = normalize_key(&req.root_path);
                    let config = {
                        let mut guard = state
                            .write()
                            .map_err(|_| "Intelligence state lock poisoned".to_string())?;
                        if let Some(cfg) = req.config {
                            guard.configs.insert(key.clone(), cfg.clone());
                            cfg
                        } else {
                            guard.configs.get(&key).cloned().unwrap_or_default()
                        }
                    };
                    let entries = ctx
                        .try_service::<IndexSnapshotService>()
                        .map(|svc| svc.0.list_project_entries(&req.root_path))
                        .unwrap_or_default();
                    let root_path = req.root_path.clone();
                    let snapshot = tokio::task::spawn_blocking(move || {
                        let resolved_entries = if entries.is_empty()
                            && std::path::Path::new(&root_path).is_dir()
                        {
                            collect_entries_from_disk(&root_path)
                        } else {
                            entries
                        };
                        let defaults = load_default_folder_rules(&config_dir);
                        let snap = analyze_entries(&root_path, &resolved_entries, &defaults, &config);
                        save_persisted_snapshot(&root_path, &snap);
                        snap
                    })
                    .await
                    .map_err(|err| format!("intel:analyze-project join error: {err}"))?;

                    if let Ok(mut guard) = state.write() {
                        guard.snapshots.insert(key, snapshot.clone());
                    }
                    events.emit(
                        events::INTEL_SNAPSHOT_READY,
                        &IntelSnapshotReadyPayload {
                            root_path: req.root_path,
                            snapshot: snapshot.clone(),
                        },
                    );
                    Ok::<IntelligenceSnapshot, String>(snapshot)
                }
            },
        );

        // intel:set-config
        let cfg_ctx = ctx.clone();
        let cfg_events = Arc::clone(&events);
        let cfg_paths = Arc::clone(&paths);
        let cfg_state = Arc::clone(&state);
        let dispose_set_config = bridge.register_typed(
            commands::INTEL_SET_CONFIG,
            move |req: SetIntelligenceConfigRequest| {
                let ctx = cfg_ctx.clone();
                let events = Arc::clone(&cfg_events);
                let config_dir = cfg_paths.config_dir.clone();
                let state = Arc::clone(&cfg_state);
                async move {
                    let key = normalize_key(&req.root_path);
                    if let Ok(mut guard) = state.write() {
                        guard.configs.insert(key.clone(), req.config.clone());
                    }
                    let entries = ctx
                        .try_service::<IndexSnapshotService>()
                        .map(|svc| svc.0.list_project_entries(&req.root_path))
                        .unwrap_or_default();
                    let root_path = req.root_path.clone();
                    let config = req.config;
                    let snapshot = tokio::task::spawn_blocking(move || {
                        let resolved_entries = if entries.is_empty()
                            && std::path::Path::new(&root_path).is_dir()
                        {
                            collect_entries_from_disk(&root_path)
                        } else {
                            entries
                        };
                        let defaults = load_default_folder_rules(&config_dir);
                        let snap = analyze_entries(&root_path, &resolved_entries, &defaults, &config);
                        save_persisted_snapshot(&root_path, &snap);
                        snap
                    })
                    .await
                    .map_err(|err| format!("intel:set-config join error: {err}"))?;

                    if let Ok(mut guard) = state.write() {
                        guard.snapshots.insert(key, snapshot.clone());
                    }
                    events.emit(
                        events::INTEL_SNAPSHOT_READY,
                        &IntelSnapshotReadyPayload {
                            root_path: req.root_path,
                            snapshot: snapshot.clone(),
                        },
                    );
                    Ok::<IntelligenceSnapshot, String>(snapshot)
                }
            },
        );

        let _ = ctx
            .effect_sync(move || {
                dispose_get_rules();
                dispose_set_rules();
                dispose_get_snap();
                dispose_analyze();
                dispose_set_config();
            })
            .map_err(|err| {
                std::io::Error::other(format!(
                    "Failed to register project_intelligence cleanup: {err}"
                ))
            })?;

        Ok(())
    }
}

pub fn spawn(ctx: &Context) -> BoxFuture<Result<FiberHandle, String>> {
    let ctx = ctx.clone();
    Box::pin(async move {
        let prepared = PreparedPlugin::from_input(ProjectIntelligencePlugin, ());
        ctx.spawn(prepared)
            .await
            .map_err(|err| format!("Failed to spawn project_intelligence plugin: {err}"))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared::domain::{
        CanvasItemKind, DeliveryFileSnapshot, DeliveryKind, DeliveryRecord, EdgeOverride,
        EvolutionKind, FolderInferencePolicy, IntelligenceOverrides, WorkStage,
    };

    const MIN: u64 = 60_000;
    const BASE: u64 = 1_760_000_000_000;

    fn entry(rel: &str, size: u64, offset_min: u64) -> IndexedEntrySummary {
        let full = format!("P:/Huawei/{rel}");
        let name = rel.rsplit('/').next().unwrap_or(rel).to_string();
        let kind = if name.ends_with(".jpg") || name.ends_with(".png") {
            CanvasItemKind::Image
        } else if name.ends_with(".zip") {
            CanvasItemKind::Archive
        } else {
            CanvasItemKind::File
        };
        IndexedEntrySummary {
            id: rel.to_string(),
            name,
            path: full,
            kind,
            size,
            mtime_ms: BASE + offset_min * MIN,
            mime_type: None,
        }
    }

    #[test]
    fn infers_arch_gas_station_and_mic_card_with_folder_rules() {
        let mut entries = vec![
            // Ignore folder `0`
            entry("0/101-拱门-参考图.jpg", 100, 1),
            // Passive client folder `资料`
            entry("资料/02-能量加油站/BUG卡片文案.xlsx", 200, 2),
            entry("资料/随机客户表.xlsx", 200, 3),
            // Arch chain (PNG saved 1 min earlier than CDR)
            entry("平面设计文件/101-拱门.cdr", 1000, 100),
            entry("平面设计文件/101-拱门-1.cdr", 1000, 200),
            entry("平面设计文件/制作文件/101-拱门-制作文件.cdr", 1000, 300),
            entry("平面设计文件/制作文件/101-拱门-制作文件-转图.cdr", 1000, 310),
            entry("平面设计文件/制作文件/下单文件/101-拱门-制作文件-转图_转曲X4.cdr", 1000, 320),
            entry("平面设计文件/制作文件/下单文件/101-拱门-制作文件-转图_转曲X4.png", 100, 319),
            // Gas station across folders with 3 branches
            entry("平面设计文件/102-能量加油站.cdr", 1000, 100),
            entry("平面设计文件/102-能量加油站-1.cdr", 1000, 200),
            entry("平面设计文件/制作文件/102-能量加油站-制作文件.cdr", 1000, 300),
            entry("平面设计文件/制作文件/102-能量加油站-制作文件-1.cdr", 1000, 350),
            entry("平面设计文件/制作文件/下单文件/102-能量加油站-制作文件-1_转曲X4.cdr", 1000, 360),
            entry("平面设计文件/制作文件/102-1-能量加油站卡片.cdr", 1000, 400),
            entry("平面设计文件/制作文件/下单文件/快印类/102-1-能量加油站卡片-转曲.cdr", 1000, 410),
            entry("平面设计文件/制作文件/未下单/102-能量加油站-插卡盒子.cdr", 1000, 500),
            entry("平面设计文件/制作文件/未下单/二次下单文件/木质/102-能量加油站-插卡盒子_转曲X4.cdr", 1000, 510),
            // Mic/hand card: backup reveals earlier creation before JPG exports
            entry("平面设计文件/制作文件/Backup_of_601-麦标手卡.cdr", 900, 600),
            entry("平面设计文件/制作文件/601-麦标手卡.cdr", 1000, 650),
            entry("平面设计文件/制作文件/未下单/二次下单文件/601-手卡（210x148.5mm）.jpg", 200, 642),
            entry("平面设计文件/制作文件/未下单/二次下单文件/圣/602-麦标（33x5.8cm）.jpg", 200, 642),
            // Proposal folder `导图`: PDF version chain
            entry("导图/成研1024-方案v1.0.pdf", 500, 150),
            entry("导图/成研1024-方案v2.0.pdf", 520, 250),
            // Auxiliary single design file
            entry("平面设计文件/LOGO.psd", 300, 50),
        ];
        // Sequence images in `xuan/301` (6 images -> folded to 1 atlas)
        for i in 1..=6 {
            entries.push(entry(&format!("xuan/301/01-{i}.png"), 50, 700 + i));
        }

        let defaults = rules::builtin_default_folder_rules();
        let snap = analyze_entries(
            "P:/Huawei",
            &entries,
            &defaults,
            &ProjectIntelligenceConfig::default(),
        );

        // `0/` is ignored: no material, no edge
        let ref_file = snap.files.iter().find(|f| f.rel_path.starts_with("0/")).unwrap();
        assert_eq!(ref_file.policy, FolderInferencePolicy::Ignore);
        assert!(ref_file.materials.is_empty());

        // `资料/随机客户表.xlsx` is passive: must not invent a new material
        let random_client = snap
            .files
            .iter()
            .find(|f| f.rel_path == "资料/随机客户表.xlsx")
            .unwrap();
        assert_eq!(random_client.policy, FolderInferencePolicy::Passive);
        assert!(random_client.materials.is_empty());

        // `资料/02-能量加油站/BUG卡片文案.xlsx` passively links to existing material
        let gas_doc = snap
            .files
            .iter()
            .find(|f| f.rel_path.contains("BUG卡片文案"))
            .unwrap();
        assert_eq!(gas_doc.materials, vec!["能量加油站"]);

        // `导图` has stage Proposal & PDFs form a version chain
        assert!(snap.edges.iter().any(|e| {
            e.source_rel_path == "导图/成研1024-方案v1.0.pdf"
                && e.target_rel_path == "导图/成研1024-方案v2.0.pdf"
                && e.kind == EvolutionKind::Version
        }));

        // `xuan/301` folds 6 sequential images into 1 atlas card
        let xuan_fold = snap
            .folder_folds
            .iter()
            .find(|f| f.folder_rel_path == "xuan/301")
            .unwrap();
        assert_eq!(xuan_fold.stage, WorkStage::Render);
        assert_eq!(xuan_fold.total_count, 6);
        assert_eq!(xuan_fold.visible_count, 1);
        assert_eq!(xuan_fold.atlas_groups.len(), 1);

        // Arch PNG <- CDR despite PNG mtime being 1 min earlier
        assert!(snap.edges.iter().any(|e| {
            e.source_rel_path.ends_with("101-拱门-制作文件-转图_转曲X4.cdr")
                && e.target_rel_path.ends_with("101-拱门-制作文件-转图_转曲X4.png")
                && e.kind == EvolutionKind::Export
        }));

        // Mic/hand card splits 1 -> 2 across 3 folders using backup t0
        assert!(snap.edges.iter().any(|e| {
            e.source_rel_path.ends_with("601-麦标手卡.cdr")
                && e.target_rel_path.contains("601-手卡")
        }));
        assert!(snap.edges.iter().any(|e| {
            e.source_rel_path.ends_with("601-麦标手卡.cdr")
                && e.target_rel_path.contains("602-麦标")
        }));

        // Auxiliary classification
        let logo = snap.materials.iter().find(|m| m.name == "LOGO").unwrap();
        assert!(logo.is_auxiliary);
        let arch = snap.materials.iter().find(|m| m.name == "拱门").unwrap();
        assert!(!arch.is_auxiliary);
        assert!(arch.has_design && arch.has_production && arch.has_order);

        // Same-session 8-minute save on 601-麦标手卡.cdr must NOT trigger stale alert
        assert!(
            !snap
                .stale_alerts
                .iter()
                .any(|a| a.source_rel_path.ends_with("601-麦标手卡.cdr"))
        );
    }

    #[test]
    fn confirmations_keep_distinct_meanings_for_one_pair() {
        use crate::shared::domain::EvolutionKind;
        let entries = vec![entry("设计/a.cdr", 100, 1), entry("设计/b.pdf", 101, 2)];
        let mut cfg = ProjectIntelligenceConfig::default();
        for kind in [EvolutionKind::Export, EvolutionKind::Derive] {
            cfg.overrides.confirmed_edges.push(EdgeOverride {
                source_rel_path: "设计/a.cdr".into(),
                target_rel_path: "设计/b.pdf".into(),
                kind: Some(kind),
            });
        }
        let snap = analyze_entries("P:/demo", &entries, &[], &cfg);
        for kind in [EvolutionKind::Export, EvolutionKind::Derive] {
            assert!(snap.edges.iter().any(|e| e.kind == kind));
        }
    }

    #[test]
    fn overrides_and_delivery_snapshot_trigger_expected_behavior() {
        let entries = vec![
            entry("平面设计文件/101-拱门.cdr", 1000, 100),
            entry("平面设计文件/制作文件/101-拱门-制作文件.cdr", 1000, 200),
            entry("平面设计文件/制作文件/下单文件/101-拱门-制作文件_转曲X4.cdr", 1000, 220),
        ];
        let defaults = rules::builtin_default_folder_rules();
        let cfg = ProjectIntelligenceConfig {
            version: 1,
            folder_rules: vec![],
            overrides: IntelligenceOverrides {
                rejected_edges: vec![EdgeOverride {
                    source_rel_path: "平面设计文件/101-拱门.cdr".to_string(),
                    target_rel_path: "平面设计文件/制作文件/101-拱门-制作文件.cdr".to_string(),
                    kind: None,
                }],
                ..Default::default()
            },
            deliveries: vec![DeliveryRecord {
                id: "del-1".to_string(),
                kind: DeliveryKind::FactoryOrder,
                sent_at: "2025-10-21T20:00:00Z".to_string(),
                recipient: "测试厂".to_string(),
                note: None,
                files: vec![DeliveryFileSnapshot {
                    rel_path: "平面设计文件/制作文件/下单文件/101-拱门-制作文件_转曲X4.cdr".to_string(),
                    mtime_ms: BASE + 210 * MIN, // older than current 220 min -> modified after delivery
                    size: 1000,
                }],
            }],
            planned_materials: None,
            ..Default::default()
        };

        let snap = analyze_entries("P:/Huawei", &entries, &defaults, &cfg);
        // Rejected edge must not reappear
        assert!(!snap.edges.iter().any(|e| {
            e.source_rel_path == "平面设计文件/101-拱门.cdr"
                && e.target_rel_path == "平面设计文件/制作文件/101-拱门-制作文件.cdr"
        }));
        // Modified after delivery alert must fire
        let order_file = snap
            .files
            .iter()
            .find(|f| f.rel_path.ends_with("_转曲X4.cdr"))
            .unwrap();
        assert!(order_file.delivered);
        assert!(order_file.needs_review);
        assert!(!snap.stale_alerts.is_empty());
    }

    #[test]
    fn suggests_material_aliases_and_matches_similar_images_via_dhash() {
        use image::{ImageBuffer, Rgb};

        // 1. Alias normalization suggestions
        let alias_entries = vec![
            entry("平面设计文件/制作文件/食堂桁架.cdr", 1000, 10),
            entry("平面设计文件/延展画面/一次下单文件/华为1024食堂桁架.cdr", 1000, 20),
            entry("平面设计文件/制作文件/101-拱门.cdr", 1000, 30),
            entry("平面设计文件/制作文件/101-门头.cdr", 1000, 35),
        ];
        let defaults = rules::builtin_default_folder_rules();
        let alias_snap = analyze_entries(
            "P:/Huawei",
            &alias_entries,
            &defaults,
            &ProjectIntelligenceConfig::default(),
        );
        assert!(alias_snap.alias_suggestions.iter().any(|s| {
            s.source_name == "华为1024食堂桁架" && s.target_name == "食堂桁架"
        }));
        assert!(alias_snap.alias_suggestions.iter().any(|s| {
            (s.source_name == "门头" && s.target_name == "拱门")
                || (s.source_name == "拱门" && s.target_name == "门头")
        }));

        // 2. Visual dHash candidate edge matching on real PNGs in a tempdir
        let dir = tempfile::tempdir().unwrap();
        let d_design = dir.path().join("平面设计文件");
        let d_export = dir.path().join("导出");
        std::fs::create_dir_all(&d_design).unwrap();
        std::fs::create_dir_all(&d_export).unwrap();

        let make_gradient = |flip: bool| {
            ImageBuffer::from_fn(32, 32, |x, y| {
                let v = if flip { 255 - (x * 8) as u8 } else { (x * 8) as u8 };
                Rgb([v, (y * 6) as u8, 128])
            })
        };
        let p_anchor = d_design.join("101-拱门.png");
        let p_same = d_export.join("05.png");
        let p_diff = d_export.join("06.png");
        make_gradient(false).save(&p_anchor).unwrap();
        make_gradient(false).save(&p_same).unwrap();
        make_gradient(true).save(&p_diff).unwrap();

        let root_str = dir.path().to_string_lossy().into_owned();
        let img_entries = vec![
            IndexedEntrySummary {
                id: "a".into(),
                name: "101-拱门.png".into(),
                path: p_anchor.to_string_lossy().into_owned(),
                kind: CanvasItemKind::Image,
                size: 100,
                mtime_ms: BASE + 10 * MIN,
                mime_type: Some("image/png".into()),
            },
            IndexedEntrySummary {
                id: "s".into(),
                name: "05.png".into(),
                path: p_same.to_string_lossy().into_owned(),
                kind: CanvasItemKind::Image,
                size: 100,
                mtime_ms: BASE + 20 * MIN,
                mime_type: Some("image/png".into()),
            },
            IndexedEntrySummary {
                id: "d".into(),
                name: "06.png".into(),
                path: p_diff.to_string_lossy().into_owned(),
                kind: CanvasItemKind::Image,
                size: 100,
                mtime_ms: BASE + 20 * MIN,
                mime_type: Some("image/png".into()),
            },
        ];
        let v_snap = analyze_entries(
            &root_str,
            &img_entries,
            &defaults,
            &ProjectIntelligenceConfig::default(),
        );
        assert!(v_snap.edges.iter().any(|e| {
            e.source_rel_path == "平面设计文件/101-拱门.png"
                && e.target_rel_path == "导出/05.png"
                && e.confidence == crate::shared::domain::EdgeConfidence::Candidate
        }));
        assert!(!v_snap.edges.iter().any(|e| {
            e.target_rel_path == "导出/06.png"
        }));
    }

    #[test]
    fn collect_entries_from_disk_skips_noise_and_feeds_analyze_entries() {
        let dir = tempfile::tempdir().unwrap();
        let design_dir = dir.path().join("平面设计文件");
        let meta_dir = dir.path().join(".filelane");
        std::fs::create_dir_all(&design_dir).unwrap();
        std::fs::create_dir_all(&meta_dir).unwrap();
        std::fs::write(design_dir.join("101-拱门.cdr"), b"cdr").unwrap();
        std::fs::write(design_dir.join("102-海报.psd"), b"psd").unwrap();
        std::fs::write(design_dir.join("Thumbs.db"), b"noise").unwrap();
        std::fs::write(meta_dir.join("project.json"), b"{}").unwrap();

        let root_str = dir.path().to_string_lossy().into_owned();
        let entries = collect_entries_from_disk(&root_str);
        assert_eq!(entries.len(), 2);

        let defaults = rules::builtin_default_folder_rules();
        let snap = analyze_entries(
            &root_str,
            &entries,
            &defaults,
            &ProjectIntelligenceConfig::default(),
        );
        assert_eq!(snap.files.len(), 2);
        assert!(!snap.materials.is_empty());
        assert!(snap.materials.iter().any(|m| m.name == "拱门"));
        assert!(snap.materials.iter().any(|m| m.name == "海报"));
    }
}

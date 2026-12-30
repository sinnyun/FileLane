//! Pure 5-state working-tree classifier & preflight Dry-Run planner.
//! Separates files into: vault-only, synced, modified, added, and removed-candidates,
//! with secondary SHA-256 verification for mtime-drifted files and Windows case-collision detection.

use super::catalog::{listed, removed_path_set, safe, sha256_file_hex, volumes};
use super::engine::{self, Result};
use super::super::scan::scan;
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::Path,
};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanFileItem {
    pub rel_path: String,
    pub size: u64,
    pub mtime_ms: u64,
    pub state: String, // "added" | "modified" | "synced" | "vault-only" | "removed"
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub suspected_rename_to: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeClassification {
    pub added: Vec<PlanFileItem>,
    pub modified: Vec<PlanFileItem>,
    pub synced: Vec<PlanFileItem>,
    pub vault_only: Vec<PlanFileItem>,
    pub removed_candidates: Vec<PlanFileItem>,
    pub case_collisions: Vec<String>,
}

pub fn entry_mtime_ms(v: &Value) -> u64 {
    v["mtimeMs"]
        .as_u64()
        .or_else(|| v["mtimeMs"].as_f64().map(|t| t as u64))
        .unwrap_or(0)
}

/// Classify all files in `root` against the catalog `meta`.
/// When `verify_mtime_drift_with_hash` is true, any file whose `size` matches the archive record
/// but whose `mtime` drifted is hashed locally against `record.sha256` so untouched files
/// (e.g., opened in design software or copied without preserving mtime) are accurately classified
/// as `synced` rather than falsely flagged as `modified`.
pub fn classify_worktree(
    root: &Path,
    meta: &Value,
    verify_mtime_drift_with_hash: bool,
) -> Result<WorktreeClassification> {
    let active = meta["archive"]["mode"] == "archived";
    let default_name = format!(
        "{}.zpaq",
        root.file_name()
            .ok_or("项目没有名称")?
            .to_string_lossy()
    );
    let name = meta["archive"]["archiveFileName"]
        .as_str()
        .unwrap_or(&default_name);
    let (_, existing_artifacts) = volumes(root, name).unwrap_or_else(|_| (root.join(name), vec![]));
    let artifact_set: HashSet<String> = existing_artifacts
        .iter()
        .filter_map(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .map(|s| s.to_ascii_lowercase())
        })
        .collect();

    let scanned = scan(root, false)?;
    let live_files = scanned["files"].as_array().ok_or("扫描项目失败")?;
    let conflicts = scanned["meta"]["conflicts"].as_array();
    let records = if active { listed(meta) } else { BTreeMap::new() };
    let removed_recorded = removed_path_set(meta);

    let tracked_map: HashMap<String, String> = meta["archive"]["extractedFiles"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| {
            Some((
                v["relPath"].as_str()?.to_owned(),
                v["fingerprint"].as_str()?.to_owned(),
            ))
        })
        .collect();

    // Case-insensitive lookup for archive records (detects Windows rename casing collisions).
    let mut lower_to_canonical: HashMap<String, String> = HashMap::new();
    for rel in records.keys() {
        lower_to_canonical.insert(rel.to_ascii_lowercase(), rel.clone());
    }

    let mut added = Vec::new();
    let mut modified = Vec::new();
    let mut synced = Vec::new();
    let mut case_collisions = Vec::new();
    let mut seen_archived = HashSet::new();

    for f in live_files {
        let Some(rel) = f["relPath"].as_str() else {
            continue;
        };
        if conflicts.is_some_and(|names| names.iter().any(|n| n.as_str() == Some(rel))) {
            continue;
        }
        if !rel.contains('/') && artifact_set.contains(&rel.to_ascii_lowercase()) {
            continue;
        }
        if !safe(rel) {
            continue;
        }
        let size = f["size"].as_u64().unwrap_or(0);
        let mtime_ms = entry_mtime_ms(f);

        if !active {
            added.push(PlanFileItem {
                rel_path: rel.to_owned(),
                size,
                mtime_ms,
                state: "added".to_owned(),
                reason: None,
                suspected_rename_to: None,
            });
            continue;
        }

        if let Some(prev) = records.get(rel) {
            seen_archived.insert(rel.to_owned());
            let prev_size = prev["size"].as_u64().unwrap_or(0);
            let prev_mtime = entry_mtime_ms(prev);
            let prev_sha = prev["sha256"].as_str();
            let fp = format!("{size}:{mtime_ms}");
            let exact_meta_match = size == prev_size && mtime_ms == prev_mtime;
            let tracked_match = tracked_map.get(rel).is_some_and(|t| t == &fp);

            if exact_meta_match || tracked_match {
                // Even if mtime/size match, if hash check requested & sha256 exists and differs, catch it!
                if verify_mtime_drift_with_hash
                    && let Some(expected_sha) = prev_sha
                    && let Ok(live_sha) = sha256_file_hex(&root.join(rel))
                    && live_sha != expected_sha
                {
                    modified.push(PlanFileItem {
                        rel_path: rel.to_owned(),
                        size,
                        mtime_ms,
                        state: "modified".to_owned(),
                        reason: Some("文件内容 SHA-256 与归档版本不同".to_owned()),
                        suspected_rename_to: None,
                    });
                    continue;
                }
                synced.push(PlanFileItem {
                    rel_path: rel.to_owned(),
                    size,
                    mtime_ms,
                    state: "synced".to_owned(),
                    reason: None,
                    suspected_rename_to: None,
                });
            } else if verify_mtime_drift_with_hash
                && size == prev_size
                && let Some(expected_sha) = prev_sha
                && let Ok(live_sha) = sha256_file_hex(&root.join(rel))
                && live_sha == expected_sha
            {
                // mtime drifted (e.g. opened without saving or edited then reverted), content identical!
                synced.push(PlanFileItem {
                    rel_path: rel.to_owned(),
                    size,
                    mtime_ms,
                    state: "synced".to_owned(),
                    reason: Some("时间戳变化但内容 SHA-256 与归档完全一致".to_owned()),
                    suspected_rename_to: None,
                });
            } else {
                modified.push(PlanFileItem {
                    rel_path: rel.to_owned(),
                    size,
                    mtime_ms,
                    state: "modified".to_owned(),
                    reason: Some(if size != prev_size {
                        format!("大小已变化 ({prev_size} → {size})")
                    } else {
                        "修改时间或内容已变化".to_owned()
                    }),
                    suspected_rename_to: None,
                });
            }
        } else {
            if let Some(existing_rel) = lower_to_canonical.get(&rel.to_ascii_lowercase())
                && existing_rel != rel
            {
                case_collisions.push(format!("{existing_rel} ↔ {rel}"));
            }
            added.push(PlanFileItem {
                rel_path: rel.to_owned(),
                size,
                mtime_ms,
                state: "added".to_owned(),
                reason: None,
                suspected_rename_to: None,
            });
        }
    }

    // Build hash map of added files so we can hint suspected renames/moves.
    let mut added_by_sha: HashMap<String, String> = HashMap::new();
    if verify_mtime_drift_with_hash && active && !added.is_empty() && added.len() <= 500 {
        for item in &added {
            if let Ok(h) = sha256_file_hex(&root.join(&item.rel_path)) {
                added_by_sha.entry(h).or_insert_with(|| item.rel_path.clone());
            }
        }
    }

    let keep_mode = meta["archive"]["sourceDisposal"].as_str() == Some("keep");
    let mut vault_only = Vec::new();
    let mut removed_candidates = Vec::new();

    for (rel, prev) in &records {
        if seen_archived.contains(rel) || removed_recorded.contains(rel) {
            continue;
        }
        let size = prev["size"].as_u64().unwrap_or(0);
        let mtime_ms = entry_mtime_ms(prev);
        let was_tracked = tracked_map.contains_key(rel);
        let suspected_rename = prev["sha256"]
            .as_str()
            .and_then(|sha| added_by_sha.get(sha).cloned());

        if keep_mode || was_tracked || suspected_rename.is_some() {
            let reason = if let Some(ref renamed) = suspected_rename {
                format!("疑似已重命名/移动为 {renamed}")
            } else if was_tracked {
                "曾检出到工作区，现已从本地删除或移走".to_owned()
            } else {
                "本地原文件已删除".to_owned()
            };
            removed_candidates.push(PlanFileItem {
                rel_path: rel.clone(),
                size,
                mtime_ms,
                state: "removed".to_owned(),
                reason: Some(reason),
                suspected_rename_to: suspected_rename,
            });
        }
        vault_only.push(PlanFileItem {
            rel_path: rel.clone(),
            size,
            mtime_ms,
            state: "vault-only".to_owned(),
            reason: None,
            suspected_rename_to: None,
        });
    }

    added.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));
    modified.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));
    synced.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));
    vault_only.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));
    removed_candidates.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));

    Ok(WorktreeClassification {
        added,
        modified,
        synced,
        vault_only,
        removed_candidates,
        case_collisions,
    })
}

/// Build a transparent preflight report for any destructive or mutating workflow.
/// Gives the frontend exact itemized lists of what will be archived, reclaimed, protected,
/// or permanently deleted before the user clicks confirm.
pub fn build_plan(root: &Path, action: &str, meta: &Value) -> Result<Value> {
    let active = meta["archive"]["mode"] == "archived";
    let default_name = format!(
        "{}.zpaq",
        root.file_name()
            .ok_or("项目没有名称")?
            .to_string_lossy()
    );
    let archive_name = meta["archive"]["archiveFileName"]
        .as_str()
        .or_else(|| meta["restoredArchive"]["archiveFileName"].as_str())
        .unwrap_or(&default_name)
        .to_owned();
    let (_, artifacts) = volumes(root, &archive_name).unwrap_or_else(|_| (root.join(&archive_name), vec![]));
    let mount_info = engine::get_mount_info(root);
    let lock_status = super::lock::inspect_project_lock(root, &artifacts);
    let cls = classify_worktree(root, meta, true)?;

    let protected: Vec<PlanFileItem> = cls
        .added
        .iter()
        .chain(cls.modified.iter())
        .cloned()
        .collect();

    let deletable: Vec<PlanFileItem> = match action {
        "reclaim" | "dispose" | "cleanup" => cls.synced.clone(),
        "unpack" | "leftover" => artifacts
            .iter()
            .filter_map(|p| {
                let rel = p.file_name()?.to_string_lossy().into_owned();
                let m = p.metadata().ok()?;
                Some(PlanFileItem {
                    rel_path: rel,
                    size: m.len(),
                    mtime_ms: 0,
                    state: "artifact".to_owned(),
                    reason: Some("归档分卷或索引文件".to_owned()),
                    suspected_rename_to: None,
                })
            })
            .collect(),
        "pack" => cls.added.clone(),
        "append" => cls
            .added
            .iter()
            .chain(cls.modified.iter())
            .chain(cls.synced.iter())
            .cloned()
            .collect(),
        _ => Vec::new(),
    };

    let deletable_bytes: u64 = deletable.iter().map(|i| i.size).sum();
    let protected_bytes: u64 = protected.iter().map(|i| i.size).sum();
    let versions = meta["archive"]["versions"].as_u64().unwrap_or(1);

    Ok(json!({
        "action": action,
        "active": active,
        "archiveFileName": archive_name,
        "versions": versions,
        "mounted": mount_info.is_some(),
        "mountInfo": mount_info,
        "lockStatus": lock_status,
        "catalogOutOfSync": meta["catalogOutOfSync"].as_bool().unwrap_or(false),
        "driftReason": meta["driftReason"].as_str(),
        "hasFolioMeta": meta["hasFolioMeta"].as_bool().unwrap_or(false),
        "folioMigrated": meta["folioMigrated"].as_bool().unwrap_or(false),
        "added": cls.added,
        "modified": cls.modified,
        "synced": cls.synced,
        "vaultOnlyCount": cls.vault_only.len(),
        "removedCandidates": cls.removed_candidates,
        "caseCollisions": cls.case_collisions,
        "deletable": deletable,
        "deletableBytes": deletable_bytes,
        "protected": protected,
        "protectedBytes": protected_bytes,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn classifies_mtime_drift_with_same_sha256_as_synced_and_detects_rename() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join("海报")).unwrap();
        fs::write(root.join("海报/B.txt"), b"unchanged-content").unwrap();
        fs::write(root.join("海报/A_renamed.txt"), b"moved-content").unwrap();
        let sha_b = sha256_file_hex(&root.join("海报/B.txt")).unwrap();
        let sha_a = sha256_file_hex(&root.join("海报/A_renamed.txt")).unwrap();

        let meta = json!({
            "archive": {
                "mode": "archived",
                "archiveFileName": "proj.zpaq",
                "sourceDisposal": "recycle",
                "extractedFiles": [
                    { "relPath": "海报/A.txt", "fingerprint": "13:1000" }
                ]
            },
            "groups": [{
                "files": [
                    { "relPath": "海报/B.txt", "size": 17, "mtimeMs": 1000, "sha256": sha_b },
                    { "relPath": "海报/A.txt", "size": 13, "mtimeMs": 1000, "sha256": sha_a }
                ]
            }]
        });

        let cls = classify_worktree(root, &meta, true).unwrap();
        // B.txt had a completely different mtimeMs (now vs 1000), yet identical sha256 -> synced!
        assert_eq!(cls.synced.len(), 1);
        assert_eq!(cls.synced[0].rel_path, "海报/B.txt");
        assert!(cls.modified.is_empty());
        // A_renamed.txt is added, and A.txt is detected as a removed candidate with rename hint!
        assert_eq!(cls.added.len(), 1);
        assert_eq!(cls.removed_candidates.len(), 1);
        assert_eq!(
            cls.removed_candidates[0].suspected_rename_to.as_deref(),
            Some("海报/A_renamed.txt")
        );
    }

    #[test]
    fn catches_same_size_same_mtime_content_mutation_via_sha256() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::write(root.join("doc.txt"), b"AAAA").unwrap();
        let m = fs::metadata(root.join("doc.txt")).unwrap();
        let mtime = m
            .modified()
            .unwrap()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64;
        // Record has same size (4) and same mtime, but different sha256!
        let meta = json!({
            "archive": { "mode": "archived", "archiveFileName": "p.zpaq" },
            "groups": [{
                "files": [{
                    "relPath": "doc.txt",
                    "size": 4,
                    "mtimeMs": mtime,
                    "sha256": "0000000000000000000000000000000000000000000000000000000000000000"
                }]
            }]
        });

        let cls = classify_worktree(root, &meta, true).unwrap();
        assert_eq!(cls.modified.len(), 1);
        assert!(cls.synced.is_empty());
    }
}

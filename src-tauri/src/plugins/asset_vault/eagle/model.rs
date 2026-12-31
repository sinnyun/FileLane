use super::super::{
    color::{oklab_bucket, srgb_to_oklab},
    db::now_rfc3339,
};
use super::reader::{Item, R};
use crate::core::services::AssetMediaRegistry;
use crate::shared::domain::*;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{collections::BTreeSet, path::Path};

pub(super) fn id(namespace: &str, kind: &str, key: &str) -> String {
    let mut h = Sha256::new();
    h.update(namespace);
    h.update([0]);
    h.update(kind);
    h.update([0]);
    h.update(key);
    format!("eagle-{kind}-{:x}", h.finalize())
}
pub(super) fn strings(v: &Value) -> Vec<String> {
    v.as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .filter(|t| !t.is_empty())
        .map(String::from)
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect()
}
fn date(v: &Value) -> Option<String> {
    chrono::DateTime::<chrono::Utc>::from_timestamp_millis(v.as_i64()?)
        .map(|d| d.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
}
pub(super) fn colors(raw: &Value) -> Vec<AssetDominantColor> {
    raw["palettes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|p| {
            let c = p["color"].as_array()?;
            let [r, g, b] = <[u8; 3]>::try_from(
                c.iter()
                    .map(|n| n.as_u64().and_then(|n| u8::try_from(n).ok()))
                    .collect::<Option<Vec<_>>>()?,
            )
            .ok()?;
            let lab = srgb_to_oklab(r, g, b);
            Some(AssetDominantColor {
                hex: format!("#{r:02X}{g:02X}{b:02X}"),
                lab,
                bucket: oklab_bucket(lab[0], lab[1], lab[2]),
                weight: (p["ratio"].as_f64().unwrap_or(100.0).clamp(0.0, 100.0) / 100.0) as f32,
            })
        })
        .collect()
}
pub(super) fn record(
    source: &str,
    namespace: &str,
    item: &Item,
    actual: Option<&Path>,
    folders: Vec<String>,
    managed: bool,
    media: &AssetMediaRegistry,
) -> R<PublicArchiveEntry> {
    let raw = &item.raw;
    let eid = raw["id"].as_str().ok_or("Eagle ID 缺失")?;
    let ext = raw["ext"].as_str().unwrap_or_default().to_lowercase();
    let meta = actual
        .map(std::fs::metadata)
        .transpose()
        .map_err(super::reader::err)?;
    let width = raw["width"].as_u64().and_then(|v| u32::try_from(v).ok());
    let height = raw["height"].as_u64().and_then(|v| u32::try_from(v).ok());
    let sig = media.provider_signature_for_ext(&ext);
    let modified = meta
        .as_ref()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64);
    let palette = colors(raw);
    Ok(PublicArchiveEntry {
        id: id(namespace, "entry", eid),
        title: raw["name"].as_str().ok_or("Eagle 名称缺失")?.into(),
        kind: PublicArchiveKind::Asset,
        category: String::new(),
        collection: None,
        collection_path: None,
        tags: strings(&raw["tags"]),
        source_path: actual.map(|p| p.to_string_lossy().into_owned()),
        note: raw["annotation"]
            .as_str()
            .or_else(|| raw["note"].as_str())
            .filter(|n| !n.is_empty())
            .map(String::from),
        storage_mode: Some(if managed {
            AssetStorageMode::Managed
        } else {
            AssetStorageMode::Indexed
        }),
        source_id: Some(source.into()),
        folder_ids: Some(folders),
        rating: raw["star"].as_u64().map(|n| n.min(5) as u8),
        source_url: raw["url"]
            .as_str()
            .filter(|s| !s.is_empty())
            .map(String::from),
        dominant_colors: Some(palette),
        template_slots: None,
        template_scanned_at: None,
        palette_colors: None,
        origin_project: None,
        file_meta: Some(PublicArchiveFileMeta {
            ext,
            size_bytes: meta
                .as_ref()
                .map(|m| m.len())
                .or_else(|| raw["size"].as_u64()),
            mtime_ms: modified.or_else(|| raw["mtime"].as_u64()),
            width_px: width,
            height_px: height,
            aspect_ratio: width
                .zip(height)
                .and_then(|(w, h)| (h > 0).then(|| w as f64 / h as f64)),
            duration_ms: raw["duration"].as_f64().map(|s| (s * 1000.0) as u64),
            thumb_state: Some(if actual.is_some() && sig.is_some() {
                AssetThumbState::Pending
            } else {
                AssetThumbState::None
            }),
            thumb_provider_ver: sig,
            ..Default::default()
        }),
        disk_identity: Some(AssetDiskIdentity {
            status: Some(if actual.is_some() || super::reader::bookmark(raw) {
                AssetOnlineStatus::Online
            } else {
                AssetOnlineStatus::Missing
            }),
            ..Default::default()
        }),
        trashed_at: None,
        phash: None,
        annotations: None,
        usage_projects: None,
        extensions: Some(serde_json::Map::from_iter([(
            "eagle".into(),
            json!({"id":eid,"relativePath":item.rel.as_ref().map(|r|r.to_string_lossy().replace('\\',"/")),"metadata":raw,"sidecarConflicts":item.sidecar_conflicts}),
        )])),
        created_at: date(&raw["modificationTime"])
            .or_else(|| date(&raw["btime"]))
            .unwrap_or_else(now_rfc3339),
        updated_at: date(&raw["lastModified"]).unwrap_or_else(now_rfc3339),
    })
}

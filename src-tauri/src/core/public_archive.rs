//! Portable Public Archive storage (with legacy config directory support)
//! and file/template inspection utilities.
//!
//! Lives in `core` so it compiles cleanly in `--no-default-features` zero-plugin
//! builds. When `TraceDrawService` is registered by `tracedraw_bridge`, `.cdr`
//! template slots are scanned opportunistically via that service.

use std::fs;
use std::path::PathBuf;

pub(crate) mod storage;
#[cfg(test)]
mod storage_tests;
use std::sync::Arc;
use std::time::UNIX_EPOCH;
pub use storage::{ImportRequest, import_files, load_store, save_store_checked, set_directory};

#[cfg(test)]
use storage::save_store;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::core::services::{TraceDrawService, TemplateScanService, TemplateScanSelection};
use crate::shared::domain::{
    PublicArchiveFileMeta, PublicArchiveStoreFile, TemplateSlotDescriptor, TemplateSlotKind,
};

pub const PUBLIC_ARCHIVE_FILENAME: &str = "public-archive.json";

/// Inline slot scanner matching `tracedraw_bridge::scripts::SCRIPT_SCAN_TEMPLATE_SLOTS`
/// so `core` stays decoupled from `crate::plugins`.
const SCAN_TEMPLATE_SLOTS_SCRIPT: &str = r#"
(function() {
  const doc = typeof ActiveDocument !== 'undefined' ? ActiveDocument : null;
  if (!doc) return JSON.stringify({ ok: false, error: 'No active document', slots: [] });
  const slots = [];
  const seen = {};
  function addSlot(key, kind, label, pageIndex, layerName, defaultValue) {
    const dedup = kind + ':' + key;
    if (seen[dedup]) return;
    seen[dedup] = true;
    slots.push({
      key: key,
      kind: kind,
      label: label || key,
      pageIndex: pageIndex,
      layerName: layerName || '',
      defaultValue: defaultValue == null ? '' : String(defaultValue)
    });
  }
  function parseName(name, pageIndex, layerName, textContent) {
    if (!name) return;
    const prefix = /^@(text|image|color|stroke|toggle|size|frame):(.+)$/i.exec(String(name).trim());
    if (prefix) {
      addSlot(prefix[2].trim(), prefix[1].toLowerCase(), prefix[2].trim(), pageIndex, layerName, textContent);
      return;
    }
    const re = /\{\{\s*([^}]+?)\s*\}\}/g;
    let m;
    while ((m = re.exec(String(name))) !== null) {
      addSlot(m[1].trim(), 'text', m[1].trim(), pageIndex, layerName, name);
    }
  }
  const pageCount = doc.Pages && doc.Pages.Count ? doc.Pages.Count : 0;
  for (let i = 1; i <= pageCount; i++) {
    const p = doc.Pages.Item(i);
    const layerCount = p.Layers && p.Layers.Count ? p.Layers.Count : 0;
    for (let j = 1; j <= layerCount; j++) {
      const l = p.Layers.Item(j);
      parseName(l.Name, i, l.Name, '');
      const shapeCount = l.Shapes && l.Shapes.Count ? l.Shapes.Count : 0;
      for (let k = 1; k <= shapeCount; k++) {
        const s = l.Shapes.Item(k);
        let txt = '';
        try {
          if (s.Text && s.Text.Story && s.Text.Story.Text) txt = String(s.Text.Story.Text);
        } catch (_) {}
        parseName(s.Name, i, l.Name, txt);
        if (txt) parseName(txt, i, l.Name, txt);
      }
    }
  }
  return JSON.stringify({ ok: true, slots: slots });
})();
"#;

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct SetDirectoryRequest {
    pub directory: String,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct SavePublicArchiveRequest {
    pub expected_updated_at: Option<String>,
    pub store: Option<PublicArchiveStoreFile>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct InspectPublicArchiveFileRequest {
    pub path: String,
    pub scan_template: bool,
    pub template_scanner: Option<TemplateScanSelection>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct PickPublicArchiveFileRequest {
    pub kind: Option<String>,
}

pub fn default_store() -> PublicArchiveStoreFile {
    PublicArchiveStoreFile {
        version: 1,
        storage_dir: None,
        vault_id: None,
        vault_name: None,
        groups: Vec::new(),
        tags: Vec::new(),
        sources: None,
        virtual_folders: None,
        smart_folders: None,
        extensions: None,
        entries: Vec::new(),
        updated_at: String::new(),
    }
}

fn parse_slot_kind(raw: &str) -> TemplateSlotKind {
    match raw.trim().to_ascii_lowercase().as_str() {
        "image" => TemplateSlotKind::Image,
        "color" => TemplateSlotKind::Color,
        "stroke" => TemplateSlotKind::Stroke,
        "toggle" => TemplateSlotKind::Toggle,
        "size" => TemplateSlotKind::Size,
        "frame" => TemplateSlotKind::Frame,
        _ => TemplateSlotKind::Text,
    }
}

pub fn parse_slots_from_script_result(raw: &Value) -> Vec<TemplateSlotDescriptor> {
    // MCP tools/call responses may wrap JSON text inside `content[0].text`.
    let candidate = if let Some(text) = raw
        .get("content")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())
        .and_then(|item| item.get("text"))
        .and_then(Value::as_str)
    {
        serde_json::from_str::<Value>(text).unwrap_or_else(|_| raw.clone())
    } else if let Some(text) = raw.as_str() {
        serde_json::from_str::<Value>(text).unwrap_or_else(|_| raw.clone())
    } else {
        raw.clone()
    };

    let Some(slots) = candidate.get("slots").and_then(Value::as_array) else {
        return Vec::new();
    };
    slots
        .iter()
        .filter_map(|item| {
            let key = item.get("key")?.as_str()?.trim();
            if key.is_empty() {
                return None;
            }
            let kind = parse_slot_kind(item.get("kind").and_then(Value::as_str).unwrap_or("text"));
            let label = item
                .get("label")
                .and_then(Value::as_str)
                .unwrap_or(key)
                .to_string();
            let page_index = item.get("pageIndex").and_then(Value::as_u64).unwrap_or(1) as u32;
            let layer_name = item
                .get("layerName")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string();
            let default_value = item
                .get("defaultValue")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string();
            Some(TemplateSlotDescriptor {
                key: key.to_string(),
                kind,
                label,
                page_index,
                layer_name,
                default_value,
            })
        })
        .collect()
}

fn extract_document_info_json(raw: &Value) -> Value {
    if let Some(text) = raw
        .get("content")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())
        .and_then(|item| item.get("text"))
        .and_then(Value::as_str)
    {
        serde_json::from_str::<Value>(text).unwrap_or_else(|_| raw.clone())
    } else if let Some(text) = raw.as_str() {
        serde_json::from_str::<Value>(text).unwrap_or_else(|_| raw.clone())
    } else {
        raw.clone()
    }
}

fn push_parsed_slots(
    raw_name: &str,
    default_value: &str,
    page_index: u32,
    layer_name: &str,
    seen: &mut std::collections::BTreeSet<String>,
    out: &mut Vec<TemplateSlotDescriptor>,
) {
    let trimmed = raw_name.trim();
    if trimmed.is_empty() {
        return;
    }
    if let Some((prefix, rest)) = trimmed.split_once(':')
        && let Some(kind_raw) = prefix.strip_prefix('@')
    {
        let key = rest.trim();
        let kind_lower = kind_raw.trim().to_ascii_lowercase();
        if !key.is_empty()
            && matches!(
                kind_lower.as_str(),
                "text" | "image" | "color" | "stroke" | "toggle" | "size" | "frame"
            )
        {
            let dedup = format!("{kind_lower}:{key}");
            if seen.insert(dedup) {
                out.push(TemplateSlotDescriptor {
                    key: key.to_string(),
                    kind: parse_slot_kind(&kind_lower),
                    label: key.to_string(),
                    page_index,
                    layer_name: layer_name.to_string(),
                    default_value: default_value.to_string(),
                });
            }
            return;
        }
    }
    let mut cursor = trimmed;
    while let Some(start) = cursor.find("{{") {
        let after = &cursor[start + 2..];
        let Some(end) = after.find("}}") else {
            break;
        };
        let key = after[..end].trim();
        if !key.is_empty() && seen.insert(format!("text:{key}")) {
            out.push(TemplateSlotDescriptor {
                key: key.to_string(),
                kind: TemplateSlotKind::Text,
                label: key.to_string(),
                page_index,
                layer_name: layer_name.to_string(),
                default_value: default_value.to_string(),
            });
        }
        cursor = &after[end + 2..];
    }
}

pub fn parse_slots_from_document_info(raw: &Value) -> Vec<TemplateSlotDescriptor> {
    let doc = extract_document_info_json(raw);
    let Some(pages) = doc.get("pages").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut seen = std::collections::BTreeSet::new();
    let mut out = Vec::new();
    for (p_idx, page) in pages.iter().enumerate() {
        let page_index = (p_idx + 1) as u32;
        let Some(layers) = page.get("layers").and_then(Value::as_array) else {
            continue;
        };
        for layer in layers {
            let layer_name = layer
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or_default();
            push_parsed_slots(layer_name, "", page_index, layer_name, &mut seen, &mut out);
            let Some(objects) = layer.get("objects").and_then(Value::as_array) else {
                continue;
            };
            for obj in objects {
                let obj_name = obj.get("name").and_then(Value::as_str).unwrap_or_default();
                let obj_text = obj.get("text").and_then(Value::as_str).unwrap_or_default();
                push_parsed_slots(
                    obj_name, obj_text, page_index, layer_name, &mut seen, &mut out,
                );
                if !obj_text.is_empty() {
                    push_parsed_slots(
                        obj_text, obj_text, page_index, layer_name, &mut seen, &mut out,
                    );
                }
            }
        }
    }
    out
}

pub async fn inspect_file(
    raw_path: &str,
    scan_template: bool,
    tracedraw: Option<Arc<TraceDrawService>>,
) -> Value {
    inspect_file_with_scanner(raw_path, scan_template, tracedraw, None, None).await
}

/// The same read-only archive/Studio slot result regardless of implementation.
/// A selected active scanner is used once; a failed worker is never re-run via
/// the built-in parser, and a warning never replaces existing saved slots.
pub async fn inspect_file_with_scanner(
    raw_path: &str,
    scan_template: bool,
    tracedraw: Option<Arc<TraceDrawService>>,
    scanner: Option<Arc<TemplateScanService>>,
    selection: Option<TemplateScanSelection>,
) -> Value {
    let path = PathBuf::from(raw_path.trim());
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();

    let Ok(meta) = fs::metadata(&path) else {
        return json!({
            "path": raw_path,
            "exists": false,
        });
    };

    if !meta.is_file() {
        return json!({ "path": raw_path, "exists": false });
    }
    let mtime_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .and_then(|d| u64::try_from(d.as_millis()).ok());

    let mut file_meta = PublicArchiveFileMeta {
        ext: ext.clone(),
        is_directory: None,
        size_bytes: Some(meta.len()),
        mtime_ms,
        width_mm: None,
        height_mm: None,
        page_count: None,
        ..Default::default()
    };

    let mut template_slots: Option<Vec<TemplateSlotDescriptor>> = None;
    let mut scan_warning: Option<String> = None;

    if scan_template && ext == "tdraw" {
        let selected = selection.is_some();
        let result = match (scanner, selection) {
            (Some(scanner), Some(selection)) => scanner.0.scan(selection, path.clone()).await,
            _ => Ok(None),
        };
        match result {
            Ok(Some(slots)) => template_slots = Some(slots),
            Err(err) => scan_warning = Some(format!("外置模板扫描失败：{err}。可选择内置扫描器后重试。")),
            Ok(None) => {
                if selected {
                    scan_warning = Some("所选外置扫描器未启用或不可用，已使用内置扫描器。".into());
                }
                match tokio::task::spawn_blocking(move || super::tdraw::scan(&path)).await {
                    Ok(Ok(slots)) => template_slots = Some(slots),
                    Ok(Err(err)) => scan_warning = Some(err),
                    Err(err) => scan_warning = Some(err.to_string()),
                }
            }
        }
    }
    if scan_template && ext == "cdr" {
        if let Some(service) = tracedraw {
            match service
                .0
                .call_tool("open", json!({ "path": raw_path }))
                .await
            {
                Ok(_) => match service.0.call_tool("document_info", json!({})).await {
                    Ok(raw) => {
                        let doc = extract_document_info_json(&raw);
                        if let Some(pages) = doc.get("pages").and_then(Value::as_array) {
                            file_meta.page_count = Some(pages.len() as u32);
                            if let Some(size) = pages.first().and_then(|p| p.get("size_mm")) {
                                file_meta.width_mm = size.get("width").and_then(Value::as_f64);
                                file_meta.height_mm = size.get("height").and_then(Value::as_f64);
                            }
                        }
                        let mut slots = parse_slots_from_document_info(&raw);
                        if slots.is_empty()
                            && let Ok(script_raw) = service
                                .0
                                .run_script(Some(raw_path), SCAN_TEMPLATE_SLOTS_SCRIPT, json!({}))
                                .await
                        {
                            slots = parse_slots_from_script_result(&script_raw);
                        }
                        template_slots = Some(slots);
                    }
                    Err(err) => {
                        scan_warning = Some(format!("读取 .cdr 模板信息失败：{err}"));
                    }
                },
                Err(err) => {
                    scan_warning = Some(format!("打开 .cdr 模板失败：{err}"));
                }
            }
        } else {
            scan_warning =
                Some("尚未启用或安装 TraceDraw 桥接插件，无法自动扫描 .cdr 模板图层".to_string());
        }
    }

    json!({
        "path": raw_path,
        "exists": true,
        "fileMeta": file_meta,
        "templateSlots": template_slots,
        "scanWarning": scan_warning,
    })
}

pub fn pick_file(kind: Option<&str>) -> Value {
    let dialog = match kind {
        Some("extensioninput") => rfd::FileDialog::new().set_title("选择扩展任务输入文件"),
        Some("extensionzip") => rfd::FileDialog::new().set_title("选择本地 FileLane 扩展包").add_filter("FileLane 扩展包", &["zip"]),
        Some("eaglepack") => rfd::FileDialog::new().set_title("选择 Eagle 素材包").add_filter("Eagle 素材包", &["eaglepack"]),
        Some("template") => rfd::FileDialog::new()
            .set_title("选择 CDR 或 TraceDraw 模板文件")
            .add_filter("CDR / TraceDraw 模板", &["cdr", "tdraw"]),
        _ => rfd::FileDialog::new().set_title("选择资产库素材文件"),
    };
    match dialog.pick_file() {
        Some(path) => json!({
            "cancelled": false,
            "path": path.to_string_lossy().to_string(),
        }),
        None => json!({
            "cancelled": true,
            "path": Value::Null,
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared::domain::{PublicArchiveEntry, PublicArchiveKind};

    #[test]
    fn loads_default_store_and_round_trips_atomically() {
        let dir = tempfile::tempdir().unwrap();
        let (path, empty) = load_store(dir.path()).unwrap();
        assert_eq!(path, dir.path().join(PUBLIC_ARCHIVE_FILENAME));
        assert_eq!(empty.version, 1);
        assert!(empty.entries.is_empty());

        let store = PublicArchiveStoreFile {
            version: 1,
            storage_dir: None,
            vault_id: None,
            vault_name: None,
            groups: Vec::new(),
            tags: Vec::new(),
            sources: None,
            virtual_folders: None,
            smart_folders: None,
            extensions: None,
            entries: vec![PublicArchiveEntry {
                id: "pub-1".into(),
                collection: None,
                collection_path: None,
                kind: PublicArchiveKind::Template,
                title: "门头母版".into(),
                category: "展陈".into(),
                tags: vec!["A3".into(), "门头".into()],
                source_path: Some("D:/Templates/arch.cdr".into()),
                note: Some("常用母版".into()),
                file_meta: Some(PublicArchiveFileMeta {
                    ext: "cdr".into(),
                    is_directory: None,
                    size_bytes: Some(4096),
                    mtime_ms: None,
                    width_mm: Some(297.0),
                    height_mm: Some(210.0),
                    page_count: Some(1),
                    ..Default::default()
                }),
                template_slots: Some(vec![TemplateSlotDescriptor {
                    key: "主标题".into(),
                    kind: TemplateSlotKind::Text,
                    label: "主标题".into(),
                    page_index: 1,
                    layer_name: "@text:主标题".into(),
                    default_value: "标题".into(),
                }]),
                template_scanned_at: Some("2026-12-30".into()),
                palette_colors: None,
                origin_project: Some("Demo".into()),
                storage_mode: None,
                source_id: None,
                folder_ids: None,
                rating: None,
                source_url: None,
                dominant_colors: None,
                disk_identity: None,
                trashed_at: None,
                phash: None,
                annotations: None,
                usage_projects: None,
                extensions: None,
                created_at: "2026-12-30".into(),
                updated_at: "2026-12-30".into(),
            }],
            updated_at: "2026-12-30".into(),
        };

        save_store(dir.path(), &store).unwrap();
        let (_, loaded) = load_store(dir.path()).unwrap();
        assert_eq!(loaded, store);
    }

    #[test]
    fn folder_keeps_copies_and_labels_after_move_and_switch() {
        let root = tempfile::tempdir().unwrap();
        let config = root.path().join("config");
        let dir = root.path().join("archive");
        fs::create_dir(&dir).unwrap();
        let (_, mut store) = set_directory(&config, dir.to_str().unwrap()).unwrap();
        store.groups = vec!["客户".into(), "空分组".into()];
        store.tags = vec!["常用".into()];
        for id in ["a", "b"] {
            let source = root.path().join(id);
            fs::create_dir(&source).unwrap();
            let logo = source.join("logo.png");
            fs::write(&logo, id).unwrap();
            store.entries.push(
                serde_json::from_value(json!({
                    "id": id, "kind": "asset", "title": "Logo", "category": "客户",
                    "tags": ["常用"], "sourcePath": logo, "createdAt": "1", "updatedAt": "1"
                }))
                .unwrap(),
            );
        }
        let (index, saved) = save_store(&config, &store).unwrap();
        let portable = fs::read_to_string(index).unwrap();
        assert!(!portable.contains("archive"));
        assert_eq!(saved, load_store(&config).unwrap().1);
        assert_eq!(saved, save_store(&config, &saved).unwrap().1);
        for entry in &store.entries {
            let source = entry.source_path.as_ref().unwrap();
            assert_eq!(fs::read_to_string(source).unwrap(), entry.id);
            fs::remove_file(source).unwrap();
        }
        let moved = root.path().join("moved");
        fs::rename(&dir, &moved).unwrap();
        assert!(load_store(&config).is_err());
        assert!(save_store(&config, &saved).is_err());
        let (_, reopened) = set_directory(&config, moved.to_str().unwrap()).unwrap();
        assert_eq!(reopened.groups, store.groups);
        assert_eq!(reopened.tags, store.tags);
        for entry in &reopened.entries {
            let file = PathBuf::from(entry.source_path.as_ref().unwrap());
            assert!(file.starts_with(&moved));
            assert_eq!(fs::read_to_string(file).unwrap(), entry.id);
        }
        fs::create_dir(&dir).unwrap();
        let (_, copied) = set_directory(&config, dir.to_str().unwrap()).unwrap();
        assert!(
            copied
                .entries
                .iter()
                .all(|e| PathBuf::from(e.source_path.as_ref().unwrap()).starts_with(&dir))
        );
        assert!(save_store(&config, &reopened).is_err());
        assert_eq!(
            reopened,
            set_directory(&config, moved.to_str().unwrap()).unwrap().1
        );
    }

    #[test]
    fn failed_import_and_invalid_indexes_never_replace_active_archive() {
        let config = tempfile::tempdir().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let (_, original) = set_directory(config.path(), dir.path().to_str().unwrap()).unwrap();
        let mut store = original.clone();
        let ok = config.path().join("asset.png");
        fs::write(&ok, "logo").unwrap();
        for (i, src) in [ok, config.path().join("missing.png")].into_iter().enumerate() {
            store.entries.push(
                serde_json::from_value(json!({
                    "id": i.to_string(), "kind": "asset", "title": "Logo",
                    "sourcePath": src, "createdAt": "1", "updatedAt": "1"
                }))
                .unwrap(),
            );
        }
        assert!(save_store(config.path(), &store).is_err());
        assert_eq!(fs::read_dir(dir.path().join("files")).unwrap().count(), 0);
        let path = other.path().join(PUBLIC_ARCHIVE_FILENAME);
        fs::write(&path, "bad json").unwrap();
        assert!(set_directory(config.path(), other.path().to_str().unwrap()).is_err());
        store.entries[0].source_path = Some("files/../escape".into());
        fs::write(&path, serde_json::to_vec(&store).unwrap()).unwrap();
        assert!(set_directory(config.path(), other.path().to_str().unwrap()).is_err());
        assert_eq!(original, load_store(config.path()).unwrap().1);
    }

    #[test]
    fn imports_hotel_with_nested_assets_twice_and_keeps_relative_links() {
        let config = tempfile::tempdir().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let source = tempfile::tempdir().unwrap();
        let hotel = source.path().join("海景酒店");
        fs::create_dir_all(hotel.join("会场/照片")).unwrap();
        fs::write(hotel.join("会场/照片/a.jpg"), "photo").unwrap();
        fs::write(hotel.join("会场/平面图.pdf"), "plan").unwrap();
        fs::write(hotel.join("会场/会场.blend"), "3D").unwrap();
        set_directory(config.path(), dir.path().to_str().unwrap()).unwrap();
        let request = |path: PathBuf, id: &str| ImportRequest {
            directory: dir.path().to_string_lossy().into_owned(),
            paths: Some(vec![path]),
            batch_id: id.into(),
            timestamp: "2030".into(),
            group: "活动".into(),
            tags: vec!["场地".into()],
        };
        for id in ["one", "two"] {
            let result = import_files(config.path(), request(hotel.clone(), id)).unwrap();
            assert_eq!(result["count"], 3);
        }
        assert!(import_files(config.path(), request(dir.path().to_path_buf(), "three")).is_err());
        let other = tempfile::tempdir().unwrap();
        let (_, saved) = set_directory(config.path(), other.path().to_str().unwrap()).unwrap();
        assert_eq!(saved.entries.len(), 6);
        let mut malformed = saved.clone();
        malformed.entries[0].collection_path = Some("../other/plan.pdf".into());
        assert!(save_store(config.path(), &malformed).is_err());
        assert_eq!(load_store(config.path()).unwrap().1, saved);
        for name in ["海景酒店", "海景酒店 (2)"] {
            let entry = saved
                .entries
                .iter()
                .find(|e| {
                    e.collection.as_deref() == Some(name)
                        && e.collection_path.as_deref() == Some("会场/会场.blend")
                })
                .unwrap();
            let file = PathBuf::from(entry.source_path.as_ref().unwrap());
            assert_eq!(
                fs::read_to_string(file.parent().unwrap().join("照片/a.jpg")).unwrap(),
                "photo"
            );
            assert_eq!(entry.tags, ["场地"]);
        }
    }

    #[test]
    fn parses_mcp_wrapped_slot_results() {
        let wrapped = json!({
            "content": [
                {
                    "type": "text",
                    "text": "{\"ok\":true,\"slots\":[{\"key\":\"Logo\",\"kind\":\"image\",\"label\":\"客户Logo\",\"pageIndex\":1,\"layerName\":\"@image:Logo\",\"defaultValue\":\"\"}]}"
                }
            ]
        });
        let parsed = parse_slots_from_script_result(&wrapped);
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].key, "Logo");
        assert_eq!(parsed[0].kind, TemplateSlotKind::Image);
    }

    #[tokio::test]
    async fn inspect_file_reads_metadata_and_warns_without_tracedraw() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("demo.cdr");
        fs::write(&file, b"CDR-TEST").unwrap();

        let result = inspect_file(&file.to_string_lossy(), true, None).await;
        assert_eq!(result["exists"], true);
        assert_eq!(result["fileMeta"]["ext"], "cdr");
        assert_eq!(result["fileMeta"]["sizeBytes"], 8);
        assert!(result["scanWarning"].as_str().is_some());
    }
}

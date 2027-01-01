//! Read-only Eagle sources and managed package imports. IDs never contain a file-system path.
mod model;
mod reader;
mod store;
#[cfg(test)]
mod tests;

use super::{db::VaultDb, session::VaultManager};
use crate::core::{BridgeRegistry, EventBus, services::AssetMediaRegistry};
use crate::shared::{
    domain::AssetSourceKind,
    protocol::{AssetVaultEntriesChangedPayload, commands, events},
};
use reader::{R, err};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

// Prevent concurrent first attachment / double imports. Other readers do not take this mutex.
static EAGLE_WRITER: Mutex<()> = Mutex::new(());
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Mode {
    Pack,
    Index,
    Relink,
    Rescan,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct EagleRequest {
    pub vault_id: String,
    pub path: String,
    pub folder_id: Option<String>,
    pub source_id: Option<String>,
}
#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct EagleReport {
    pub source_id: Option<String>,
    pub imported: usize,
    pub existing: usize,
    pub missing: usize,
    pub folders: usize,
}
pub(super) fn register(
    bridge: &BridgeRegistry,
    manager: &Arc<VaultManager>,
    media: &Arc<AssetMediaRegistry>,
    events: &Arc<EventBus>,
    disposers: &mut Vec<Box<dyn FnOnce() + Send>>,
) {
    for (cmd, mode) in [
        (commands::ASSET_VAULT_IMPORT_EAGLE_PACK, Mode::Pack),
        (commands::ASSET_VAULT_INDEX_EAGLE_LIBRARY, Mode::Index),
        (commands::ASSET_VAULT_RELINK_EAGLE_LIBRARY, Mode::Relink),
    ] {
        let manager = manager.clone();
        let media = media.clone();
        let events = events.clone();
        disposers.push(Box::new(bridge.register_typed(
            cmd,
            move |req: EagleRequest| {
                let mgr = manager.clone();
                let media = media.clone();
                let events = events.clone();
                async move {
                    let db = mgr.require_active_db()?;
                    let vault_id = db.vault_id.clone();
                    let report = tokio::task::spawn_blocking(move || apply(&db, &media, mode, req))
                        .await
                        .map_err(err)??;
                    events.emit(
                        events::ASSET_VAULT_ENTRIES_CHANGED,
                        &AssetVaultEntriesChangedPayload {
                            vault_id,
                            reason: "import".into(),
                            ids: None,
                        },
                    );
                    Ok(report)
                }
            },
        )));
    }
}
pub(super) fn is_eagle_path(path: &Path) -> bool {
    path.extension().and_then(|s| s.to_str()).is_some_and(|s| {
        s.eq_ignore_ascii_case("eaglepack") || s.eq_ignore_ascii_case("library") && path.is_dir()
    })
}
fn path_key(p: &Path) -> String {
    #[cfg(windows)]
    {
        p.to_string_lossy()
            .trim_start_matches(r"\\?\")
            .replace('/', "\\")
            .trim_end_matches('\\')
            .to_lowercase()
    }
    #[cfg(not(windows))]
    {
        p.to_string_lossy().into_owned()
    }
}
fn original_root(path: &Path) -> R<PathBuf> {
    if !path.is_absolute() {
        return Err("必须选择本机绝对路径".into());
    }
    reader::checked(path)?;
    let real = path.canonicalize().map_err(err)?;
    #[cfg(windows)]
    {
        let text = real.to_string_lossy();
        if let Some(t) = text.strip_prefix(r"\\?\UNC\") {
            return Ok(PathBuf::from(format!(r"\\{t}")));
        }
        if let Some(t) = text.strip_prefix(r"\\?\") {
            return Ok(PathBuf::from(t));
        }
    }
    Ok(real)
}
fn library_identity(header: &Value) -> Option<&str> {
    ["libraryId", "uuid", "id"]
        .into_iter()
        .find_map(|k| header[k].as_str().filter(|s| !s.is_empty()))
}
fn same_library(prior: &Value, header: &Value, anchors: &serde_json::Map<String, Value>) -> bool {
    if let Some(old) = library_identity(&prior["header"]) {
        return library_identity(header) == Some(old);
    }
    // Some Eagle libraries have no persistent library UUID. Require every previous item identity
    // to match before rewriting paths. Empty or ambiguous identities fail closed.
    let Some(old) = prior["anchors"].as_object() else {
        return false;
    };
    !old.is_empty() && old.iter().all(|(id, mark)| anchors.get(id) == Some(mark))
}
fn pack_root(root: &Path) -> R<(PathBuf, bool)> {
    fn is_root(p: &Path) -> Option<bool> {
        if p.join("pack.json").is_file() {
            Some(true)
        } else if p.join("metadata.json").is_file() && p.join("images").is_dir() {
            Some(false)
        } else {
            None
        }
    }
    let mut roots = vec![];
    if let Some(b) = is_root(root) {
        roots.push((root.to_owned(), b))
    }
    for e in fs::read_dir(root).map_err(err)? {
        let e = e.map_err(err)?;
        if e.file_type().map_err(err)?.is_dir()
            && let Some(b) = is_root(&e.path())
        {
            roots.push((e.path(), b))
        }
    }
    if roots.len() != 1 {
        return Err("包内未找到唯一的 Eagle 资源根目录".into());
    }
    Ok(roots.remove(0))
}
pub(super) fn apply(
    db: &VaultDb,
    media: &AssetMediaRegistry,
    mode: Mode,
    req: EagleRequest,
) -> R<EagleReport> {
    let _lock = EAGLE_WRITER.lock().map_err(err)?;
    if req.vault_id != db.vault_id {
        return Err("资产库已经切换，请重新选择".into());
    }
    if mode == Mode::Rescan
        && !req
            .source_id
            .as_deref()
            .is_some_and(|id| db.indexed_source_exists(id).unwrap_or(false))
    {
        return Err("Eagle 索引来源已移除".into());
    }
    let src = original_root(Path::new(&req.path))?;
    let home = original_root(&db.vault_dir)?;
    if src.starts_with(&home) || home.starts_with(&src) {
        return Err("不能将资产库自身或其父目录作为 Eagle 来源".into());
    }
    let pack = mode == Mode::Pack;
    let tmp = if pack {
        Some(reader::unpack(&src)?)
    } else {
        None
    };
    let (root, pack_layout) = if let Some(t) = &tmp {
        pack_root(t.path())?
    } else {
        (src.clone(), false)
    };
    let inv = reader::read(&root, pack_layout)?;
    let anchors = serde_json::Map::from_iter(inv.items.iter().map(|i| {
        let raw = &i.raw;
        (
            raw["id"].as_str().unwrap().to_owned(),
            raw.get("btime").cloned().unwrap_or(Value::Null),
        )
    }));
    let sources = db.list_sources()?;
    let same = sources.iter().find(|s| {
        s.kind == AssetSourceKind::EagleLibrary
            && s.root_path
                .as_deref()
                .is_some_and(|p| path_key(Path::new(p)) == path_key(&src))
    });
    if mode == Mode::Rescan
        && !same.is_some_and(|s| Some(s.id.as_str()) == req.source_id.as_deref())
    {
        return Err("Eagle 索引来源已移除或位置已改变".into());
    }
    let source_id = if pack {
        None
    } else if mode == Mode::Relink {
        let old = req
            .source_id
            .as_deref()
            .and_then(|id| {
                sources
                    .iter()
                    .find(|s| s.kind == AssetSourceKind::EagleLibrary && s.id == id)
            })
            .ok_or("无效的 Eagle 索引来源")?;
        if same.is_some_and(|s| s.id != old.id) {
            return Err("该位置已被另一 Eagle 来源使用".into());
        }
        let prior = db
            .get_meta::<Value>(&format!("eagle.source.{}", old.id))?
            .ok_or("缺少来源身份信息，不能安全地重定位")?;
        if !same_library(&prior, &inv.header, &anchors) {
            return Err("所选 Eagle 资源库与原库身份不匹配；未更改任何索引路径".into());
        }
        Some(old.id.clone())
    } else if let Some(s) = same {
        let prior = db
            .get_meta::<Value>(&format!("eagle.source.{}", s.id))?
            .ok_or("缺少原来源身份，无法安全刷新")?;
        let previous = prior["anchors"].as_object().ok_or("原来源标记无效")?;
        let compatible = if let Some(old) = library_identity(&prior["header"]) {
            library_identity(&inv.header) == Some(old)
        } else {
            previous.is_empty() || previous.iter().any(|(id, v)| anchors.get(id) == Some(v))
        };
        if !compatible {
            return Err("原位置的 Eagle 资源库身份已经改变，未替换已有索引".into());
        }
        Some(s.id.clone())
    } else {
        for s in sources
            .iter()
            .filter(|s| s.kind == AssetSourceKind::EagleLibrary)
        {
            if let Some(prior) = db.get_meta::<Value>(&format!("eagle.source.{}", s.id))?
                && same_library(&prior, &inv.header, &anchors)
            {
                return Err(format!(
                    "已索引此 Eagle 库，请使用来源「{}」的重新定位功能",
                    s.name
                ));
            }
        }
        Some(format!("eagle-src-{}", uuid::Uuid::new_v4().simple()))
    };
    let namespace = if let Some(id) = &source_id {
        id.clone()
    } else {
        let mut hasher = Sha256::new();
        std::io::copy(&mut fs::File::open(&src).map_err(err)?, &mut hasher).map_err(err)?;
        format!("eaglepack-{:x}", hasher.finalize())
    };
    let key = format!("eagle.source.{namespace}");
    let prior: Option<Value> = db.get_meta(&key)?;
    let target = if pack {
        req.folder_id
    } else {
        req.folder_id.or_else(|| {
            prior
                .as_ref()
                .and_then(|p| p["folderId"].as_str().map(String::from))
        })
    };
    let mut header = inv.header.clone();
    if pack_layout {
        header.as_object_mut().unwrap().remove("images");
    }
    let folder_state =
        serde_json::Map::from_iter(inv.folders.iter().map(|(id, name, parent, order)| {
            (
                id.clone(),
                json!({"name":name,"parent":parent,"order":order}),
            )
        }));
    let descriptor =
        json!({"header":header,"anchors":anchors,"folderId":target,"folderState":folder_state});
    let existing = source_id
        .as_ref()
        .is_some_and(|id| sources.iter().any(|s| &s.id == id));
    store::save(
        db,
        media,
        &inv,
        &src,
        &namespace,
        source_id,
        target.as_deref(),
        &key,
        &descriptor,
        existing,
    )
}

/// Drop imported Eagle folder definitions only when still unmodified and unreferenced;
/// user-added children, cross-source memberships and custom folder settings are preserved.
pub(super) fn remove_index_metadata(tx: &rusqlite::Transaction, source_id: &str) -> R<()> {
    use rusqlite::{OptionalExtension, params};
    let key = format!("eagle.source.{source_id}");
    let prior: Option<String> = tx
        .query_row(
            "SELECT value_json FROM vault_meta WHERE key=?",
            [&key],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?;
    if let Some(prior) = prior.and_then(|s| serde_json::from_str::<Value>(&s).ok())
        && let Some(folders) = prior["folderState"].as_object()
    {
        // Only these IDs were created by this Eagle source. Keep manually relocated or
        // renamed definitions, even if empty. Descendants protect their existing parent.
        let mut candidates = Vec::new();
        for (fid, old) in folders {
            let id = model::id(source_id, "folder", fid);
            let parent = old["parent"]
                .as_str()
                .map(|p| model::id(source_id, "folder", p))
                .or_else(|| prior["folderId"].as_str().map(String::from));
            candidates.push((
                id,
                old["name"].as_str().unwrap_or_default(),
                parent,
                old["order"].as_i64().unwrap_or_default(),
            ));
        }
        loop {
            let mut removed = 0;
            for (id, name, parent, order) in &candidates {
                removed+=tx.execute("DELETE FROM virtual_folders WHERE id=?1 AND name=?2 AND parent_id IS ?3 AND sort_order=?4
                    AND color IS NULL AND icon IS NULL AND (auto_tags_json IS NULL OR auto_tags_json='[]')
                    AND NOT EXISTS(SELECT 1 FROM entry_folders WHERE folder_id=?1)
                    AND NOT EXISTS(SELECT 1 FROM virtual_folders f WHERE f.parent_id=?1)
                    AND NOT EXISTS(SELECT 1 FROM smart_folders WHERE instr(filter_json,?1)>0)",params![id,name,parent,order]).map_err(err)?;
            }
            if removed == 0 {
                break;
            }
        }
    }
    tx.execute("DELETE FROM vault_meta WHERE key=?", [key])
        .map_err(err)?;
    Ok(())
}

//! Unified Asset Vault backend Cordis plugin (`asset_vault`).
//!
//! Provides SQLite (WAL + FTS5) multi-vault management, indexed + managed copy
//! storage, dual-pool SIMD WebP thumbnails served over `thumb://`, OKLab color
//! search, virtual/smart folders, and 4-level anti-broken-link self-healing.

pub mod ai;
pub mod color;
pub mod db;
mod db_extras;
mod eagle;
pub mod healing;
pub mod pipeline;
pub mod session;
pub mod thumbs;

#[cfg(test)]
mod tests;

use std::borrow::Cow;
use std::convert::Infallible;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use cordis::{Context, FiberHandle, InjectSpec, Plugin, PreparedPlugin, Service};

use crate::core::bridge::BoxFuture;
use crate::core::services::{
    AssetMediaRegistry, AssetThumbResolver, AssetThumbResolverService, PublicArchiveVaultBridge,
    PublicArchiveVaultBridgeService,
};
use crate::core::{BridgeRegistry, EventBus, HostPaths};
use crate::shared::domain::{AssetSourceKind, AssetSourceRoot, AssetStorageMode, PublicArchiveStoreFile};
use crate::shared::protocol::{
    AssetBatchMutation, AssetVaultAddSourceRequest, AssetVaultCreateOrOpenRequest,
    AssetVaultDeleteFilesRequest, AssetVaultEntriesChangedPayload, AssetVaultFetchWindowRequest,
    AssetVaultFetchWindowResponse, AssetVaultIdRequest, AssetVaultImportManagedRequest,
    AssetVaultQueryLayoutRequest, AssetVaultRelinkRequest, AssetVaultRemoveSourceRequest,
    AssetVaultRescanSourceRequest, AssetAiConfig, AssetAiControlRequest,
    AssetAiGetEntryRequest, AssetAiRollbackRequest, AssetAiStartIndexRequest,
    BatchRenameRequest, ImportClipboardImageRequest,
    ManageFoldersRequest, ManageSmartFoldersRequest, ManageTagGroupsRequest,
    MergeDuplicatesRequest, commands, events,
};

use self::healing::{get_volume_serial, health_check_and_relink};
use self::pipeline::scan_indexed_source;
use self::session::VaultManager;
use self::thumbs::ThumbEngine;

struct VaultThumbResolver {
    manager: Arc<VaultManager>,
    thumbs: Arc<ThumbEngine>,
}

impl AssetThumbResolver for VaultThumbResolver {
    fn resolve_thumb_webp(
        &self,
        vault_id: &str,
        entry_id: &str,
        width: u32,
    ) -> BoxFuture<Result<Vec<u8>, String>> {
        let manager = Arc::clone(&self.manager);
        let thumbs = Arc::clone(&self.thumbs);
        let vault_id = vault_id.to_string();
        let entry_id = entry_id.to_string();
        Box::pin(async move {
            let db = manager
                .active_db()
                .filter(|d| d.vault_id == vault_id)
                .ok_or_else(|| "资产库未激活或不存在".to_string())?;
            thumbs.get_or_generate(db, &entry_id, width).await
        })
    }
}

struct LegacyArchiveBridge {
    manager: Arc<VaultManager>,
}

impl PublicArchiveVaultBridge for LegacyArchiveBridge {
    fn load_store(&self) -> Result<(PathBuf, PublicArchiveStoreFile), String> {
        if let Some(db) = self.manager.active_db() {
            let store = db.export_managed_store()?;
            return Ok((db.vault_dir.join("vault.db"), store));
        }
        crate::core::public_archive::load_store(&self.manager.config_dir)
    }

    fn save_store_checked(
        &self,
        store: &PublicArchiveStoreFile,
        expected: Option<&str>,
    ) -> Result<(PathBuf, PublicArchiveStoreFile), String> {
        if let Some(db) = self.manager.active_db() {
            let saved = db.sync_managed_store(store, &self.manager.media)?;
            self.manager.events.emit(
                events::ASSET_VAULT_ENTRIES_CHANGED,
                &AssetVaultEntriesChangedPayload {
                    vault_id: db.vault_id.clone(),
                    reason: "mutate".into(),
                    ids: None,
                },
            );
            return Ok((db.vault_dir.join("vault.db"), saved));
        }
        crate::core::public_archive::save_store_checked(&self.manager.config_dir, store, expected)
    }

    fn set_directory(&self, directory: &str) -> Result<(PathBuf, PublicArchiveStoreFile), String> {
        self.manager.create_or_open(directory, None)?;
        let db = self.manager.require_active_db()?;
        let store = db.export_managed_store()?;
        Ok((db.vault_dir.join("vault.db"), store))
    }

    fn import_files(
        &self,
        req: crate::core::public_archive::ImportRequest,
    ) -> Result<serde_json::Value, String> {
        let Some(db) = self.manager.active_db() else {
            return crate::core::public_archive::import_files(&self.manager.config_dir, req);
        };
        let entries = db.import_copies(req, &[], &self.manager.media)?;
        let res = serde_json::json!({"count": entries.len(), "store": db.export_managed_store()?});
        self.manager.events.emit(
            events::ASSET_VAULT_ENTRIES_CHANGED,
            &AssetVaultEntriesChangedPayload {
                vault_id: db.vault_id.clone(),
                reason: "import".into(),
                ids: None,
            },
        );
        Ok(res)
    }
}

#[derive(Default)]
pub struct AssetVaultPlugin;

impl Plugin for AssetVaultPlugin {
    type Config = ();
    type Input = ();
    type PrepareError = Infallible;
    type ApplyError = std::io::Error;

    fn name(&self) -> Cow<'_, str> {
        Cow::Borrowed("asset_vault")
    }

    fn inject(&self) -> InjectSpec {
        InjectSpec::none()
            .require(BridgeRegistry::NAME)
            .require(EventBus::NAME)
            .require(HostPaths::NAME)
            .require(AssetMediaRegistry::NAME)
    }

    fn prepare(&self, _config: Self::Config) -> Result<Self::Input, Self::PrepareError> {
        Ok(())
    }

    async fn apply(&self, ctx: Context, _input: &Self::Input) -> Result<(), Self::ApplyError> {
        let bridge = ctx
            .try_service::<BridgeRegistry>()
            .map_err(|e| std::io::Error::other(format!("BridgeRegistry unavailable: {e}")))?;
        let events = ctx
            .try_service::<EventBus>()
            .map_err(|e| std::io::Error::other(format!("EventBus unavailable: {e}")))?;
        let paths = ctx
            .try_service::<HostPaths>()
            .map_err(|e| std::io::Error::other(format!("HostPaths unavailable: {e}")))?;
        let media = ctx
            .try_service::<AssetMediaRegistry>()
            .map_err(|e| std::io::Error::other(format!("AssetMediaRegistry unavailable: {e}")))?;

        let manager = Arc::new(VaultManager::new(
            paths.config_dir.clone(),
            Arc::clone(&media),
            Arc::clone(&events),
        ));
        let thumbs = Arc::new(ThumbEngine::new(Arc::clone(&media)));
        let ai_manager = Arc::new(ai::AiIndexManager::new(
            paths.config_dir.clone(),
            Arc::clone(&manager),
            Arc::clone(&thumbs),
            Arc::clone(&events),
        ));

        let scheduler = ai_manager.schedule();
        // Provide thumb:// resolver & legacy public-archive bridge on Cordis context
        let _ = ctx.provide(Arc::new(AssetThumbResolverService(Arc::new(
            VaultThumbResolver {
                manager: Arc::clone(&manager),
                thumbs: Arc::clone(&thumbs),
            },
        ))));
        let _ = ctx.provide(Arc::new(PublicArchiveVaultBridgeService(Arc::new(
            LegacyArchiveBridge {
                manager: Arc::clone(&manager),
            },
        ))));

        let mut disposers: Vec<Box<dyn FnOnce() + Send>> = Vec::new();

        eagle::register(&bridge, &manager, &media, &events, &mut disposers);

        // asset-vault:list
        {
            let mgr = Arc::clone(&manager);
            disposers.push(Box::new(bridge.register_typed(
                commands::ASSET_VAULT_LIST,
                move |_: serde_json::Value| {
                    let mgr = Arc::clone(&mgr);
                    async move {
                        let (active_id, vaults) =
                            tokio::task::spawn_blocking(move || mgr.list_vaults())
                                .await
                                .map_err(|e| e.to_string())??;
                        Ok(serde_json::json!({ "activeVaultId": active_id, "vaults": vaults }))
                    }
                },
            )));
        }

        // asset-vault:create-or-open
        {
            let mgr = Arc::clone(&manager);
            disposers.push(Box::new(bridge.register_typed(
                commands::ASSET_VAULT_CREATE_OR_OPEN,
                move |req: AssetVaultCreateOrOpenRequest| {
                    let mgr = Arc::clone(&mgr);
                    async move {
                        let (vault, vaults, migrated) = tokio::task::spawn_blocking(move || {
                            mgr.create_or_open(&req.directory, req.name.as_deref())
                        })
                        .await
                        .map_err(|e| e.to_string())??;
                        Ok(serde_json::json!({
                            "vault": vault,
                            "vaults": vaults,
                            "migratedLegacy": migrated,
                        }))
                    }
                },
            )));
        }

        // asset-vault:switch
        {
            let mgr = Arc::clone(&manager);
            disposers.push(Box::new(bridge.register_typed(
                commands::ASSET_VAULT_SWITCH,
                move |req: AssetVaultIdRequest| {
                    let mgr = Arc::clone(&mgr);
                    async move {
                        let (vault, vaults) =
                            tokio::task::spawn_blocking(move || mgr.switch_vault(&req.vault_id))
                                .await
                                .map_err(|e| e.to_string())??;
                        Ok(serde_json::json!({ "vault": vault, "vaults": vaults }))
                    }
                },
            )));
        }

        // asset-vault:remove-from-list
        {
            let mgr = Arc::clone(&manager);
            disposers.push(Box::new(bridge.register_typed(
                commands::ASSET_VAULT_REMOVE_FROM_LIST,
                move |req: AssetVaultIdRequest| {
                    let mgr = Arc::clone(&mgr);
                    async move {
                        let (active_id, vaults) = tokio::task::spawn_blocking(move || {
                            mgr.remove_from_list(&req.vault_id)
                        })
                        .await
                        .map_err(|e| e.to_string())??;
                        Ok(serde_json::json!({ "activeVaultId": active_id, "vaults": vaults }))
                    }
                },
            )));
        }

        // asset-vault:add-source
        {
            let mgr = Arc::clone(&manager);
            let media = Arc::clone(&media);
            let events = Arc::clone(&events);
            disposers.push(Box::new(bridge.register_typed(
                commands::ASSET_VAULT_ADD_SOURCE,
                move |req: AssetVaultAddSourceRequest| {
                    let mgr = Arc::clone(&mgr);
                    let media = Arc::clone(&media);
                    let events = Arc::clone(&events);
                    async move {
                        let session = mgr
                            .active_session()
                            .ok_or_else(|| "尚未打开资产库".to_string())?;
                        let path = PathBuf::from(req.path.trim());
                        if !path.exists() {
                            return Err(format!("路径不存在：{}", path.display()));
                        }
                        if eagle::is_eagle_path(&path) { return Err("请选择 Eagle 专用导入或索引入口".into()); }
                        let kind = match req.kind.as_deref() {
                            Some("pinned") => AssetSourceKind::Pinned,
                            _ => AssetSourceKind::WatchFolder,
                        };
                        let name = req
                            .name
                            .filter(|s| !s.trim().is_empty())
                            .or_else(|| path.file_name().map(|n| n.to_string_lossy().into_owned()))
                            .unwrap_or_else(|| req.path.clone());
                        let source = AssetSourceRoot {
                            id: format!("src-{}", uuid::Uuid::new_v4().simple()),
                            mode: req.mode.unwrap_or(AssetStorageMode::Indexed),
                            kind,
                            name,
                            root_path: Some(path.to_string_lossy().into_owned()),
                            volume_serial: get_volume_serial(&path),
                            watch_enabled: Some(req.watch_enabled.unwrap_or(true)),
                        };
                        session.db.upsert_source(&source)?;
                        if source.mode == AssetStorageMode::Indexed && source.watch_enabled == Some(true)
                            && let Some(handle) = healing::watch_source(&source, session.db.clone(), events.clone(), media.clone())
                        {
                            session.watchers.lock().map_err(|e| e.to_string())?.insert(source.id.clone(), handle);
                        }
                        let task_id = format!("scan-{}", uuid::Uuid::new_v4().simple());

                        let db_scan = Arc::clone(&session.db);
                        let source_scan = source.clone();
                        let task_scan = task_id.clone();
                        let cancel = Arc::clone(&session.cancel);
                        let category = req.category.unwrap_or_default();
                        tokio::task::spawn_blocking(move || {
                            let _ = scan_indexed_source(
                                db_scan,
                                media,
                                events,
                                source_scan,
                                task_scan,
                                req.tags,
                                category,
                                req.folder_ids,
                                cancel,
                            );
                        });

                        Ok(serde_json::json!({ "source": source, "taskId": task_id }))
                    }
                },
            )));
        }

        // asset-vault:remove-source
        {
            let mgr = Arc::clone(&manager);
            let events = Arc::clone(&events);
            disposers.push(Box::new(bridge.register_typed(
                commands::ASSET_VAULT_REMOVE_SOURCE,
                move |req: AssetVaultRemoveSourceRequest| {
                    let mgr = Arc::clone(&mgr);
                    let events = Arc::clone(&events);
                    async move {
                        let session = mgr.active_session().ok_or("未打开资产库")?;
                        let db = session.db.clone();
                        session.watchers.lock().map_err(|e| e.to_string())?.remove(&req.source_id);
                        let (removed, count) = tokio::task::spawn_blocking(move || {
                            db.remove_source(&req.source_id, req.remove_entries.unwrap_or(true))
                        })
                        .await
                        .map_err(|e| e.to_string())??;
                        if let Some(d) = mgr.active_db() {
                            events.emit(
                                events::ASSET_VAULT_ENTRIES_CHANGED,
                                &AssetVaultEntriesChangedPayload {
                                    vault_id: d.vault_id.clone(),
                                    reason: "mutate".into(),
                                    ids: None,
                                },
                            );
                        }
                        Ok(serde_json::json!({ "removed": removed, "removedEntries": count }))
                    }
                },
            )));
        }

        // asset-vault:rescan-source
        {
            let mgr = Arc::clone(&manager);
            let media = Arc::clone(&media);
            let events = Arc::clone(&events);
            disposers.push(Box::new(bridge.register_typed(
                commands::ASSET_VAULT_RESCAN_SOURCE,
                move |req: AssetVaultRescanSourceRequest| {
                    let mgr = Arc::clone(&mgr);
                    let media = Arc::clone(&media);
                    let events = Arc::clone(&events);
                    async move {
                        let session = mgr
                            .active_session()
                            .ok_or_else(|| "尚未打开资产库".to_string())?;
                        let task_id = format!("scan-{}", uuid::Uuid::new_v4().simple());
                        if req.source_id.is_none() {
                            session.db.reset_stale_thumbs_for_providers(|ext| media.provider_signature_for_ext(ext))?;
                        }
                        let sources = session.db.list_sources()?;
                        let targets: Vec<_> = sources
                            .into_iter()
                            .filter(|s| {
                                s.mode == AssetStorageMode::Indexed
                                    && s.root_path.is_some()
                                    && req
                                        .source_id
                                        .as_deref()
                                        .is_none_or(|id| id == s.id)
                            })
                            .collect();
                        let db_scan = Arc::clone(&session.db);
                        let task_scan = task_id.clone();
                        let cancel = Arc::clone(&session.cancel);
                        tokio::task::spawn_blocking(move || {
                            for s in targets {
                                let _ = scan_indexed_source(
                                    Arc::clone(&db_scan),
                                    Arc::clone(&media),
                                    Arc::clone(&events),
                                    s,
                                    task_scan.clone(),
                                    Vec::new(),
                                    String::new(),
                                    Vec::new(),
                                    Arc::clone(&cancel),
                                );
                            }
                        });
                        Ok(serde_json::json!({ "taskId": task_id }))
                    }
                },
            )));
        }

        // asset-vault:query-layout
        {
            let mgr = Arc::clone(&manager);
            let ai_mgr = Arc::clone(&ai_manager);
            disposers.push(Box::new(bridge.register_typed(
                commands::ASSET_VAULT_QUERY_LAYOUT,
                move |req: AssetVaultQueryLayoutRequest| {
                    let mgr = Arc::clone(&mgr);
                    let ai_mgr = Arc::clone(&ai_mgr);
                    async move {
                        let db = mgr.require_active_db()?;
                        let vault_id = db.vault_id.clone();
                        let (mut res, notice, reasons, parsed_filters) = ai_mgr.search(db, req.query).await?;
                        let mut sigs=std::collections::HashMap::<String,Option<String>>::new();
                        for item in &mut res.items {
                            if item.thumb_provider_ver.as_deref().is_some_and(|s|s.starts_with("extension:")){
                                let current=sigs.entry(item.ext.clone()).or_insert_with(||mgr.media.provider_signature_for_ext(&item.ext));
                                if item.thumb_provider_ver.as_deref()!=current.as_deref() {
                                    item.thumb_state=if current.is_some(){crate::shared::domain::AssetThumbState::Pending}else{crate::shared::domain::AssetThumbState::None};
                                    item.thumb_provider_ver=current.clone();item.thumb_key=None;
                                }
                            }
                        }
                        Ok(serde_json::json!({
                            "vaultId": vault_id,
                            "totalCount": res.total_count,
                            "items": res.items,
                            "elapsedMs": res.elapsed_ms,
                            "searchNotice": notice,
                            "matchReasons": reasons,
                            "parsedFilters": parsed_filters,
                        }))
                    }
                },
            )));
        }

        // asset-vault:fetch-window
        {
            let mgr = Arc::clone(&manager);
            disposers.push(Box::new(bridge.register_typed(
                commands::ASSET_VAULT_FETCH_WINDOW,
                move |req: AssetVaultFetchWindowRequest| {
                    let mgr = Arc::clone(&mgr);
                    async move {
                        let db = mgr.require_active_db()?;
                        let vault_id = db.vault_id.clone();
                        let mut entries =
                            tokio::task::spawn_blocking(move || db.fetch_window(&req.ids))
                                .await
                                .map_err(|e| e.to_string())??;
                        for entry in &mut entries{
                            if let Some(meta)=entry.file_meta.as_mut().filter(|m|m.thumb_provider_ver.as_deref().is_some_and(|s|s.starts_with("extension:"))){
                                let current=mgr.media.provider_signature_for_ext(&meta.ext);
                                if meta.thumb_provider_ver!=current{
                                    meta.thumb_state=Some(if current.is_some(){crate::shared::domain::AssetThumbState::Pending}else{crate::shared::domain::AssetThumbState::None});
                                    meta.thumb_provider_ver=current;meta.thumb_key=None;
                                }
                            }
                        }
                        Ok(AssetVaultFetchWindowResponse { vault_id, entries })
                    }
                },
            )));
        }

        // asset-vault:get-facets
        {
            let mgr = Arc::clone(&manager);
            disposers.push(Box::new(bridge.register_typed(
                commands::ASSET_VAULT_GET_FACETS,
                move |_: serde_json::Value| {
                    let mgr = Arc::clone(&mgr);
                    async move {
                        let db = mgr.require_active_db()?;
                        tokio::task::spawn_blocking(move || db.get_facets())
                            .await
                            .map_err(|e| e.to_string())?
                    }
                },
            )));
        }

        // asset-vault:batch-mutate
        {
            let mgr = Arc::clone(&manager);
            let events = Arc::clone(&events);
            disposers.push(Box::new(bridge.register_typed(
                commands::ASSET_VAULT_BATCH_MUTATE,
                move |req: AssetBatchMutation| {
                    let mgr = Arc::clone(&mgr);
                    let events = Arc::clone(&events);
                    async move {
                        let db = mgr.require_active_db()?;
                        let vault_id = db.vault_id.clone();
                        let ids = req.ids.clone();
                        let (updated, removed) =
                            tokio::task::spawn_blocking(move || db.batch_mutate(&req))
                                .await
                                .map_err(|e| e.to_string())??;
                        events.emit(
                            events::ASSET_VAULT_ENTRIES_CHANGED,
                            &AssetVaultEntriesChangedPayload {
                                vault_id,
                                reason: "mutate".into(),
                                ids: Some(ids),
                            },
                        );
                        Ok(serde_json::json!({ "updated": updated, "removed": removed }))
                    }
                },
            )));
        }

        // asset-vault:manage-folders
        {
            let mgr = Arc::clone(&manager);
            let events = Arc::clone(&events);
            disposers.push(Box::new(bridge.register_typed(
                commands::ASSET_VAULT_MANAGE_FOLDERS,
                move |req: ManageFoldersRequest| {
                    let mgr = Arc::clone(&mgr);
                    let events = Arc::clone(&events);
                    async move {
                        let db = mgr.require_active_db()?;
                        let vault_id = db.vault_id.clone();
                        let folders =
                            tokio::task::spawn_blocking(move || db.manage_folders(&req))
                                .await
                                .map_err(|e| e.to_string())??;
                        events.emit(
                            events::ASSET_VAULT_ENTRIES_CHANGED,
                            &AssetVaultEntriesChangedPayload {
                                vault_id,
                                reason: "folders".into(),
                                ids: None,
                            },
                        );
                        Ok(serde_json::json!({ "folders": folders }))
                    }
                },
            )));
        }

        // asset-vault:manage-smart-folders
        {
            let mgr = Arc::clone(&manager);
            let events = Arc::clone(&events);
            disposers.push(Box::new(bridge.register_typed(
                commands::ASSET_VAULT_MANAGE_SMART_FOLDERS,
                move |req: ManageSmartFoldersRequest| {
                    let mgr = Arc::clone(&mgr);
                    let events = Arc::clone(&events);
                    async move {
                        let db = mgr.require_active_db()?;
                        let vault_id = db.vault_id.clone();
                        let smart_folders =
                            tokio::task::spawn_blocking(move || db.manage_smart_folders(&req))
                                .await
                                .map_err(|e| e.to_string())??;
                        events.emit(
                            events::ASSET_VAULT_ENTRIES_CHANGED,
                            &AssetVaultEntriesChangedPayload {
                                vault_id,
                                reason: "folders".into(),
                                ids: None,
                            },
                        );
                        Ok(serde_json::json!({ "smartFolders": smart_folders }))
                    }
                },
            )));
        }

        // asset-vault:relink-missing
        {
            let mgr = Arc::clone(&manager);
            let events = Arc::clone(&events);
            disposers.push(Box::new(bridge.register_typed(
                commands::ASSET_VAULT_RELINK_MISSING,
                move |req: AssetVaultRelinkRequest| {
                    let mgr = Arc::clone(&mgr);
                    let events = Arc::clone(&events);
                    async move {
                        let db = mgr.require_active_db()?;
                        let vault_id = db.vault_id.clone();
                        let mut dirs: Vec<PathBuf> =
                            req.search_dirs.into_iter().map(PathBuf::from).collect();
                        if dirs.is_empty()
                            && let Ok(sources) = db.list_sources()
                        {
                            for s in sources {
                                if let Some(rp) = s.root_path {
                                    dirs.push(PathBuf::from(rp));
                                }
                            }
                        }
                        let (checked, relinked, offline_updated) =
                            tokio::task::spawn_blocking(move || health_check_and_relink(&db, &dirs))
                                .await
                                .map_err(|e| e.to_string())??;
                        events.emit(
                            events::ASSET_VAULT_ENTRIES_CHANGED,
                            &AssetVaultEntriesChangedPayload {
                                vault_id,
                                reason: "heal".into(),
                                ids: None,
                            },
                        );
                        Ok(serde_json::json!({
                            "checked": checked,
                            "relinked": relinked,
                            "offlineUpdated": offline_updated,
                        }))
                    }
                },
            )));
        }

        // asset-vault:import-managed
        {
            let mgr = Arc::clone(&manager);
            let events = Arc::clone(&events);
            disposers.push(Box::new(bridge.register_typed(
                commands::ASSET_VAULT_IMPORT_MANAGED,
                move |req: AssetVaultImportManagedRequest| {
                    let mgr = Arc::clone(&mgr);
                    let events = Arc::clone(&events);
                    async move {
                        let db = mgr.require_active_db()?;
                        if req.vault_id.as_ref().is_some_and(|id| id != &db.vault_id) {
                            return Err("资产库已切换，请重新拖入".into());
                        }
                        if req.paths.as_ref().is_some_and(|ps| ps.iter().any(|p| eagle::is_eagle_path(Path::new(p)))) { return Err("请选择 Eagle 专用导入或索引入口".into()); }
                        let target = db.clone();
                        let imported_entries = tokio::task::spawn_blocking(move || {
                            if req.link {
                                return pipeline::link_paths(&target, &mgr.media, req);
                            }
                            let import_req = crate::core::public_archive::ImportRequest {
                                directory: target.vault_dir.to_string_lossy().into_owned(),
                                paths: req.paths.map(|ps| ps.into_iter().map(PathBuf::from).collect()),
                                group: req.group.unwrap_or_default(),
                                tags: req.tags,
                                batch_id: uuid::Uuid::new_v4().simple().to_string(),
                                timestamp: db::now_rfc3339(),
                            };
                            target.import_copies(import_req, &req.folder_ids, &mgr.media)
                        }).await.map_err(|e| e.to_string())??;
                        let count = imported_entries.len();
                        events.emit(
                            events::ASSET_VAULT_ENTRIES_CHANGED,
                            &AssetVaultEntriesChangedPayload {
                                vault_id: db.vault_id.clone(),
                                reason: "import".into(),
                                ids: None,
                            },
                        );
                        Ok(serde_json::json!({ "count": count, "entries": imported_entries }))
                    }
                },
            )));
        }

        // asset-vault:delete-files (explicit dangerous command; normal remove never deletes disk files)
        {
            let mgr = Arc::clone(&manager);
            let events = Arc::clone(&events);
            disposers.push(Box::new(bridge.register_typed(
                commands::ASSET_VAULT_DELETE_FILES,
                move |req: AssetVaultDeleteFilesRequest| {
                    let mgr = Arc::clone(&mgr);
                    let events = Arc::clone(&events);
                    async move {
                        let db = mgr.require_active_db()?;
                        let vault_id = db.vault_id.clone();
                        let entries = db.fetch_window(&req.ids)?;
                        // Protect the read-only source even if an independent metadata editor removed its extension block.
                        let eagle_sources: Vec<_> = db.list_sources()?.into_iter()
                            .filter(|s| s.kind == AssetSourceKind::EagleLibrary).map(|s| s.id).collect();
                        let mut deleted_ids = Vec::new();
                        let mut failed = Vec::new();
                        for entry in entries {
                            if entry.storage_mode == Some(AssetStorageMode::Indexed)
                                && (entry.extensions.as_ref().is_some_and(|e| e.contains_key("eagle"))
                                    || entry.source_id.as_ref().is_some_and(|id| eagle_sources.contains(id))) {
                                failed.push(serde_json::json!({"id":entry.id,"error":"Eagle 来源只读，请使用从资产库移除"}));
                                continue;
                            }
                            let Some(raw) = entry.source_path else {
                                failed.push(serde_json::json!({ "id": entry.id, "error": "无本地文件" }));
                                continue;
                            };
                            let p = Path::new(&raw);
                            let res = if p.is_dir() {
                                std::fs::remove_dir_all(p)
                            } else if p.exists() {
                                std::fs::remove_file(p)
                            } else {
                                Ok(())
                            };
                            match res {
                                Ok(()) => deleted_ids.push(entry.id),
                                Err(err) => failed.push(serde_json::json!({ "id": entry.id, "error": err.to_string() })),
                            }
                        }
                        if !deleted_ids.is_empty() {
                            let _ = db.batch_mutate(&AssetBatchMutation {
                                ids: deleted_ids.clone(),
                                remove_from_vault: Some(true),
                                ..Default::default()
                            });
                            events.emit(
                                events::ASSET_VAULT_ENTRIES_CHANGED,
                                &AssetVaultEntriesChangedPayload {
                                    vault_id,
                                    reason: "mutate".into(),
                                    ids: Some(deleted_ids.clone()),
                                },
                            );
                        }
                        Ok(serde_json::json!({
                            "deleted": deleted_ids.len(),
                            "failed": failed,
                        }))
                    }
                },
            )));
        }

        // asset-vault:manage-tag-groups
        {
            let mgr = Arc::clone(&manager);
            let ev = Arc::clone(&events);
            disposers.push(Box::new(bridge.register_typed(
                commands::ASSET_VAULT_MANAGE_TAG_GROUPS,
                move |req: ManageTagGroupsRequest| {
                    let mgr = Arc::clone(&mgr);
                    let ev = Arc::clone(&ev);
                    async move {
                        let db = mgr.require_active_db()?;
                        let vault_id = db.vault_id.clone();
                        let (tag_groups, affected) =
                            tokio::task::spawn_blocking(move || db.manage_tag_groups(&req))
                                .await
                                .map_err(|e| e.to_string())??;
                        ev.emit(
                            events::ASSET_VAULT_ENTRIES_CHANGED,
                            &AssetVaultEntriesChangedPayload {
                                vault_id,
                                reason: "mutate".into(),
                                ids: None,
                            },
                        );
                        Ok(serde_json::json!({ "tagGroups": tag_groups, "affected": affected }))
                    }
                },
            )));
        }

        // asset-vault:find-duplicates
        {
            let mgr = Arc::clone(&manager);
            disposers.push(Box::new(bridge.register_typed(
                commands::ASSET_VAULT_FIND_DUPLICATES,
                move |_: serde_json::Value| {
                    let mgr = Arc::clone(&mgr);
                    async move {
                        let db = mgr.require_active_db()?;
                        let groups = tokio::task::spawn_blocking(move || db.find_duplicates())
                            .await
                            .map_err(|e| e.to_string())??;
                        Ok(serde_json::json!({ "groups": groups }))
                    }
                },
            )));
        }

        // asset-vault:merge-duplicates
        {
            let mgr = Arc::clone(&manager);
            let ev = Arc::clone(&events);
            disposers.push(Box::new(bridge.register_typed(
                commands::ASSET_VAULT_MERGE_DUPLICATES,
                move |req: MergeDuplicatesRequest| {
                    let mgr = Arc::clone(&mgr);
                    let ev = Arc::clone(&ev);
                    async move {
                        let db = mgr.require_active_db()?;
                        let vault_id = db.vault_id.clone();
                        let (merged, removed) =
                            tokio::task::spawn_blocking(move || db.merge_duplicates(&req))
                                .await
                                .map_err(|e| e.to_string())??;
                        ev.emit(
                            events::ASSET_VAULT_ENTRIES_CHANGED,
                            &AssetVaultEntriesChangedPayload {
                                vault_id,
                                reason: "mutate".into(),
                                ids: None,
                            },
                        );
                        Ok(serde_json::json!({ "merged": merged, "removed": removed }))
                    }
                },
            )));
        }

        // asset-vault:batch-rename
        {
            let mgr = Arc::clone(&manager);
            let ev = Arc::clone(&events);
            disposers.push(Box::new(bridge.register_typed(
                commands::ASSET_VAULT_BATCH_RENAME,
                move |req: BatchRenameRequest| {
                    let mgr = Arc::clone(&mgr);
                    let ev = Arc::clone(&ev);
                    async move {
                        let db = mgr.require_active_db()?;
                        let vault_id = db.vault_id.clone();
                        let ids = req.ids.clone();
                        let items = tokio::task::spawn_blocking(move || db.batch_rename(&req))
                            .await
                            .map_err(|e| e.to_string())??;
                        ev.emit(
                            events::ASSET_VAULT_ENTRIES_CHANGED,
                            &AssetVaultEntriesChangedPayload {
                                vault_id,
                                reason: "mutate".into(),
                                ids: Some(ids),
                            },
                        );
                        Ok(serde_json::json!({ "items": items }))
                    }
                },
            )));
        }

        // asset-vault:import-clipboard-image
        {
            let mgr = Arc::clone(&manager);
            let ev = Arc::clone(&events);
            disposers.push(Box::new(bridge.register_typed(
                commands::ASSET_VAULT_IMPORT_CLIPBOARD_IMAGE,
                move |req: ImportClipboardImageRequest| {
                    let mgr = Arc::clone(&mgr);
                    let ev = Arc::clone(&ev);
                    async move {
                        let db = mgr.require_active_db()?;
                        let vault_id = db.vault_id.clone();
                        let media = Arc::clone(&mgr.media);
                        let entry = tokio::task::spawn_blocking(move || {
                            import_clipboard_image_blocking(&db, &media, req)
                        })
                        .await
                        .map_err(|e| e.to_string())??;
                        ev.emit(
                            events::ASSET_VAULT_ENTRIES_CHANGED,
                            &AssetVaultEntriesChangedPayload {
                                vault_id,
                                reason: "import".into(),
                                ids: Some(vec![entry.id.clone()]),
                            },
                        );
                        Ok(serde_json::json!({ "entry": entry }))
                    }
                },
            )));
        }

        // asset-vault:empty-trash
        {
            let mgr = Arc::clone(&manager);
            let ev = Arc::clone(&events);
            disposers.push(Box::new(bridge.register_typed(
                commands::ASSET_VAULT_EMPTY_TRASH,
                move |_: serde_json::Value| {
                    let mgr = Arc::clone(&mgr);
                    let ev = Arc::clone(&ev);
                    async move {
                        let db = mgr.require_active_db()?;
                        let vault_id = db.vault_id.clone();
                        let removed = tokio::task::spawn_blocking(move || db.empty_trash())
                            .await
                            .map_err(|e| e.to_string())??;
                        ev.emit(
                            events::ASSET_VAULT_ENTRIES_CHANGED,
                            &AssetVaultEntriesChangedPayload {
                                vault_id,
                                reason: "mutate".into(),
                                ids: None,
                            },
                        );
                        Ok(serde_json::json!({ "removed": removed }))
                    }
                },
            )));
        }

        // asset-vault:ai-get-config
        {
            let ai_mgr = Arc::clone(&ai_manager);
            disposers.push(Box::new(bridge.register_typed(
                commands::ASSET_VAULT_AI_GET_CONFIG,
                move |_: serde_json::Value| {
                    let ai_mgr = Arc::clone(&ai_mgr);
                    async move { Ok(ai_mgr.get_config()) }
                },
            )));
        }

        // asset-vault:ai-set-config
        {
            let ai_mgr = Arc::clone(&ai_manager);
            disposers.push(Box::new(bridge.register_typed(
                commands::ASSET_VAULT_AI_SET_CONFIG,
                move |cfg: AssetAiConfig| {
                    let ai_mgr = Arc::clone(&ai_mgr);
                    async move { ai_mgr.set_config(cfg) }
                },
            )));
        }

        // asset-vault:ai-probe-lmstudio
        {
            let ai_mgr = Arc::clone(&ai_manager);
            disposers.push(Box::new(bridge.register_typed(
                commands::ASSET_VAULT_AI_PROBE_LMSTUDIO,
                move |req: serde_json::Value| {
                    let ai_mgr = Arc::clone(&ai_mgr);
                    async move {
                        let ep = req.get("endpoint").and_then(|v| v.as_str()).map(ToOwned::to_owned);
                        let key = req.get("apiKey").and_then(|v| v.as_str()).map(ToOwned::to_owned);
                        let auto_start = req.get("autoStart").and_then(|v| v.as_bool()).unwrap_or(false);
                        Ok(ai_mgr.probe_lmstudio(ep, key, auto_start).await)
                    }
                },
            )));
        }

        // asset-vault:ai-start-index
        {
            let ai_mgr = Arc::clone(&ai_manager);
            disposers.push(Box::new(bridge.register_typed(
                commands::ASSET_VAULT_AI_START_INDEX,
                move |req: AssetAiStartIndexRequest| {
                    let ai_mgr = Arc::clone(&ai_mgr);
                    async move {
                        tokio::task::spawn_blocking(move || ai_mgr.start_index(req))
                            .await
                            .map_err(|e| e.to_string())?
                    }
                },
            )));
        }

        // asset-vault:ai-control
        {
            let ai_mgr = Arc::clone(&ai_manager);
            disposers.push(Box::new(bridge.register_typed(
                commands::ASSET_VAULT_AI_CONTROL,
                move |req: AssetAiControlRequest| {
                    let ai_mgr = Arc::clone(&ai_mgr);
                    async move {
                        tokio::task::spawn_blocking(move || ai_mgr.control(&req))
                            .await
                            .map_err(|e| e.to_string())?
                    }
                },
            )));
        }

        // asset-vault:ai-status
        {
            let ai_mgr = Arc::clone(&ai_manager);
            disposers.push(Box::new(bridge.register_typed(
                commands::ASSET_VAULT_AI_STATUS,
                move |req: serde_json::Value| {
                    let ai_mgr = Arc::clone(&ai_mgr);
                    async move {
                        tokio::task::spawn_blocking(move || {
                            ai_mgr.status_snapshot(req.get("vaultId").and_then(|v| v.as_str()))
                        })
                        .await
                        .map_err(|e| e.to_string())?
                    }
                },
            )));
        }

        // asset-vault:ai-get-entry
        {
            let ai_mgr = ai_manager.clone();
            disposers.push(Box::new(bridge.register_typed(
                commands::ASSET_VAULT_AI_GET_ENTRY,
                move |req: AssetAiGetEntryRequest| {
                    let ai_mgr = ai_mgr.clone();
                    async move {
                        tokio::task::spawn_blocking(move || ai_mgr.entry_status(req))
                            .await
                            .map_err(|e| e.to_string())?
                    }
                },
            )));
        }

        {
            let mgr = manager.clone();
            let ev = events.clone();
            disposers.push(Box::new(bridge.register_typed(
                commands::ASSET_VAULT_AI_REVIEW,
                move |req: ai::db_ext::Review| {
                    let mgr = mgr.clone();
                    let ev = ev.clone();
                    async move {
                        let db = mgr.require_active_db()?;
                        let vault_id = db.vault_id.clone();
                        let changed = req.action == "accept"; // edit/reject only change the review queue.
                        let data = tokio::task::spawn_blocking(move || db.review_ai(&req))
                            .await
                            .map_err(|e| e.to_string())??;
                        if changed {
                            ev.emit(
                                events::ASSET_VAULT_ENTRIES_CHANGED,
                                &AssetVaultEntriesChangedPayload {
                                    vault_id,
                                    reason: "ai-review".into(),
                                    ids: None,
                                },
                            );
                        }
                        Ok(data)
                    }
                },
            )));
        }
        // asset-vault:ai-rollback
        {
            let mgr = Arc::clone(&manager);
            let ev = Arc::clone(&events);
            disposers.push(Box::new(bridge.register_typed(
                commands::ASSET_VAULT_AI_ROLLBACK,
                move |req: AssetAiRollbackRequest| {
                    let mgr = Arc::clone(&mgr);
                    let ev = Arc::clone(&ev);
                    async move {
                        let db = mgr.require_active_db()?;
                        let vault_id = db.vault_id.clone();
                        if req.vault_id.as_ref().is_some_and(|id| id != &db.vault_id) {
                            return Err("资产库已切换".into());
                        }
                        let removed = tokio::task::spawn_blocking(move || {
                            db.rollback_ai_writes(req.run_id.as_deref(), req.source.as_deref())
                        })
                        .await
                        .map_err(|e| e.to_string())??;
                        ev.emit(
                            events::ASSET_VAULT_ENTRIES_CHANGED,
                            &AssetVaultEntriesChangedPayload {
                                vault_id,
                                reason: "ai-index".into(),
                                ids: None,
                            },
                        );
                        Ok(serde_json::json!({ "removed": removed }))
                    }
                },
            )));
        }

        let mgr_dispose = Arc::clone(&manager);
        let _ = ctx
            .effect_sync(move || {
                scheduler.abort();
                mgr_dispose.stop_active_session();
                for d in disposers {
                    d();
                }
            })
            .map_err(|err| {
                std::io::Error::other(format!("Failed to register asset_vault cleanup: {err}"))
            })?;

        Ok(())
    }
}

pub fn spawn(ctx: &Context) -> BoxFuture<Result<FiberHandle, String>> {
    let ctx = ctx.clone();
    Box::pin(async move {
        let prepared = PreparedPlugin::from_input(AssetVaultPlugin, ());
        ctx.spawn(prepared)
            .await
            .map_err(|e| format!("Failed to spawn asset_vault plugin: {e}"))
    })
}

fn import_clipboard_image_blocking(
    db: &db::VaultDb,
    media: &AssetMediaRegistry,
    req: ImportClipboardImageRequest,
) -> Result<crate::shared::domain::PublicArchiveEntry, String> {
    use base64::Engine as _;
    use crate::shared::domain::{
        AssetDiskIdentity, AssetOnlineStatus, AssetThumbState, PublicArchiveEntry,
        PublicArchiveFileMeta, PublicArchiveKind,
    };

    let raw_b64 = req
        .data_base64
        .split_once(',')
        .map(|(_, rest)| rest)
        .unwrap_or(&req.data_base64)
        .trim();
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(raw_b64)
        .map_err(|e| format!("剪贴板图片解码失败：{e}"))?;
    if bytes.is_empty() {
        return Err("剪贴板图片为空".into());
    }
    let ext = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        "png"
    } else if bytes.starts_with(b"\xFF\xD8\xFF") {
        "jpg"
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        "webp"
    } else if bytes.starts_with(b"GIF8") {
        "gif"
    } else {
        match req.mime_type.as_deref() {
            Some("image/jpeg") => "jpg",
            Some("image/webp") => "webp",
            Some("image/gif") => "gif",
            _ => "png",
        }
    };

    let clip_dir = db.vault_dir.join("files").join("clipboard");
    std::fs::create_dir_all(&clip_dir).map_err(|e| format!("创建剪贴板目录失败：{e}"))?;
    let id = format!("pub-{}", uuid::Uuid::new_v4());
    let short_ts = chrono::Utc::now().format("%Y%m%d-%H%M%S").to_string();
    let file_name = format!("clip-{short_ts}-{}.{}", &id[4..12], ext);
    let dest = clip_dir.join(&file_name);
    std::fs::write(&dest, &bytes).map_err(|e| format!("写入剪贴板图片失败：{e}"))?;

    let (width_px, height_px) = imagesize::blob_size(&bytes)
        .ok()
        .map(|s| (Some(s.width as u32), Some(s.height as u32)))
        .unwrap_or((None, None));
    let aspect_ratio = match (width_px, height_px) {
        (Some(w), Some(h)) if h > 0 => Some(w as f64 / h as f64),
        _ => None,
    };
    let now = db::now_rfc3339();
    let mtime_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .map(|d| d.as_millis() as u64);
    let title = req
        .title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("剪贴板截图 {short_ts}"));
    let source_path = dest.to_string_lossy().into_owned();
    let fast_hash = healing::compute_fast_hash(&dest);
    let provider_ver = media.provider_signature_for_ext(ext);
    let entry = PublicArchiveEntry {
        id: id.clone(),
        collection: None,
        collection_path: None,
        kind: PublicArchiveKind::Asset,
        title: title.clone(),
        category: req.group.unwrap_or_default().trim().to_string(),
        tags: req.tags,
        source_path: Some(source_path.clone()),
        note: None,
        file_meta: Some(PublicArchiveFileMeta {
            ext: ext.to_string(),
            is_directory: None,
            size_bytes: Some(bytes.len() as u64),
            mtime_ms,
            width_mm: None,
            height_mm: None,
            page_count: None,
            width_px,
            height_px,
            aspect_ratio,
            duration_ms: None,
            thumb_state: Some(if provider_ver.is_some() {
                AssetThumbState::Pending
            } else {
                AssetThumbState::None
            }),
            thumb_key: None,
            thumb_provider_ver: provider_ver,
        }),
        template_slots: None,
        template_scanned_at: None,
        palette_colors: None,
        origin_project: None,
        storage_mode: Some(AssetStorageMode::Managed),
        source_id: Some(db::DEFAULT_MANAGED_SOURCE_ID.to_string()),
        folder_ids: Some(req.folder_ids),
        rating: None,
        source_url: None,
        dominant_colors: None,
        disk_identity: Some(AssetDiskIdentity {
            volume_serial: None,
            file_id: None,
            fast_hash,
            status: Some(AssetOnlineStatus::Online),
        }),
        trashed_at: None,
        phash: None,
        annotations: None,
        usage_projects: None,
        extensions: None,
        created_at: now.clone(),
        updated_at: now,
    };
    let tokens = db::tokenize_path(Some(&source_path), &title);
    db.batch_upsert_entries(&[db::NewEntryRecord {
        entry,
        path_tokens: tokens,
    }])?;
    db.get_entry(&id)?.ok_or_else(|| "写入剪贴板条目后读取失败".into())
}

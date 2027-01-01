//! Index-source lifecycle. Removing a source changes SQLite data only.
use super::session::VaultManager;
use crate::core::{BridgeRegistry, EventBus};
use crate::shared::protocol::{
    AssetVaultEntriesChangedPayload, AssetVaultRemoveSourceRequest, commands, events,
};
use std::sync::Arc;

pub(super) fn register_remove(
    bridge: &BridgeRegistry,
    mgr: &Arc<VaultManager>,
    events: &Arc<EventBus>,
    disposers: &mut Vec<Box<dyn FnOnce() + Send>>,
) {
    let manager = mgr.clone();
    let events = events.clone();
    disposers.push(Box::new(bridge.register_typed(
        commands::ASSET_VAULT_REMOVE_SOURCE,
        move |req: AssetVaultRemoveSourceRequest| {
            let manager = manager.clone();
            let events = events.clone();
            async move {
                let session = manager.active_session().ok_or("未打开资产库")?;
                let id = session.db.vault_id.clone();
                if req.vault_id.as_deref().is_some_and(|v| v != id) {
                    return Err("资产库已切换，请重新选择索引来源".into());
                }
                let (removed, count) = tokio::task::spawn_blocking(move || {
                    let result = session
                        .db
                        .remove_source(&req.source_id, req.remove_entries.unwrap_or(true))?;
                    // Commit first: a rejected operation must retain its active watcher.
                    if result.0 {
                        if let Ok(mut watchers) = session.watchers.lock() {
                            watchers.remove(&req.source_id);
                        }
                    }
                    Ok::<_, String>(result)
                })
                .await
                .map_err(|e| e.to_string())??;
                if removed {
                    events.emit(
                        events::ASSET_VAULT_ENTRIES_CHANGED,
                        &AssetVaultEntriesChangedPayload {
                            vault_id: id,
                            reason: "mutate".into(),
                            ids: None,
                        },
                    );
                }
                Ok(serde_json::json!({"removed":removed,"removedEntries":count}))
            }
        },
    )));
}

#[cfg(test)]
mod tests {
    use super::super::{
        db::{DEFAULT_MANAGED_SOURCE_ID, NewEntryRecord, VaultDb, now_rfc3339},
        pipeline::{build_indexed_record, scan_indexed_source},
    };
    use super::*;
    use crate::core::services::AssetMediaRegistry;
    use crate::shared::{
        domain::{AssetSourceKind, AssetSourceRoot, AssetStorageMode},
        protocol::AssetVaultQuery,
    };
    use serde_json::json;
    use std::{fs, path::Path, sync::atomic::AtomicBool, time::Duration};
    fn source(id: &str, path: &Path) -> AssetSourceRoot {
        AssetSourceRoot {
            id: id.into(),
            kind: AssetSourceKind::WatchFolder,
            mode: AssetStorageMode::Indexed,
            name: id.into(),
            root_path: Some(path.to_string_lossy().into_owned()),
            volume_serial: None,
            watch_enabled: Some(true),
        }
    }
    fn record(path: &Path, id: &str, media: &AssetMediaRegistry) -> NewEntryRecord {
        build_indexed_record(
            path,
            id,
            None,
            media,
            &[format!("tag-{id}")],
            "分类",
            &[],
            &now_rfc3339(),
        )
        .unwrap()
    }
    fn count(db: &VaultDb, sql: &str, id: &str) -> i64 {
        db.conn
            .lock()
            .unwrap()
            .query_row(sql, [id], |r| r.get(0))
            .unwrap()
    }
    #[tokio::test]
    async fn actual_remove_bridge_cleans_index_and_blocks_reinsert_without_touching_overlapping_source()
     {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("source");
        fs::create_dir(&root).unwrap();
        let nested = root.join("nested");
        fs::create_dir(&nested).unwrap();
        let a = root.join("only-old.txt");
        let b = nested.join("shared.txt");
        fs::write(&a, b"original-one").unwrap();
        fs::write(&b, b"overlap").unwrap();
        let events = Arc::new(EventBus::new());
        let media = Arc::new(AssetMediaRegistry::new());
        let manager = Arc::new(VaultManager::new(
            temp.path().join("cfg"),
            media.clone(),
            events.clone(),
        ));
        let (vault, _, _) = manager
            .create_or_open(temp.path().join("vault").to_str().unwrap(), None)
            .unwrap();
        let session = manager.active_session().unwrap();
        let db = session.db.clone();
        let old = source("old", &root);
        let overlap = source("other", &nested);
        db.upsert_source(&old).unwrap();
        db.upsert_source(&overlap).unwrap();
        let stale = record(&a, &old.id, &media);
        let shared_a = record(&b, &old.id, &media);
        let shared_b = record(&b, &overlap.id, &media);
        let id = stale.entry.id.clone();
        let overlap_id = shared_b.entry.id.clone();
        db.merge_indexed(&[stale, shared_a, shared_b]).unwrap();
        let pending = record(&a, &old.id, &media);
        // Seed real FK/FTS/vector/job rows attached to the indexed entry.
        {
            let mut conn = db.conn.lock().unwrap();
            let c = conn.transaction().unwrap();
            c.execute(
                "INSERT INTO entry_ai_index(entry_id,caption,updated_at) VALUES(?,'独有海报','t')",
                [&id],
            )
            .unwrap();
            c.execute("INSERT INTO ai_suggestions(entry_id,kind,value,label,confidence) VALUES(?,'tag','draft','draft',0.9)",[&id]).unwrap();
            c.execute("INSERT INTO ai_vectors(entry_id,kind,model_sig,dim,vector_f16,input_version,updated_at) VALUES(?,'text','m',1,x'003c','v','t')",[&id]).unwrap();
            c.execute("INSERT INTO ai_stages(entry_id,stage,signature,status,updated_at) VALUES(?,'text','m','ready','t')",[&id]).unwrap();
            c.execute("INSERT INTO entry_ai_provenance(entry_id,kind,value,source,run_id,created_at) VALUES(?,'tag','ai','ai_l1','run','t')",[&id]).unwrap();
            c.execute("INSERT INTO entry_ai_suppressed(entry_id,kind,value,created_at) VALUES(?,'tag','x','t')",[&id]).unwrap();
            c.execute("INSERT INTO ai_jobs(id,mode,config,state,created_at) VALUES('job','both','cfg','paused','t')",[]).unwrap();
            c.execute("INSERT INTO ai_job_items(job_id,entry_id,stage,priority) VALUES('job',?,'l1',0),('job',?,'text',0)",rusqlite::params![id,overlap_id]).unwrap();
            super::super::db::refresh_fts_for_entry(&c, &id).unwrap();
            c.commit().unwrap();
        }
        let watcher =
            super::super::healing::watch_source(&old, db.clone(), events.clone(), media.clone())
                .unwrap();
        session
            .watchers
            .lock()
            .unwrap()
            .insert(old.id.clone(), watcher);
        let registry = BridgeRegistry::new();
        let mut cleanup = vec![];
        register_remove(&registry, &manager, &events, &mut cleanup);
        let invoke = |vault: &str, remove: bool| json!({"vaultId":vault,"sourceId":old.id,"removeEntries":remove});
        assert!(
            registry
                .invoke(commands::ASSET_VAULT_REMOVE_SOURCE, invoke("stale", true))
                .await
                .is_err()
        );
        assert!(
            registry
                .invoke(
                    commands::ASSET_VAULT_REMOVE_SOURCE,
                    invoke(&vault.id, false)
                )
                .await
                .is_err()
        );
        assert!(session.watchers.lock().unwrap().contains_key(&old.id));
        let answer = registry
            .invoke(commands::ASSET_VAULT_REMOVE_SOURCE, invoke(&vault.id, true))
            .await
            .unwrap();
        assert_eq!(answer, json!({"removed":true,"removedEntries":2}));
        assert!(!session.watchers.lock().unwrap().contains_key(&old.id));
        assert!(db.list_sources().unwrap().iter().all(|s| s.id != old.id));
        assert!(db.get_entry(&id).unwrap().is_none());
        assert!(db.get_entry(&overlap_id).unwrap().is_some());
        for table in [
            "entries_fts",
            "entries_ai_fts",
            "ai_fts_links",
            "ai_stages",
            "ai_vectors",
            "ai_suggestions",
            "entry_ai_provenance",
            "entry_ai_suppressed",
            "entry_ai_index",
            "entry_tags",
            "entry_folders",
            "ai_job_items",
        ] {
            assert_eq!(
                count(
                    &db,
                    &format!("SELECT count(*) FROM {table} WHERE entry_id=?"),
                    &id
                ),
                0,
                "orphan {table}"
            );
        }
        assert_eq!(
            count(
                &db,
                "SELECT COUNT(*) FROM ai_job_items WHERE job_id=?",
                "job"
            ),
            1
        );
        assert_eq!(
            db.query_layout(&AssetVaultQuery {
                query: Some("only-old".into()),
                ..Default::default()
            })
            .unwrap()
            .total_count,
            0
        );
        assert!(
            db.get_facets()
                .unwrap()
                .tags
                .iter()
                .all(|f| f.key != "tag-old")
        );
        assert!(db.merge_indexed(&[pending]).unwrap().is_empty()); // queued batch cannot restore removed source
        let late = root.join("after.txt");
        fs::write(&late, b"new ordinary file").unwrap();
        assert_eq!(
            scan_indexed_source(
                db.clone(),
                media.clone(),
                events.clone(),
                old.clone(),
                "stale-task".into(),
                vec![],
                String::new(),
                vec![],
                Arc::new(AtomicBool::new(false))
            )
            .unwrap(),
            0
        );
        tokio::time::sleep(Duration::from_millis(450)).await;
        assert_eq!(db.entry_count(), 1);
        assert_eq!(fs::read(&a).unwrap(), b"original-one");
        assert_eq!(fs::read(&b).unwrap(), b"overlap");
        assert_eq!(fs::read(&late).unwrap(), b"new ordinary file");
        let new = source("new-source", &root);
        db.upsert_source(&new).unwrap();
        scan_indexed_source(
            db.clone(),
            media.clone(),
            events.clone(),
            new.clone(),
            "re-add".into(),
            vec![],
            String::new(),
            vec![],
            Arc::new(AtomicBool::new(false)),
        )
        .unwrap();
        assert_eq!(db.entry_count(), 4);
        assert_eq!(
            registry
                .invoke(commands::ASSET_VAULT_REMOVE_SOURCE, invoke(&vault.id, true))
                .await
                .unwrap(),
            json!({"removed":false,"removedEntries":0})
        );
        assert!(db.get_entry(&overlap_id).unwrap().is_some());
        for dispose in cleanup {
            dispose()
        }
        manager.stop_active_session();
    }

    #[test]
    fn rejects_managed_sources_and_allows_offline_pinned_removal() {
        let temp = tempfile::tempdir().unwrap();
        let (db, _) = VaultDb::open_or_create(temp.path(), Some("test")).unwrap();
        let media = AssetMediaRegistry::new();
        assert!(db.remove_source(DEFAULT_MANAGED_SOURCE_ID, true).is_err());
        let mut managed = source("managed", &temp.path().join("offline"));
        managed.mode = AssetStorageMode::Managed;
        db.upsert_source(&managed).unwrap();
        assert!(db.remove_source(&managed.id, true).is_err());
        let file = temp.path().join("original.txt");
        fs::write(&file, b"keep me").unwrap();
        let mut pinned = source("pinned", &file);
        pinned.kind = AssetSourceKind::Pinned;
        db.upsert_source(&pinned).unwrap();
        let row = record(&file, &pinned.id, &media);
        let id = row.entry.id.clone();
        db.merge_indexed(&[row]).unwrap();
        let moved = temp.path().join("moved.txt");
        fs::rename(&file, &moved).unwrap();
        assert_eq!(db.remove_source(&pinned.id, true).unwrap(), (true, 1));
        assert!(db.get_entry(&id).unwrap().is_none());
        assert_eq!(fs::read(&moved).unwrap(), b"keep me");
    }
}

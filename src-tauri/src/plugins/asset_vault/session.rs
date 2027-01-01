//! Multi-vault registry (`asset-vaults.json`) and atomic `ActiveVaultSession` lifecycle.

use std::path::{Path, PathBuf};
use std::sync::{
    Arc, Mutex, RwLock,
    atomic::{AtomicBool, Ordering},
};

use serde::{Deserialize, Serialize};

use crate::core::EventBus;
use crate::core::services::AssetMediaRegistry;
use crate::shared::protocol::{AssetVaultInfo, AssetVaultSwitchedPayload, events};

use super::db::{VAULT_DB_FILENAME, VaultDb};
use super::healing::{SourceWatcherHandle, health_check_and_relink, watch_source};

const VAULTS_REGISTRY_FILENAME: &str = "asset-vaults.json";
const LEGACY_LOCATION_FILENAME: &str = "public-archive-location.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultRegistryEntry {
    pub id: String,
    pub name: String,
    pub dir: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct VaultRegistryFile {
    pub version: u32,
    pub active_vault_id: Option<String>,
    pub vaults: Vec<VaultRegistryEntry>,
}

pub struct ActiveVaultSession {
    pub db: Arc<VaultDb>,
    pub cancel: Arc<AtomicBool>,
    pub(super) watchers: Mutex<std::collections::HashMap<String, SourceWatcherHandle>>,
}

pub struct VaultManager {
    pub config_dir: PathBuf,
    pub media: Arc<AssetMediaRegistry>,
    pub events: Arc<EventBus>,
    registry: Mutex<VaultRegistryFile>,
    active: RwLock<Option<Arc<ActiveVaultSession>>>,
}

impl VaultManager {
    pub fn new(
        config_dir: PathBuf,
        media: Arc<AssetMediaRegistry>,
        events: Arc<EventBus>,
    ) -> Self {
        let mut reg = Self::load_registry(&config_dir);

        // First-time migration: adopt existing Global Archive directory if present
        if reg.vaults.is_empty() {
            let legacy_loc = config_dir.join(LEGACY_LOCATION_FILENAME);
            if legacy_loc.exists()
                && let Ok(bytes) = std::fs::read(&legacy_loc)
                && let Ok(dir) = serde_json::from_slice::<PathBuf>(&bytes)
                && dir.is_dir()
                && let Ok((db, _)) = VaultDb::open_or_create(&dir, Some("资产库"))
            {
                let entry = VaultRegistryEntry {
                    id: db.vault_id.clone(),
                    name: db.vault_name.clone(),
                    dir: dir.to_string_lossy().into_owned(),
                };
                reg.active_vault_id = Some(entry.id.clone());
                reg.vaults.push(entry);
                let _ = Self::save_registry(&config_dir, &reg);
            }
        }

        let manager = Self {
            config_dir,
            media,
            events,
            registry: Mutex::new(reg),
            active: RwLock::new(None),
        };

        // Open active vault if configured and directory exists
        let active_id = manager
            .registry
            .lock()
            .ok()
            .and_then(|r| r.active_vault_id.clone());
        if let Some(id) = active_id {
            let _ = manager.switch_vault(&id);
        }

        manager
    }

    fn registry_path(config_dir: &Path) -> PathBuf {
        config_dir.join(VAULTS_REGISTRY_FILENAME)
    }

    fn load_registry(config_dir: &Path) -> VaultRegistryFile {
        let path = Self::registry_path(config_dir);
        if let Ok(bytes) = std::fs::read(&path)
            && let Ok(reg) = serde_json::from_slice::<VaultRegistryFile>(&bytes)
        {
            return reg;
        }
        VaultRegistryFile {
            version: 1,
            active_vault_id: None,
            vaults: Vec::new(),
        }
    }

    fn save_registry(config_dir: &Path, reg: &VaultRegistryFile) -> Result<(), String> {
        std::fs::create_dir_all(config_dir).map_err(|e| e.to_string())?;
        let path = Self::registry_path(config_dir);
        let bytes = serde_json::to_vec_pretty(reg).map_err(|e| e.to_string())?;
        std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn active_session(&self) -> Option<Arc<ActiveVaultSession>> {
        self.active.read().ok().and_then(|g| g.clone())
    }

    pub fn active_db(&self) -> Option<Arc<VaultDb>> {
        self.active_session().map(|s| Arc::clone(&s.db))
    }

    pub fn require_active_db(&self) -> Result<Arc<VaultDb>, String> {
        self.active_db()
            .ok_or_else(|| "尚未打开或创建资产库，请先选择资产库文件夹".to_string())
    }

    // Keep a confirmed operation on the same active database until its transaction
    // commits; a concurrent switch must wait rather than silently act on an old vault.
    pub(super) fn with_active_db<T>(
        &self, id: &str, operation: impl FnOnce(&Arc<VaultDb>) -> Result<T, String>,
    ) -> Result<T, String> {
        let active = self.active.read().map_err(|e| e.to_string())?;
        let session = active.as_ref().filter(|s| s.db.vault_id == id)
            .ok_or_else(|| "资产库已切换".to_string())?;
        operation(&session.db)
    }

    pub fn list_vaults(&self) -> Result<(Option<String>, Vec<AssetVaultInfo>), String> {
        let active_id = self.active_db().map(|d| d.vault_id.clone());
        let reg = self
            .registry
            .lock()
            .map_err(|_| "Vault registry lock poisoned".to_string())?
            .clone();
        let mut out = Vec::with_capacity(reg.vaults.len());
        for v in reg.vaults {
            let p = Path::new(&v.dir);
            let exists = p.is_dir();
            let entry_count = if active_id.as_deref() == Some(&v.id) {
                self.active_db().map(|d| d.entry_count()).unwrap_or(0)
            } else if exists && p.join(VAULT_DB_FILENAME).exists() {
                rusqlite::Connection::open(p.join(VAULT_DB_FILENAME))
                    .ok()
                    .and_then(|c| {
                        c.query_row("SELECT COUNT(*) FROM entries", [], |r| r.get::<_, i64>(0))
                            .ok()
                    })
                    .unwrap_or(0) as u64
            } else {
                0
            };
            out.push(AssetVaultInfo {
                active: active_id.as_deref() == Some(&v.id),
                id: v.id,
                name: v.name,
                dir: v.dir,
                entry_count,
                exists,
            });
        }
        Ok((active_id, out))
    }

    pub fn create_or_open(
        &self,
        directory: &str,
        preferred_name: Option<&str>,
    ) -> Result<(AssetVaultInfo, Vec<AssetVaultInfo>, bool), String> {
        let dir = Path::new(directory.trim());
        if directory.trim().is_empty() {
            return Err("资产库路径不能为空".into());
        }
        let (db, migrated) = VaultDb::open_or_create(dir, preferred_name)?;
        let db = Arc::new(db);
        let dir_str = dir.to_string_lossy().into_owned();

        let entry = VaultRegistryEntry {
            id: db.vault_id.clone(),
            name: db.vault_name.clone(),
            dir: dir_str.clone(),
        };

        {
            let mut reg = self
                .registry
                .lock()
                .map_err(|_| "Vault registry lock poisoned".to_string())?;
            reg.vaults.retain(|v| v.id != entry.id && v.dir != entry.dir);
            reg.vaults.push(entry.clone());
            reg.active_vault_id = Some(entry.id.clone());
            Self::save_registry(&self.config_dir, &reg)?;
        }

        self.activate_db(Arc::clone(&db));
        let (_, list) = self.list_vaults()?;
        let info = list
            .iter()
            .find(|v| v.id == entry.id)
            .cloned()
            .unwrap_or(AssetVaultInfo {
                id: entry.id,
                name: entry.name,
                dir: entry.dir,
                active: true,
                entry_count: db.entry_count(),
                exists: true,
            });
        Ok((info, list, migrated))
    }

    pub fn switch_vault(&self, vault_id: &str) -> Result<(AssetVaultInfo, Vec<AssetVaultInfo>), String> {
        let target = {
            let reg = self
                .registry
                .lock()
                .map_err(|_| "Vault registry lock poisoned".to_string())?;
            reg.vaults
                .iter()
                .find(|v| v.id == vault_id)
                .cloned()
                .ok_or_else(|| format!("未找到资产库：{vault_id}"))?
        };
        let dir = Path::new(&target.dir);
        if !dir.is_dir() {
            return Err(format!("资产库目录不存在或未挂载：{}", target.dir));
        }

        let (db, _) = VaultDb::open_or_create(dir, Some(&target.name))?;
        let db = Arc::new(db);

        {
            let mut reg = self
                .registry
                .lock()
                .map_err(|_| "Vault registry lock poisoned".to_string())?;
            reg.active_vault_id = Some(db.vault_id.clone());
            Self::save_registry(&self.config_dir, &reg)?;
        }

        self.activate_db(Arc::clone(&db));
        let (_, list) = self.list_vaults()?;
        let info = list
            .iter()
            .find(|v| v.id == db.vault_id)
            .cloned()
            .ok_or_else(|| "切换资产库失败".to_string())?;
        Ok((info, list))
    }

    pub fn remove_from_list(&self, vault_id: &str) -> Result<(Option<String>, Vec<AssetVaultInfo>), String> {
        let was_active = {
            let mut reg = self
                .registry
                .lock()
                .map_err(|_| "Vault registry lock poisoned".to_string())?;
            reg.vaults.retain(|v| v.id != vault_id);
            let was_active = reg.active_vault_id.as_deref() == Some(vault_id);
            if was_active {
                reg.active_vault_id = reg.vaults.first().map(|v| v.id.clone());
            }
            Self::save_registry(&self.config_dir, &reg)?;
            was_active
        };

        if was_active {
            self.stop_active_session();
            let next_id = self
                .registry
                .lock()
                .ok()
                .and_then(|r| r.active_vault_id.clone());
            if let Some(nid) = next_id {
                let _ = self.switch_vault(&nid);
            }
        }
        self.list_vaults()
    }

    fn activate_db(&self, db: Arc<VaultDb>) {
        // Stop old watchers & background jobs atomically
        self.stop_active_session();

        // Incrementally re-queue only entries whose format gained a newer thumbnail provider
        let media_for_reset = Arc::clone(&self.media);
        let _ = db.reset_stale_thumbs_for_providers(|ext| media_for_reset.provider_signature_for_ext(ext));

        // Mount watchers for enabled watch_folder sources
        let mut watchers = std::collections::HashMap::new();
        let mut watched = Vec::new();
        if let Ok(sources) = db.list_sources() {
            for s in sources {
                if s.mode == crate::shared::domain::AssetStorageMode::Indexed && s.watch_enabled.unwrap_or(false) && s.root_path.is_some() {
                    if let Some(handle) = watch_source(&s, Arc::clone(&db), Arc::clone(&self.events), Arc::clone(&self.media)) {
                        watchers.insert(s.id.clone(), handle);
                        watched.push(s);
                    }
                }
            }
        }

        let cancel = Arc::new(AtomicBool::new(false));
        let session = Arc::new(ActiveVaultSession {
            db: Arc::clone(&db),
            cancel: cancel.clone(),
            watchers: Mutex::new(watchers),
        });
        if let Ok(mut guard) = self.active.write() {
            *guard = Some(session);
        }

        // Kick off offline volume check / missing status refresh in background
        let db_bg = Arc::clone(&db);
        let media = self.media.clone();
        let events = self.events.clone();
        std::thread::Builder::new()
            .name("asset-vault-health".into())
            .spawn(move || {
                let _ = health_check_and_relink(&db_bg, &[]);
                // Reconcile changes made while the application was closed.
                for source in watched {
                    if cancel.load(Ordering::Relaxed) { break; }
                    let _ = super::pipeline::scan_indexed_source(
                        db_bg.clone(), media.clone(), events.clone(), source,
                        format!("scan-{}", uuid::Uuid::new_v4().simple()),
                        Vec::new(), String::new(), Vec::new(), cancel.clone(),
                    );
                }
            })
            .ok();

        self.events.emit(
            events::ASSET_VAULT_VAULT_SWITCHED,
            &AssetVaultSwitchedPayload {
                vault_id: db.vault_id.clone(),
                vault_name: db.vault_name.clone(),
                vault_dir: db.vault_dir.to_string_lossy().into_owned(),
            },
        );
    }

    pub fn stop_active_session(&self) {
        if let Ok(mut guard) = self.active.write()
            && let Some(old) = guard.take()
        {
            old.cancel.store(true, Ordering::Relaxed);
        }
    }
}

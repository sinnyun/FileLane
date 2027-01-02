//! SQLite isomorphic persistence engine for the Unified Asset Vault.
//!
//! Stores unified `PublicArchive*` types across indexed retrieval columns and
//! lossless JSON extension columns, with WAL mode and FTS5 full-text search.

use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::Instant;

use rusqlite::{Connection, OptionalExtension, params, params_from_iter};
use serde::{Deserialize, Serialize};

use crate::core::public_archive::PUBLIC_ARCHIVE_FILENAME;
use crate::shared::domain::{
    AssetAnnotation, AssetDiskIdentity, AssetDominantColor, AssetOnlineStatus, AssetSourceKind,
    AssetSourceRoot, AssetStorageMode, AssetThumbState, AssetUsageProject, PublicArchiveEntry,
    PublicArchiveFileMeta, PublicArchiveKind, PublicArchiveStoreFile, SmartFolder,
    TemplateSlotDescriptor, VirtualFolder,
};
use crate::shared::protocol::{
    AssetBatchMutation, AssetFacetCount, AssetLayoutItem, AssetSourceFacet, AssetVaultFacets,
    AssetVaultQuery, AssetVirtualFolderFacet, ManageFoldersRequest, ManageSmartFoldersRequest,
};

use super::color::{
    hamming_distance_u64, nearby_buckets, oklab_delta_e_sq, parse_hex_color, parse_phash,
    srgb_to_oklab,
};

pub const VAULT_DB_FILENAME: &str = "vault.db";
pub const VAULT_MANIFEST_FILENAME: &str = "vault.json";
pub const DEFAULT_MANAGED_SOURCE_ID: &str = "managed-default";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultManifest {
    pub version: u32,
    pub vault_id: String,
    pub vault_name: String,
}

#[derive(Debug, Clone)]
pub struct NewEntryRecord {
    pub entry: PublicArchiveEntry,
    pub path_tokens: String,
}

#[derive(Debug, Clone)]
pub struct QueryLayoutResult {
    pub total_count: u64,
    pub items: Vec<AssetLayoutItem>,
    pub elapsed_ms: u64,
}

pub struct VaultDb {
    pub(super) conn: Mutex<Connection>,
    pub vault_dir: PathBuf,
    pub vault_id: String,
    pub vault_name: String,
}

fn storage_mode_str(m: AssetStorageMode) -> &'static str {
    match m {
        AssetStorageMode::Managed => "managed",
        AssetStorageMode::Indexed => "indexed",
    }
}

fn parse_storage_mode(s: &str) -> AssetStorageMode {
    match s {
        "indexed" => AssetStorageMode::Indexed,
        _ => AssetStorageMode::Managed,
    }
}

fn source_kind_str(k: AssetSourceKind) -> &'static str {
    match k {
        AssetSourceKind::Managed => "managed",
        AssetSourceKind::WatchFolder => "watch_folder",
        AssetSourceKind::Pinned => "pinned",
        AssetSourceKind::EagleLibrary => "eagle_library",
    }
}

fn parse_source_kind(s: &str) -> AssetSourceKind {
    match s {
        "watch_folder" => AssetSourceKind::WatchFolder,
        "pinned" => AssetSourceKind::Pinned,
        "eagle_library" => AssetSourceKind::EagleLibrary,
        _ => AssetSourceKind::Managed,
    }
}

fn status_str(s: AssetOnlineStatus) -> &'static str {
    match s {
        AssetOnlineStatus::Online => "online",
        AssetOnlineStatus::Offline => "offline",
        AssetOnlineStatus::Missing => "missing",
    }
}

fn parse_status(s: &str) -> AssetOnlineStatus {
    match s {
        "offline" => AssetOnlineStatus::Offline,
        "missing" => AssetOnlineStatus::Missing,
        _ => AssetOnlineStatus::Online,
    }
}

fn thumb_state_str(s: AssetThumbState) -> &'static str {
    match s {
        AssetThumbState::None => "none",
        AssetThumbState::Pending => "pending",
        AssetThumbState::Ready => "ready",
        AssetThumbState::Failed => "failed",
    }
}

fn parse_thumb_state(s: &str) -> AssetThumbState {
    match s {
        "pending" => AssetThumbState::Pending,
        "ready" => AssetThumbState::Ready,
        "failed" => AssetThumbState::Failed,
        _ => AssetThumbState::None,
    }
}

fn kind_str(k: PublicArchiveKind) -> &'static str {
    match k {
        PublicArchiveKind::Asset => "asset",
        PublicArchiveKind::Template => "template",
        PublicArchiveKind::Palette => "palette",
    }
}

fn parse_kind(s: &str) -> PublicArchiveKind {
    match s {
        "template" => PublicArchiveKind::Template,
        "palette" => PublicArchiveKind::Palette,
        _ => PublicArchiveKind::Asset,
    }
}

pub fn now_rfc3339() -> String {
    chrono::DateTime::<chrono::Utc>::from(std::time::SystemTime::now())
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

pub fn tokenize_path(path: Option<&str>, title: &str) -> String {
    let mut out = String::new();
    out.push_str(title);
    if let Some(p) = path {
        out.push(' ');
        for ch in p.chars() {
            if matches!(ch, '/' | '\\' | '_' | '-' | '.' | ':') {
                out.push(' ');
            } else {
                out.push(ch);
            }
        }
    }
    out
}

pub(super) fn escape_fts_query(raw: &str) -> Option<String> {
    let tokens: Vec<String> = raw
        .split_whitespace()
        .map(|t| t.trim_matches('"').replace('"', ""))
        .filter(|t| !t.is_empty())
        .map(|t| format!("\"{t}\"*"))
        .collect();
    if tokens.is_empty() {
        None
    } else {
        Some(tokens.join(" "))
    }
}

pub fn init_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        r#"
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        PRAGMA foreign_keys = ON;
        PRAGMA temp_store = MEMORY;
        PRAGMA cache_size = -16384;

        CREATE TABLE IF NOT EXISTS vault_meta (
            key TEXT PRIMARY KEY,
            value_json TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS sources (
            id TEXT PRIMARY KEY,
            mode TEXT NOT NULL,
            kind TEXT NOT NULL,
            name TEXT NOT NULL,
            root_path TEXT,
            volume_serial TEXT,
            watch_enabled INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS virtual_folders (
            id TEXT PRIMARY KEY,
            parent_id TEXT,
            name TEXT NOT NULL,
            sort_order INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS smart_folders (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            filter_json TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS entries (
            id TEXT PRIMARY KEY,
            source_id TEXT NOT NULL,
            storage_mode TEXT NOT NULL,
            kind TEXT NOT NULL,
            title TEXT NOT NULL,
            category TEXT NOT NULL DEFAULT '',
            collection TEXT,
            collection_path TEXT,
            source_path TEXT,
            ext TEXT NOT NULL DEFAULT '',
            is_directory INTEGER NOT NULL DEFAULT 0,
            size_bytes INTEGER NOT NULL DEFAULT 0,
            mtime_ms INTEGER NOT NULL DEFAULT 0,
            width_px INTEGER,
            height_px INTEGER,
            aspect_ratio REAL,
            duration_ms INTEGER,
            thumb_state TEXT NOT NULL DEFAULT 'none',
            thumb_key TEXT,
            thumb_provider_ver TEXT,
            rating INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'online',
            volume_serial TEXT,
            file_id TEXT,
            fast_hash TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            note TEXT,
            source_url TEXT,
            origin_project TEXT,
            file_meta_extra_json TEXT,
            template_slots_json TEXT,
            template_scanned_at TEXT,
            palette_colors_json TEXT,
            dominant_colors_json TEXT,
            extensions_json TEXT
        );

        CREATE TABLE IF NOT EXISTS entry_tags (
            entry_id TEXT NOT NULL,
            tag TEXT NOT NULL,
            PRIMARY KEY (entry_id, tag),
            FOREIGN KEY (entry_id) REFERENCES entries(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS entry_folders (
            entry_id TEXT NOT NULL,
            folder_id TEXT NOT NULL,
            PRIMARY KEY (entry_id, folder_id),
            FOREIGN KEY (entry_id) REFERENCES entries(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS entry_colors (
            entry_id TEXT NOT NULL,
            bucket INTEGER NOT NULL,
            l REAL NOT NULL,
            a REAL NOT NULL,
            b REAL NOT NULL,
            weight REAL NOT NULL,
            FOREIGN KEY (entry_id) REFERENCES entries(id) ON DELETE CASCADE
        );

        CREATE VIRTUAL TABLE IF NOT EXISTS entries_fts USING fts5(
            entry_id UNINDEXED,
            title,
            path_tokens,
            tags_text,
            note,
            ext_text
        );

        CREATE INDEX IF NOT EXISTS idx_entries_normalized_path ON entries(REPLACE(source_path, '\', '/') COLLATE NOCASE);
        CREATE INDEX IF NOT EXISTS idx_entries_source_status ON entries(source_id, status);
        CREATE INDEX IF NOT EXISTS idx_entries_mode_ext ON entries(storage_mode, ext);
        CREATE INDEX IF NOT EXISTS idx_entries_vol_file ON entries(volume_serial, file_id);
        CREATE INDEX IF NOT EXISTS idx_entries_size_hash ON entries(size_bytes, fast_hash);
        CREATE INDEX IF NOT EXISTS idx_entries_thumb_ext ON entries(thumb_state, ext);
        CREATE INDEX IF NOT EXISTS idx_entries_category ON entries(category);
        CREATE INDEX IF NOT EXISTS idx_entries_collection ON entries(collection);
        CREATE INDEX IF NOT EXISTS idx_entries_rating ON entries(rating);
        CREATE INDEX IF NOT EXISTS idx_entries_updated ON entries(updated_at);
        CREATE INDEX IF NOT EXISTS idx_entry_tags_tag ON entry_tags(tag);
        CREATE INDEX IF NOT EXISTS idx_entry_folders_folder ON entry_folders(folder_id);
        CREATE INDEX IF NOT EXISTS idx_entry_colors_bucket ON entry_colors(bucket);
        CREATE INDEX IF NOT EXISTS idx_entry_colors_entry ON entry_colors(entry_id);

        CREATE TABLE IF NOT EXISTS tag_groups (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            color TEXT,
            sort_order INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS tag_group_members (
            group_id TEXT NOT NULL,
            tag TEXT NOT NULL,
            PRIMARY KEY (group_id, tag),
            FOREIGN KEY (group_id) REFERENCES tag_groups(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_tag_group_members_tag ON tag_group_members(tag);

        CREATE TABLE IF NOT EXISTS entry_ai_index (
            entry_id TEXT PRIMARY KEY,
            thumb_key TEXT,
            l1_model_sig TEXT,
            l1_status TEXT,
            l2_model_sig TEXT,
            l2_status TEXT,
            caption TEXT,
            ocr_text TEXT,
            structured_json TEXT,
            error_msg TEXT,
            updated_at TEXT NOT NULL,
            FOREIGN KEY (entry_id) REFERENCES entries(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_ai_index_l1_status ON entry_ai_index(l1_status);
        CREATE INDEX IF NOT EXISTS idx_ai_index_l2_status ON entry_ai_index(l2_status);
        CREATE INDEX IF NOT EXISTS idx_ai_subject ON entry_ai_index(lower(json_extract(structured_json,'$.subject'))) WHERE json_valid(structured_json);
        CREATE INDEX IF NOT EXISTS idx_ai_subject_en ON entry_ai_index(lower(json_extract(structured_json,'$.subjectEn'))) WHERE json_valid(structured_json);
        CREATE INDEX IF NOT EXISTS idx_ai_content_class ON entry_ai_index(lower(json_extract(structured_json,'$.contentClass'))) WHERE json_valid(structured_json);

        CREATE TABLE IF NOT EXISTS entry_ai_provenance (
            entry_id TEXT NOT NULL,
            kind TEXT NOT NULL,
            value TEXT NOT NULL,
            source TEXT NOT NULL,
            confidence REAL NOT NULL DEFAULT 0.0,
            run_id TEXT NOT NULL,
            created_at TEXT NOT NULL,
            PRIMARY KEY (entry_id, kind, value),
            FOREIGN KEY (entry_id) REFERENCES entries(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_ai_prov_run ON entry_ai_provenance(run_id);
        CREATE INDEX IF NOT EXISTS idx_ai_prov_source ON entry_ai_provenance(source);

        CREATE TABLE IF NOT EXISTS entry_ai_suppressed (
            entry_id TEXT NOT NULL,
            kind TEXT NOT NULL,
            value TEXT NOT NULL,
            created_at TEXT NOT NULL,
            PRIMARY KEY (entry_id, kind, value),
            FOREIGN KEY (entry_id) REFERENCES entries(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS entry_embeddings (
            entry_id TEXT PRIMARY KEY,
            model_sig TEXT NOT NULL,
            dim INTEGER NOT NULL,
            vector_f16 BLOB NOT NULL,
            updated_at TEXT NOT NULL,
            FOREIGN KEY (entry_id) REFERENCES entries(id) ON DELETE CASCADE
        );

        CREATE VIRTUAL TABLE IF NOT EXISTS entries_ai_fts USING fts5(
            entry_id UNINDEXED,
            cjk_tokens
        );
        "#,
    )
    .map_err(|e| format!("初始化资产库数据库 schema 失败：{e}"))?;

    // Idempotent column migrations for existing vault.db files
    ensure_column(conn, "entries", "trashed_at", "TEXT")?;
    ensure_column(conn, "entries", "phash", "TEXT")?;
    ensure_column(conn, "entries", "ai_revision", "TEXT NOT NULL DEFAULT ''")?;
    let migration=conn.unchecked_transaction().map_err(|e|e.to_string())?;
    migration.execute_batch(include_str!("ai/schema.sql")).map_err(|e|e.to_string())?;
    migration.commit().map_err(|e|e.to_string())?;
    ensure_column(conn, "entries", "annotations_json", "TEXT")?;
    ensure_column(conn, "entries", "usage_projects_json", "TEXT")?;
    ensure_column(conn, "virtual_folders", "color", "TEXT")?;
    ensure_column(conn, "virtual_folders", "icon", "TEXT")?;
    ensure_column(conn, "virtual_folders", "auto_tags_json", "TEXT")?;
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_entries_trashed ON entries(trashed_at);
         CREATE INDEX IF NOT EXISTS idx_entries_phash ON entries(phash);",
    )
    .map_err(|e| format!("创建扩展索引失败：{e}"))?;
    Ok(())
}

fn ensure_column(conn: &Connection, table: &str, column: &str, col_type: &str) -> Result<(), String> {
    let mut stmt = conn
        .prepare(&format!("PRAGMA table_info({table})"))
        .map_err(|e| e.to_string())?;
    let exists = stmt
        .query_map([], |r| r.get::<_, String>(1))
        .map_err(|e| e.to_string())?
        .any(|r| r.map(|n| n == column).unwrap_or(false));
    drop(stmt);
    if !exists {
        conn.execute(
            &format!("ALTER TABLE {table} ADD COLUMN {column} {col_type}"),
            [],
        )
        .map_err(|e| format!("迁移 {table}.{column} 失败：{e}"))?;
    }
    Ok(())
}

impl VaultDb {
    /// Open or create a vault in `vault_dir`. If `vault.db` does not exist yet
    /// and a legacy `public-archive.json` (v1/v2) is present, it is imported
    /// automatically while leaving the legacy JSON untouched as a read-only backup.
    /// Returns `(VaultDb, migrated_legacy)`.
    pub fn open_or_create(vault_dir: &Path, preferred_name: Option<&str>) -> Result<(Self, bool), String> {
        std::fs::create_dir_all(vault_dir)
            .map_err(|e| format!("无法创建资产库目录 {}：{e}", vault_dir.display()))?;

        let manifest_path = vault_dir.join(VAULT_MANIFEST_FILENAME);
        let db_path = vault_dir.join(VAULT_DB_FILENAME);
        let is_new_db = !db_path.exists();

        let manifest = if manifest_path.exists() {
            let raw = std::fs::read_to_string(&manifest_path)
                .map_err(|e| format!("无法读取 vault.json：{e}"))?;
            serde_json::from_str::<VaultManifest>(&raw)
                .map_err(|e| format!("vault.json 格式错误：{e}"))?
        } else {
            let default_name = preferred_name
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or_else(|| {
                    vault_dir
                        .file_name()
                        .map(|n| n.to_string_lossy().into_owned())
                        .filter(|s| !s.is_empty())
                })
                .unwrap_or_else(|| "默认资产库".to_string());
            let m = VaultManifest {
                version: 3,
                vault_id: format!("vault-{}", uuid::Uuid::new_v4().simple()),
                vault_name: default_name,
            };
            let bytes = serde_json::to_vec_pretty(&m).map_err(|e| e.to_string())?;
            std::fs::write(&manifest_path, bytes)
                .map_err(|e| format!("无法写入 vault.json：{e}"))?;
            m
        };

        let conn = Connection::open(&db_path)
            .map_err(|e| format!("无法打开资产库数据库 {}：{e}", db_path.display()))?;
        conn.busy_timeout(std::time::Duration::from_secs(5))
            .map_err(|e| e.to_string())?;
        init_schema(&conn)?;

        let db = Self {
            conn: Mutex::new(conn),
            vault_dir: vault_dir.to_path_buf(),
            vault_id: manifest.vault_id.clone(),
            vault_name: manifest.vault_name.clone(),
        };

        db.set_meta("vaultId", &serde_json::json!(manifest.vault_id))?;
        db.set_meta("vaultName", &serde_json::json!(manifest.vault_name))?;
        db.ensure_default_managed_source()?;

        let mut migrated = false;
        let legacy_path = vault_dir.join(PUBLIC_ARCHIVE_FILENAME);
        if is_new_db && legacy_path.exists() {
            db.import_legacy_json(&legacy_path)?;
            migrated = true;
        }

        Ok((db, migrated))
    }

    fn ensure_default_managed_source(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        conn.execute(
            "INSERT OR IGNORE INTO sources (id, mode, kind, name, root_path, volume_serial, watch_enabled)
             VALUES (?1, 'managed', 'managed', '托管拷贝区', NULL, NULL, 0)",
            params![DEFAULT_MANAGED_SOURCE_ID],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn set_meta(&self, key: &str, value: &serde_json::Value) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let json = serde_json::to_string(value).map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO vault_meta (key, value_json) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
            params![key, json],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_meta<T: serde::de::DeserializeOwned>(&self, key: &str) -> Result<Option<T>, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let raw: Option<String> = conn
            .query_row(
                "SELECT value_json FROM vault_meta WHERE key = ?1",
                params![key],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        raw.map(|s| serde_json::from_str(&s).map_err(|e| e.to_string()))
            .transpose()
    }

    /// Import legacy `public-archive.json` (v1/v2) losslessly into SQLite.
    /// Relative v2 paths (`files/...`) are resolved against `vault_dir`.
    pub fn import_legacy_json(&self, json_path: &Path) -> Result<usize, String> {
        let bytes = std::fs::read(json_path)
            .map_err(|e| format!("无法读取旧版档案 {}：{e}", json_path.display()))?;
        let legacy: PublicArchiveStoreFile = serde_json::from_slice(&bytes)
            .map_err(|e| format!("旧版档案格式错误 {}：{e}", json_path.display()))?;

        if !legacy.groups.is_empty() {
            self.set_meta("groups", &serde_json::json!(legacy.groups))?;
        }
        if !legacy.tags.is_empty() {
            self.set_meta("tags", &serde_json::json!(legacy.tags))?;
        }
        if !legacy.updated_at.is_empty() {
            self.set_meta("updatedAt", &serde_json::json!(legacy.updated_at))?;
        }
        if let Some(ext) = &legacy.extensions {
            self.set_meta("extensions", &serde_json::Value::Object(ext.clone()))?;
        }

        let mut records = Vec::with_capacity(legacy.entries.len());
        for mut entry in legacy.entries {
            if legacy.version == 2
                && let Some(raw) = &mut entry.source_path
            {
                let rel = Path::new(raw);
                if rel.starts_with("files")
                    && rel.components().all(|c| matches!(c, Component::Normal(_)))
                {
                    *raw = self.vault_dir.join(rel).to_string_lossy().into_owned();
                }
            }
            entry.storage_mode = Some(entry.storage_mode.unwrap_or(AssetStorageMode::Managed));
            entry.source_id = Some(
                entry
                    .source_id
                    .unwrap_or_else(|| DEFAULT_MANAGED_SOURCE_ID.to_string()),
            );
            let tokens = tokenize_path(entry.source_path.as_deref(), &entry.title);
            records.push(NewEntryRecord {
                entry,
                path_tokens: tokens,
            });
        }
        let count = records.len();
        self.batch_upsert_entries(&records)?;
        Ok(count)
    }

    pub fn entry_count(&self) -> u64 {
        self.conn
            .lock()
            .ok()
            .and_then(|c| c.query_row("SELECT COUNT(*) FROM entries", [], |r| r.get::<_, i64>(0)).ok())
            .unwrap_or(0) as u64
    }

    pub fn list_sources(&self) -> Result<Vec<AssetSourceRoot>, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare("SELECT id, mode, kind, name, root_path, volume_serial, watch_enabled FROM sources ORDER BY CASE WHEN mode='managed' THEN 0 ELSE 1 END, name")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let mode_s: String = r.get(1)?;
                let kind_s: String = r.get(2)?;
                let watch: i64 = r.get(6)?;
                Ok(AssetSourceRoot {
                    id: r.get(0)?,
                    mode: parse_storage_mode(&mode_s),
                    kind: parse_source_kind(&kind_s),
                    name: r.get(3)?,
                    root_path: r.get(4)?,
                    volume_serial: r.get(5)?,
                    watch_enabled: Some(watch != 0),
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn upsert_source(&self, source: &AssetSourceRoot) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        conn.execute(
            "INSERT INTO sources (id, mode, kind, name, root_path, volume_serial, watch_enabled)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(id) DO UPDATE SET
               mode = excluded.mode,
               kind = excluded.kind,
               name = excluded.name,
               root_path = excluded.root_path,
               volume_serial = excluded.volume_serial,
               watch_enabled = excluded.watch_enabled",
            params![
                source.id,
                storage_mode_str(source.mode),
                source_kind_str(source.kind),
                source.name,
                source.root_path,
                source.volume_serial,
                if source.watch_enabled.unwrap_or(false) { 1 } else { 0 },
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub(super) fn indexed_source_exists(&self, id: &str) -> Result<bool, String> {
        let conn=self.conn.lock().map_err(|e|e.to_string())?;
        indexed_source_exists(&conn,id)
    }

    /// Remove from the index only; never touch a source's on-disk data.
    pub fn remove_source(&self, source_id: &str, remove_entries: bool) -> Result<(bool, u64), String> {
        if source_id == DEFAULT_MANAGED_SOURCE_ID {
            return Err("无法移除默认托管拷贝区".into());
        }
        let mut conn=self.conn.lock().map_err(|e|e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let source:Option<(String,String)>=tx.query_row("SELECT mode,kind FROM sources WHERE id=?",[source_id],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(|e|e.to_string())?;
        let Some((mode,kind))=source else{return Ok((false,0))};
        if mode!="indexed" || !matches!(kind.as_str(),"watch_folder"|"pinned"|"eagle_library") {
            return Err("只允许移除索引来源，不能移除托管文件来源".into());
        }
        let count:u64=tx.query_row("SELECT COUNT(*) FROM entries WHERE source_id=?",[source_id],|r|r.get(0)).map_err(|e|e.to_string())?;
        if count!=0 && !remove_entries{return Err("来源仍有索引记录，请确认移除这些索引（不会删除本地文件）".into())}
        if tx.query_row("SELECT EXISTS(SELECT 1 FROM entries WHERE source_id=? AND storage_mode!='indexed')",[source_id],|r|r.get::<_,bool>(0)).map_err(|e|e.to_string())? {
            return Err("来源含有托管记录，无法安全地移除索引".into());
        }
        // ai_remove_fulltext plus ON DELETE CASCADE clear FTS links, tags/folders/colors,
        // AI analysis/vectors/suggestions and queued jobs. No external files are altered.
        let removed=tx.execute("DELETE FROM entries WHERE source_id=?",[source_id]).map_err(|e|e.to_string())? as u64;
        if kind=="eagle_library"{super::eagle::remove_index_metadata(&tx,source_id)?;}
        tx.execute("DELETE FROM sources WHERE id=?",[source_id]).map_err(|e|e.to_string())?;
        tx.execute("DELETE FROM ai_jobs WHERE NOT EXISTS (SELECT 1 FROM ai_job_items i WHERE i.job_id=ai_jobs.id)",[]).map_err(|e|e.to_string())?;
        tx.commit().map_err(|e|e.to_string())?;
        Ok((true,removed))
    }

    // Scanning only owns disk metadata. Never replace labels or virtual folder memberships.
    pub fn merge_indexed(&self, records: &[NewEntryRecord]) -> Result<Vec<String>, String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut changed = Vec::new();
        let mut registered=HashMap::new();
        for rec in records {
            let e = &rec.entry;
            let Some(source)=e.source_id.as_deref() else {continue};
            // Source removal and batch ingestion share this same transaction lock.
            // A queued scan or watcher must never re-create entries for a retired ID.
            let live=match registered.get(source) {
                Some(live)=>*live,
                None=>{let live=indexed_source_exists(&tx,source)?; registered.insert(source,live);live}
            };
            if !live {continue}

            let Some(m) = &e.file_meta else { continue };
            let exists: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM entries WHERE id=?1)",
                [&e.id], |r| r.get(0)).map_err(|e| e.to_string())?;
            if !exists {
                upsert_entry_in_tx(&tx, e, &rec.path_tokens)?;
            } else {
                let count = tx.execute("UPDATE entries SET size_bytes=?2, mtime_ms=?3, width_px=?4,
                    height_px=?5, aspect_ratio=?6, thumb_state=?7, thumb_provider_ver=?8,
                    thumb_key=NULL, fast_hash=NULL, dominant_colors_json=NULL, updated_at=?9,
                    status='online', file_id=?10
                    WHERE id=?1 AND (size_bytes!=?2 OR mtime_ms!=?3 OR file_id IS NOT ?10)",
                    params![e.id, m.size_bytes.unwrap_or_default() as i64, m.mtime_ms.unwrap_or_default() as i64,
                        m.width_px, m.height_px, m.aspect_ratio, thumb_state_str(m.thumb_state.unwrap_or(AssetThumbState::None)),
                        m.thumb_provider_ver, e.updated_at, e.disk_identity.as_ref().and_then(|d| d.file_id.as_ref())])
                    .map_err(|e| e.to_string())?;
                if count == 0 {
                    // Coming back online or retrying a decode does not change the file.
                    let restored = tx.execute("UPDATE entries SET status='online',
                        thumb_state=CASE WHEN thumb_state='ready' THEN 'ready' ELSE ?2 END,
                        thumb_provider_ver=COALESCE(?3, thumb_provider_ver)
                        WHERE id=?1 AND (status!='online' OR thumb_state='failed'
                            OR (thumb_state='none' AND ?3 IS NOT NULL) OR (?3 IS NOT NULL AND thumb_provider_ver IS NOT ?3))",
                        params![e.id, thumb_state_str(m.thumb_state.unwrap_or(AssetThumbState::None)), m.thumb_provider_ver])
                        .map_err(|e| e.to_string())?;
                    if restored > 0 { changed.push(e.id.clone()); }
                    continue;
                }
                refresh_fts_for_entry(&tx, &e.id)?;
                tx.execute("DELETE FROM entry_colors WHERE entry_id=?1", [&e.id]).map_err(|e| e.to_string())?;
            }
            changed.push(e.id.clone());
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(changed)
    }

    pub fn batch_upsert_entries(&self, records: &[NewEntryRecord]) -> Result<usize, String> {
        if records.is_empty() {
            return Ok(0);
        }
        let mut conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        for chunk in records.chunks(1000) {
            let tx = conn.transaction().map_err(|e| e.to_string())?;
            for rec in chunk {
                upsert_entry_in_tx(&tx, &rec.entry, &rec.path_tokens)?;
            }
            tx.commit().map_err(|e| e.to_string())?;
        }
        Ok(records.len())
    }

    pub fn get_entry(&self, entry_id: &str) -> Result<Option<PublicArchiveEntry>, String> {
        let mut entries = self.fetch_window(&[entry_id.to_string()])?;
        Ok(entries.pop())
    }

    pub fn fetch_window(&self, ids: &[String]) -> Result<Vec<PublicArchiveEntry>, String> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let placeholders = std::iter::repeat_n("?", ids.len())
            .collect::<Vec<_>>()
            .join(",");

        let sql = format!(
            "SELECT id, source_id, storage_mode, kind, title, category, collection, collection_path,
                    source_path, ext, is_directory, size_bytes, mtime_ms, width_px, height_px,
                    aspect_ratio, duration_ms, thumb_state, thumb_key, thumb_provider_ver, rating,
                    status, volume_serial, file_id, fast_hash, created_at, updated_at, note,
                    source_url, origin_project, file_meta_extra_json, template_slots_json,
                    template_scanned_at, palette_colors_json, dominant_colors_json, extensions_json,
                    trashed_at, phash, annotations_json, usage_projects_json
             FROM entries WHERE id IN ({placeholders})"
        );
        let mut map: HashMap<String, PublicArchiveEntry> = HashMap::with_capacity(ids.len());
        {
            let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params_from_iter(ids.iter()), row_to_entry)
                .map_err(|e| e.to_string())?;
            for row in rows {
                let entry = row.map_err(|e| e.to_string())?;
                map.insert(entry.id.clone(), entry);
            }
        }

        // Batch-load tags
        let tag_sql = format!("SELECT entry_id, tag FROM entry_tags WHERE entry_id IN ({placeholders})");
        {
            let mut stmt = conn.prepare(&tag_sql).map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params_from_iter(ids.iter()), |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                })
                .map_err(|e| e.to_string())?;
            for row in rows {
                let (eid, tag) = row.map_err(|e| e.to_string())?;
                if let Some(e) = map.get_mut(&eid) {
                    e.tags.push(tag);
                }
            }
        }

        // Batch-load virtual folders
        let fld_sql =
            format!("SELECT entry_id, folder_id FROM entry_folders WHERE entry_id IN ({placeholders})");
        {
            let mut stmt = conn.prepare(&fld_sql).map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params_from_iter(ids.iter()), |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                })
                .map_err(|e| e.to_string())?;
            for row in rows {
                let (eid, fid) = row.map_err(|e| e.to_string())?;
                if let Some(e) = map.get_mut(&eid) {
                    e.folder_ids.get_or_insert_with(Vec::new).push(fid);
                }
            }
        }

        Ok(ids.iter().filter_map(|id| map.remove(id)).collect())
    }

    pub fn query_layout(&self, raw_query: &AssetVaultQuery) -> Result<QueryLayoutResult, String> {
        self.query_layout_with_ranked_ids(raw_query, None)
    }

    pub fn query_layout_with_ranked_ids(
        &self,
        raw_query: &AssetVaultQuery,
        ranked_ids: Option<&[String]>,
    ) -> Result<QueryLayoutResult, String> {
        self.query_layout_inner(raw_query, ranked_ids, None)
    }

    pub(super) fn search_scope(&self, query: &AssetVaultQuery) -> Result<std::collections::HashSet<String>, String> {
        let mut ids = std::collections::HashSet::new();
        let layout = self.query_layout_inner(query, None, Some(&mut ids))?;
        // Exact colour and perceptual distance checks still use the layout path.
        ids.extend(layout.items.into_iter().map(|item| item.id));
        Ok(ids)
    }

    fn query_layout_inner(
        &self,
        raw_query: &AssetVaultQuery,
        ranked_ids: Option<&[String]>,
        scope: Option<&mut std::collections::HashSet<String>>,
    ) -> Result<QueryLayoutResult, String> {
        let start = Instant::now();
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;

        // Expand smart folder filter if requested
        let mut q = raw_query.clone();
        if let Some(sf_id) = q.smart_folder_id.as_deref().filter(|s| !s.is_empty()) {
            let filter_json: Option<String> = conn
                .query_row(
                    "SELECT filter_json FROM smart_folders WHERE id = ?1",
                    params![sf_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if let Some(fj) = filter_json
                && let Ok(sf_q) = serde_json::from_str::<AssetVaultQuery>(&fj)
            {
                merge_smart_query(&mut q, &sf_q);
            }
        }

        let mut clauses: Vec<String> = Vec::new();
        let mut binds: Vec<rusqlite::types::Value> = Vec::new();

        // Trash filter: default hides trashed entries
        if q.trashed == Some(true) {
            clauses.push("e.trashed_at IS NOT NULL".into());
        } else {
            clauses.push("e.trashed_at IS NULL".into());
        }
        if q.unclassified == Some(true) {
            clauses.push("NOT EXISTS (SELECT 1 FROM entry_folders ef WHERE ef.entry_id = e.id)".into());
        }
        if q.untagged == Some(true) {
            clauses.push("NOT EXISTS (SELECT 1 FROM entry_tags et WHERE et.entry_id = e.id)".into());
        }
        if q.has_note == Some(true) {
            clauses.push("e.note IS NOT NULL AND TRIM(e.note) != ''".into());
        }
        if let Some(src) = q.source_id.as_deref().filter(|s| !s.is_empty()) {
            clauses.push("e.source_id = ?".into());
            binds.push(src.to_string().into());
        }
        if let Some(mode) = q.storage_mode {
            clauses.push("e.storage_mode = ?".into());
            binds.push(storage_mode_str(mode).to_string().into());
        }
        if let Some(st) = q.status {
            clauses.push("e.status = ?".into());
            binds.push(status_str(st).to_string().into());
        }
        if let Some(kind) = q.kind {
            clauses.push("e.kind = ?".into());
            binds.push(kind_str(kind).to_string().into());
        }
        if let Some(ext) = q.ext.as_deref().filter(|s| !s.is_empty()) {
            clauses.push("e.ext = ?".into());
            binds.push(ext.trim_start_matches('.').to_ascii_lowercase().into());
        }
        if let Some(mc) = q.media_category.as_deref().filter(|s| !s.is_empty() && *s != "all") {
            match mc {
                "palette" => clauses.push("e.kind = 'palette'".into()),
                "pdf" => clauses.push("e.ext = 'pdf'".into()),
                "image" => clauses.push("e.ext IN ('png','jpg','jpeg','webp','gif','bmp','tif','tiff','ico','avif','heic','heif')".into()),
                "video" => clauses.push("e.ext IN ('mp4','webm','mov','m4v','mkv','avi','wmv','flv')".into()),
                "audio" => clauses.push("e.ext IN ('mp3','wav','ogg','flac','m4a','aac','opus','wma')".into()),
                "design" => clauses.push("e.ext IN ('psd','psb','ai','eps','cdr','tdraw','fig','sketch','xd','afdesign','afphoto','afpub','clip','procreate','xcf','kra','svg')".into()),
                "model" => clauses.push("e.ext IN ('blend','c4d','max','ma','mb','3ds','skp','abc','usd','usda','usdc','usdz','dae','ply','3dm','step','stp','dwg','dxf','3mf','hip','zpr','ztl','spp','obj','fbx','glb','gltf','stl')".into()),
                "document" => clauses.push("e.ext IN ('doc','docx','xls','xlsx','ppt','pptx','txt','md','rtf','csv','json','xml')".into()),
                "archive" => clauses.push("e.ext IN ('zip','7z','rar','tar','gz','bz2','xz','eaglepack')".into()),
                "other" => clauses.push("e.kind != 'palette' AND e.ext NOT IN ('pdf','png','jpg','jpeg','webp','gif','bmp','tif','tiff','ico','avif','heic','heif','mp4','webm','mov','m4v','mkv','avi','wmv','flv','mp3','wav','ogg','flac','m4a','aac','opus','wma','psd','psb','ai','eps','cdr','tdraw','fig','sketch','xd','afdesign','afphoto','afpub','clip','procreate','xcf','kra','svg','blend','c4d','max','ma','mb','3ds','skp','abc','usd','usda','usdc','usdz','dae','ply','3dm','step','stp','dwg','dxf','3mf','hip','zpr','ztl','spp','obj','fbx','glb','gltf','stl','doc','docx','xls','xlsx','ppt','pptx','txt','md','rtf','csv','json','xml','zip','7z','rar','tar','gz','bz2','xz','eaglepack')".into()),
                _ => {}
            }
        }
        if let Some(col) = q.collection.as_deref().filter(|s| !s.is_empty()) {
            clauses.push("e.collection = ?".into());
            binds.push(col.to_string().into());
        }
        if let Some(cat) = q.category.as_deref() {
            clauses.push("e.category = ?".into());
            if q.confirmed_only==Some(true){clauses.push("NOT EXISTS(SELECT 1 FROM entry_ai_provenance p WHERE p.entry_id=e.id AND p.kind='category' AND p.value=e.category)".into())}
            binds.push(cat.to_string().into());
        }
        if let Some(min_r) = q.min_rating.filter(|r| *r > 0) {
            clauses.push("e.rating >= ?".into());
            binds.push((min_r as i64).into());
        }
        if let Some(v) = q.min_width_px {
            clauses.push("e.width_px >= ?".into());
            binds.push((v as i64).into());
        }
        if let Some(v) = q.max_width_px {
            clauses.push("e.width_px <= ?".into());
            binds.push((v as i64).into());
        }
        if let Some(v) = q.min_height_px {
            clauses.push("e.height_px >= ?".into());
            binds.push((v as i64).into());
        }
        if let Some(v) = q.max_height_px {
            clauses.push("e.height_px <= ?".into());
            binds.push((v as i64).into());
        }
        if let Some(v) = q.min_size_bytes {
            clauses.push("e.size_bytes >= ?".into());
            binds.push((v as i64).into());
        }
        if let Some(v) = q.max_size_bytes {
            clauses.push("e.size_bytes <= ?".into());
            binds.push((v as i64).into());
        }
        let date_col = if q.date_field.as_deref() == Some("createdAt") {
            "e.created_at"
        } else {
            "e.updated_at"
        };
        if let Some(from) = q.date_from.as_deref().filter(|s| !s.is_empty()) {
            clauses.push(format!("{date_col} >= ?"));
            binds.push(from.to_string().into());
        }
        if let Some(to) = q.date_to.as_deref().filter(|s| !s.is_empty()) {
            clauses.push(format!("{date_col} <= ?"));
            binds.push(format!("{}Z", to.trim_end_matches('Z')).into());
        }
        if let Some(domain) = q.source_domain.as_deref().filter(|s| !s.is_empty()) {
            clauses.push("e.source_url LIKE ?".into());
            binds.push(format!("%{domain}%").into());
        }
        if let Some(folder_id) = q.folder_id.as_deref().filter(|s| !s.is_empty()) {
            if q.include_subfolders == Some(false) {
                clauses.push(
                    "EXISTS (SELECT 1 FROM entry_folders ef WHERE ef.entry_id = e.id AND ef.folder_id = ?)"
                        .into(),
                );
                binds.push(folder_id.to_string().into());
            } else {
                let descendants = collect_folder_descendants(&conn, folder_id)?;
                let ph = std::iter::repeat_n("?", descendants.len())
                    .collect::<Vec<_>>()
                    .join(",");
                clauses.push(format!(
                    "EXISTS (SELECT 1 FROM entry_folders ef WHERE ef.entry_id = e.id AND ef.folder_id IN ({ph}))"
                ));
                for d in descendants {
                    binds.push(d.into());
                }
            }
        }
        let confirmed=if q.confirmed_only==Some(true){" AND NOT EXISTS(SELECT 1 FROM entry_ai_provenance p WHERE p.entry_id=e.id AND p.kind='tag' AND p.value=et.tag)"}else{""};
        if !q.tags.is_empty() {
            let is_or = q.tag_mode.as_deref() == Some("or");
            if is_or {
                let ph = std::iter::repeat_n("?", q.tags.len())
                    .collect::<Vec<_>>()
                    .join(",");
                clauses.push(format!(
                    "EXISTS (SELECT 1 FROM entry_tags et WHERE et.entry_id = e.id AND et.tag IN ({ph}){confirmed})"
                ));
                for t in &q.tags {
                    binds.push(t.clone().into());
                }
            } else {
                for t in &q.tags {
                    clauses.push(
                        format!("EXISTS (SELECT 1 FROM entry_tags et WHERE et.entry_id = e.id AND et.tag = ?{confirmed})"),
                    );
                    binds.push(t.clone().into());
                }
            }
        }
        for ex_tag in &q.exclude_tags {
            clauses.push(
                format!("NOT EXISTS (SELECT 1 FROM entry_tags et WHERE et.entry_id = e.id AND et.tag = ?{confirmed})"),
            );
            binds.push(ex_tag.clone().into());
        }
        if let Some(aspect) = q.aspect_filter.as_deref() {
            match aspect {
                "landscape" => clauses.push("e.aspect_ratio IS NOT NULL AND e.aspect_ratio > 1.15".into()),
                "portrait" => clauses.push("e.aspect_ratio IS NOT NULL AND e.aspect_ratio < 0.85".into()),
                "square" => clauses.push("e.aspect_ratio IS NOT NULL AND e.aspect_ratio >= 0.85 AND e.aspect_ratio <= 1.15".into()),
                _ => {}
            }
        }
        if let Some(filter)=q.ai_attribute.as_deref().map(str::trim).filter(|s|!s.is_empty()) {
            let (key,val)=filter.split_once([':', '：']).unwrap_or(("",filter));
            let field=match key.trim() {
                "风格"=>"style","构图"=>"composition","材质"=>"materials","用途"=>"useCase","氛围"=>"mood",
                "内容分类"=>"contentClass","英文主体"=>"subjectEn","主体"=>"subject","光线"=>"lighting","排版"=>"typography", k=>k
            };
            clauses.push("EXISTS (SELECT 1 FROM entry_ai_index ai, json_each(CASE WHEN json_valid(ai.structured_json) THEN ai.structured_json ELSE '{}' END) j
                WHERE ai.entry_id=e.id AND (?='' OR j.key=?) AND instr(lower(CAST(j.value AS TEXT)),lower(?))>0)".into());
            binds.extend([field.to_owned().into(),field.to_owned().into(),val.trim().to_string().into()]);
        }
        if let Some(ai_st) = q.ai_status.as_deref().filter(|s| !s.is_empty() && *s != "all") {
            match ai_st {
                "indexed" => clauses.push(
                    "EXISTS (SELECT 1 FROM entry_ai_index ai WHERE ai.entry_id = e.id AND (ai.l1_status = 'ready' OR ai.l2_status = 'ready'))"
                        .into(),
                ),
                "unindexed" => clauses.push(
                    "NOT EXISTS (SELECT 1 FROM entry_ai_index ai WHERE ai.entry_id = e.id AND (ai.l1_status = 'ready' OR ai.l2_status = 'ready'))"
                        .into(),
                ),
                "l1_only" => clauses.push(
                    "EXISTS (SELECT 1 FROM entry_ai_index ai WHERE ai.entry_id = e.id AND ai.l1_status = 'ready' AND COALESCE(ai.l2_status, '') != 'ready')"
                        .into(),
                ),
                "l2_ready" => clauses.push(
                    "EXISTS (SELECT 1 FROM entry_ai_index ai WHERE ai.entry_id = e.id AND ai.l2_status = 'ready')"
                        .into(),
                ),
                "image_ready" | "text_ready" => {
                    clauses.push("EXISTS (SELECT 1 FROM ai_vectors v WHERE v.entry_id=e.id AND v.kind=? AND v.input_version!='legacy')".into());
                    binds.push(if ai_st == "image_ready" { "image" } else { "text" }.to_owned().into());
                }
                "ocr_ready" => clauses.push(
                    "EXISTS (SELECT 1 FROM ai_stages s WHERE s.entry_id=e.id AND s.stage='ocr' AND s.status='ready')".into(),
                ),
                "review" => clauses.push(
                    "EXISTS (SELECT 1 FROM ai_suggestions s WHERE s.entry_id=e.id)".into(),
                ),
                "stale" => clauses.push(
                    "EXISTS (SELECT 1 FROM ai_stages s WHERE s.entry_id=e.id AND s.status='stale')".into(),
                ),
                "failed" => clauses.push(
                    "EXISTS (SELECT 1 FROM ai_stages ai WHERE ai.entry_id=e.id AND ai.status='failed')"
                        .into(),
                ),
                _ => {}
            }
        }
        if let Some(ids) = ranked_ids {
            if ids.is_empty() {
                return Ok(QueryLayoutResult {
                    total_count: 0,
                    items: Vec::new(),
                    elapsed_ms: start.elapsed().as_millis() as u64,
                });
            }
            let ph = std::iter::repeat_n("?", ids.len())
                .collect::<Vec<_>>()
                .join(",");
            clauses.push(format!("e.id IN ({ph})"));
            for id in ids {
                binds.push(id.clone().into());
            }
        } else if let Some(raw_text) = q.query.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let fts_q = escape_fts_query(raw_text);
            let ai_q = super::ai::vector::escape_ai_fts_query(raw_text);
            match (fts_q, ai_q) {
                (Some(fq), Some(aq)) => {
                    clauses.push(
                        "(e.id IN (SELECT entry_id FROM entries_fts WHERE entries_fts MATCH ?) OR e.id IN (SELECT entry_id FROM entries_ai_fts WHERE entries_ai_fts MATCH ?))"
                            .into(),
                    );
                    binds.push(fq.into());
                    binds.push(aq.into());
                }
                (Some(fq), None) => {
                    clauses.push(
                        "e.id IN (SELECT entry_id FROM entries_fts WHERE entries_fts MATCH ?)"
                            .into(),
                    );
                    binds.push(fq.into());
                }
                (None, Some(aq)) => {
                    clauses.push(
                        "e.id IN (SELECT entry_id FROM entries_ai_fts WHERE entries_ai_fts MATCH ?)"
                            .into(),
                    );
                    binds.push(aq.into());
                }
                (None, None) => {}
            }
        }

        // Visual similarity search by dHash (with OKLab color fallback)
        let similar_target: Option<(String, Option<u64>, Option<Vec<AssetDominantColor>>)> =
            if let Some(ref_id) = q.similar_to_entry_id.as_deref().filter(|s| !s.is_empty()) {
                let row: Option<(Option<String>, Option<String>)> = conn
                    .query_row(
                        "SELECT phash, dominant_colors_json FROM entries WHERE id = ?1",
                        params![ref_id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                row.map(|(ph, cj)| {
                    (
                        ref_id.to_string(),
                        ph.as_deref().and_then(parse_phash),
                        cj.and_then(|s| serde_json::from_str::<Vec<AssetDominantColor>>(&s).ok()),
                    )
                })
            } else {
                None
            };
        let similar_max_dist = q.similar_max_distance.unwrap_or(14);

        let target_color = q
            .color_hex
            .as_deref()
            .and_then(parse_hex_color)
            .map(|(r, g, b)| srgb_to_oklab(r, g, b));
        let tolerance = q.color_tolerance.unwrap_or(0.22).clamp(0.05, 0.8);
        let tolerance_sq = tolerance * tolerance;

        if let Some(lab) = target_color {
            let radius = if tolerance <= 0.14 { 1 } else if tolerance <= 0.30 { 2 } else { 3 };
            let buckets = nearby_buckets(lab[0], lab[1], lab[2], radius);
            if !buckets.is_empty() {
                let ph = std::iter::repeat_n("?", buckets.len())
                    .collect::<Vec<_>>()
                    .join(",");
                clauses.push(format!(
                    "EXISTS (SELECT 1 FROM entry_colors ec WHERE ec.entry_id = e.id AND ec.bucket IN ({ph}))"
                ));
                for bk in buckets {
                    binds.push((bk as i64).into());
                }
            }
        }

        let where_sql = if clauses.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", clauses.join(" AND "))
        };

        let dir = if q.sort_dir.as_deref() == Some("asc") {
            "ASC"
        } else {
            "DESC"
        };
        let order_sql = match q.sort_by.as_deref() {
            Some("title") => format!("ORDER BY e.title COLLATE NOCASE {dir}"),
            Some("sizeBytes") => format!("ORDER BY e.size_bytes {dir}"),
            Some("rating") => format!("ORDER BY e.rating {dir}, e.updated_at DESC"),
            Some("createdAt") => format!("ORDER BY e.created_at {dir}"),
            _ => format!("ORDER BY e.updated_at {dir}, e.id ASC"),
        };

        let need_colors = target_color.is_some() || similar_target.is_some();
        if !need_colors && let Some(ids) = scope {
            let mut stmt = conn.prepare(&format!("SELECT e.id FROM entries e {where_sql}"))
                .map_err(|e| e.to_string())?;
            for row in stmt.query_map(params_from_iter(binds), |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())? {
                ids.insert(row.map_err(|e| e.to_string())?);
            }
            return Ok(QueryLayoutResult {
                total_count: ids.len() as u64, items: Vec::new(),
                elapsed_ms: start.elapsed().as_millis() as u64,
            });
        }
        let select_cols = if need_colors {
            "e.id, e.aspect_ratio, e.thumb_state, e.is_directory, e.ext, e.kind, e.storage_mode, e.status, e.thumb_key, e.updated_at, e.dominant_colors_json, e.thumb_provider_ver, e.phash"
        } else {
            "e.id, e.aspect_ratio, e.thumb_state, e.is_directory, e.ext, e.kind, e.storage_mode, e.status, e.thumb_key, e.updated_at, NULL, e.thumb_provider_ver, NULL"
        };
        let sql = format!("SELECT {select_cols} FROM entries e {where_sql} {order_sql}");
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let mut scored: Vec<(f32, AssetLayoutItem)> = Vec::new();
        let rows = stmt
            .query_map(params_from_iter(binds), |r| {
                let ar: Option<f64> = r.get(1)?;
                let ts: String = r.get(2)?;
                let is_dir: i64 = r.get(3)?;
                let ext: String = r.get(4)?;
                let kind_s: String = r.get(5)?;
                let mode_s: String = r.get(6)?;
                let st_s: String = r.get(7)?;
                let thumb_key: Option<String> = r.get(8)?;
                let updated_at: String = r.get(9)?;
                let colors_json: Option<String> = r.get(10)?;
                let phash: Option<String> = r.get(12)?;
                Ok((
                    AssetLayoutItem {
                        id: r.get(0)?,
                        aspect_ratio: ar.unwrap_or(1.3333).clamp(0.25, 4.0),
                        thumb_state: parse_thumb_state(&ts),
                        is_dir: is_dir != 0,
                        ext,
                        kind: parse_kind(&kind_s),
                        storage_mode: parse_storage_mode(&mode_s),
                        status: parse_status(&st_s),
                        thumb_key,
                        thumb_provider_ver: r.get(11)?,
                        rev: updated_at,
                    },
                    colors_json,
                    phash,
                ))
            })
            .map_err(|e| e.to_string())?;

        for row in rows {
            let (item, colors_json, phash) = row.map_err(|e| e.to_string())?;
            if let Some((ref ref_id, ref_hash, ref ref_colors)) = similar_target {
                if item.id == *ref_id {
                    scored.push((-1.0, item));
                    continue;
                }
                if let (Some(h1), Some(h2)) = (ref_hash, phash.as_deref().and_then(parse_phash)) {
                    let dist = hamming_distance_u64(h1, h2);
                    if dist <= similar_max_dist {
                        scored.push((dist as f32, item));
                    }
                    continue;
                }
                // Fallback to OKLab primary color similarity if hash missing
                if let (Some(rc), Some(cj)) = (ref_colors.as_ref().and_then(|v| v.first()), colors_json)
                    && let Ok(cols) = serde_json::from_str::<Vec<AssetDominantColor>>(&cj)
                    && let Some(best_d) = cols.iter().map(|c| oklab_delta_e_sq(c.lab, rc.lab)).reduce(f32::min)
                    && best_d <= 0.06
                {
                    scored.push((100.0 + best_d * 100.0, item));
                }
                continue;
            }
            if let Some(target_lab) = target_color {
                let mut best = f32::INFINITY;
                if let Some(cj) = colors_json
                    && let Ok(cols) = serde_json::from_str::<Vec<AssetDominantColor>>(&cj)
                {
                    for c in cols {
                        let d = oklab_delta_e_sq(c.lab, target_lab);
                        // Favor dominant matches slightly
                        let weighted = d / (0.65 + c.weight.clamp(0.0, 1.0) * 0.7);
                        if weighted < best {
                            best = weighted;
                        }
                    }
                }
                if best <= tolerance_sq {
                    scored.push((best, item));
                }
            } else {
                scored.push((0.0, item));
            }
        }

        if similar_target.is_some()
            || (target_color.is_some() && q.sort_by.as_deref().is_none_or(|s| s == "color" || s == "updatedAt"))
        {
            scored.sort_by(|a, b| a.0.total_cmp(&b.0));
        }

        let mut items: Vec<AssetLayoutItem> = scored.into_iter().map(|(_, it)| it).collect();
        if let Some(ids) = ranked_ids {
            let rank_map: HashMap<&str, usize> = ids
                .iter()
                .enumerate()
                .map(|(i, id)| (id.as_str(), i))
                .collect();
            items.sort_by_key(|it| rank_map.get(it.id.as_str()).copied().unwrap_or(usize::MAX));
        }
        let total_count = items.len() as u64;
        Ok(QueryLayoutResult {
            total_count,
            items,
            elapsed_ms: start.elapsed().as_millis() as u64,
        })
    }

    pub fn get_facets(&self) -> Result<AssetVaultFacets, String> {
        let sources_raw = self.list_sources()?;
        let virtual_folders_raw = self.list_virtual_folders()?;
        let mut smart_folders = self.list_smart_folders()?;
        let tag_groups = self.list_tag_groups()?;

        // Evaluate smart folder counts before taking conn lock
        for sf in &mut smart_folders {
            if let Ok(sf_q) = serde_json::from_value::<AssetVaultQuery>(sf.filter.clone())
                && let Ok(res) = self.query_layout(&sf_q)
            {
                sf.count = Some(res.total_count);
            }
        }

        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;

        let (total_count, total_bytes): (i64, i64) = conn
            .query_row(
                "SELECT COUNT(*), COALESCE(SUM(size_bytes), 0) FROM entries WHERE trashed_at IS NULL",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|e| e.to_string())?;

        let unclassified_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM entries e WHERE e.trashed_at IS NULL AND NOT EXISTS (SELECT 1 FROM entry_folders ef WHERE ef.entry_id = e.id)",
                [],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        let untagged_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM entries e WHERE e.trashed_at IS NULL AND NOT EXISTS (SELECT 1 FROM entry_tags et WHERE et.entry_id = e.id)",
                [],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        let trashed_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM entries WHERE trashed_at IS NOT NULL",
                [],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;

        let src_counts = query_count_map(&conn, "SELECT source_id, COUNT(*) FROM entries WHERE trashed_at IS NULL GROUP BY source_id")?;
        let sources = sources_raw
            .into_iter()
            .map(|s| {
                let count = *src_counts.get(&s.id).unwrap_or(&0);
                AssetSourceFacet { source: s, count }
            })
            .collect();

        let fld_counts = query_count_map(
            &conn,
            "SELECT ef.folder_id, COUNT(*) FROM entry_folders ef JOIN entries e ON e.id = ef.entry_id WHERE e.trashed_at IS NULL GROUP BY ef.folder_id",
        )?;
        let virtual_folders = virtual_folders_raw
            .into_iter()
            .map(|f| {
                let count = *fld_counts.get(&f.id).unwrap_or(&0);
                AssetVirtualFolderFacet { folder: f, count }
            })
            .collect();

        let collections = query_facet_list(
            &conn,
            "SELECT collection, COUNT(*) FROM entries WHERE trashed_at IS NULL AND collection IS NOT NULL AND collection != '' GROUP BY collection ORDER BY COUNT(*) DESC, collection ASC",
        )?;
        let categories = query_facet_list(
            &conn,
            "SELECT category, COUNT(*) FROM entries WHERE trashed_at IS NULL GROUP BY category ORDER BY COUNT(*) DESC, category ASC",
        )?;
        let tags = query_facet_list(
            &conn,
            "SELECT et.tag, COUNT(*) FROM entry_tags et JOIN entries e ON e.id = et.entry_id WHERE e.trashed_at IS NULL GROUP BY et.tag ORDER BY COUNT(*) DESC, et.tag ASC",
        )?;
        let exts = query_facet_list(
            &conn,
            "SELECT ext, COUNT(*) FROM entries WHERE trashed_at IS NULL AND ext != '' GROUP BY ext ORDER BY COUNT(*) DESC, ext ASC LIMIT 80",
        )?;
        let kinds = query_facet_list(
            &conn,
            "SELECT kind, COUNT(*) FROM entries WHERE trashed_at IS NULL GROUP BY kind ORDER BY COUNT(*) DESC",
        )?;
        let statuses = query_facet_list(
            &conn,
            "SELECT status, COUNT(*) FROM entries WHERE trashed_at IS NULL GROUP BY status",
        )?;
        let storage_modes = query_facet_list(
            &conn,
            "SELECT storage_mode, COUNT(*) FROM entries WHERE trashed_at IS NULL GROUP BY storage_mode",
        )?;

        // Aggregate source domains
        let mut domain_counts: HashMap<String, u64> = HashMap::new();
        {
            let mut stmt = conn
                .prepare("SELECT source_url FROM entries WHERE trashed_at IS NULL AND source_url IS NOT NULL AND TRIM(source_url) != ''")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            for row in rows {
                if let Ok(url) = row
                    && let Some(host) = extract_url_host(&url)
                {
                    *domain_counts.entry(host).or_insert(0) += 1;
                }
            }
        }
        let mut source_domains: Vec<AssetFacetCount> = domain_counts
            .into_iter()
            .map(|(key, count)| AssetFacetCount { key, label: None, count })
            .collect();
        source_domains.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.key.cmp(&b.key)));
        source_domains.truncate(50);

        Ok(AssetVaultFacets {
            vault_id: self.vault_id.clone(),
            vault_name: self.vault_name.clone(),
            vault_dir: self.vault_dir.to_string_lossy().into_owned(),
            total_count: total_count as u64,
            total_bytes: total_bytes.max(0) as u64,
            sources,
            virtual_folders,
            smart_folders,
            collections,
            categories,
            tags,
            exts,
            kinds,
            statuses,
            storage_modes,
            unclassified_count: unclassified_count.max(0) as u64,
            untagged_count: untagged_count.max(0) as u64,
            trashed_count: trashed_count.max(0) as u64,
            tag_groups,
            source_domains,
        })
    }

    pub fn list_virtual_folders(&self) -> Result<Vec<VirtualFolder>, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare("SELECT id, parent_id, name, sort_order, color, icon, auto_tags_json FROM virtual_folders ORDER BY sort_order ASC, name COLLATE NOCASE ASC")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let auto_json: Option<String> = r.get(6)?;
                let auto_tags = auto_json
                    .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
                    .unwrap_or_default();
                Ok(VirtualFolder {
                    id: r.get(0)?,
                    parent_id: r.get(1)?,
                    name: r.get(2)?,
                    order: r.get(3)?,
                    color: r.get(4)?,
                    icon: r.get(5)?,
                    auto_tags,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn manage_folders(&self, req: &ManageFoldersRequest) -> Result<Vec<VirtualFolder>, String> {
        {
            let mut conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
            let tx = conn.transaction().map_err(|e| e.to_string())?;
            match req.action.as_str() {
                "create" => {
                    let name = req.name.as_deref().map(str::trim).filter(|s| !s.is_empty())
                        .ok_or("文件夹名称不能为空")?;
                    let id = req.id.clone().filter(|s| !s.trim().is_empty())
                        .unwrap_or_else(|| format!("fld-{}", uuid::Uuid::new_v4().simple()));
                    let order = req.order.unwrap_or(0);
                    let auto_json = req
                        .auto_tags
                        .as_ref()
                        .map(serde_json::to_string)
                        .transpose()
                        .map_err(|e| e.to_string())?;
                    tx.execute(
                        "INSERT INTO virtual_folders (id, parent_id, name, sort_order, color, icon, auto_tags_json) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                        params![id, req.parent_id, name, order, req.color, req.icon, auto_json],
                    )
                    .map_err(|e| e.to_string())?;
                }
                "rename" => {
                    let id = req.id.as_deref().ok_or("缺少文件夹 ID")?;
                    let name = req.name.as_deref().map(str::trim).filter(|s| !s.is_empty())
                        .ok_or("文件夹名称不能为空")?;
                    tx.execute(
                        "UPDATE virtual_folders SET name = ?1 WHERE id = ?2",
                        params![name, id],
                    )
                    .map_err(|e| e.to_string())?;
                }
                "update" => {
                    let id = req.id.as_deref().ok_or("缺少文件夹 ID")?;
                    if let Some(name) = req.name.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                        tx.execute(
                            "UPDATE virtual_folders SET name = ?1 WHERE id = ?2",
                            params![name, id],
                        )
                        .map_err(|e| e.to_string())?;
                    }
                    if let Some(color) = &req.color {
                        let val = if color.trim().is_empty() { None } else { Some(color.trim()) };
                        tx.execute(
                            "UPDATE virtual_folders SET color = ?1 WHERE id = ?2",
                            params![val, id],
                        )
                        .map_err(|e| e.to_string())?;
                    }
                    if let Some(icon) = &req.icon {
                        let val = if icon.trim().is_empty() { None } else { Some(icon.trim()) };
                        tx.execute(
                            "UPDATE virtual_folders SET icon = ?1 WHERE id = ?2",
                            params![val, id],
                        )
                        .map_err(|e| e.to_string())?;
                    }
                    if let Some(auto_tags) = &req.auto_tags {
                        let cleaned: Vec<String> = auto_tags
                            .iter()
                            .map(|t| t.trim().to_string())
                            .filter(|t| !t.is_empty())
                            .collect();
                        let json = serde_json::to_string(&cleaned).map_err(|e| e.to_string())?;
                        tx.execute(
                            "UPDATE virtual_folders SET auto_tags_json = ?1 WHERE id = ?2",
                            params![json, id],
                        )
                        .map_err(|e| e.to_string())?;
                    }
                }
                "move" => {
                    let id = req.id.as_deref().ok_or("缺少文件夹 ID")?;
                    if let Some(target_parent) = req.parent_id.as_deref() {
                        if target_parent == id {
                            return Err("不能将文件夹移动到自身之下".into());
                        }
                        let descendants = collect_folder_descendants(&tx, id)?;
                        if descendants.iter().any(|d| d == target_parent) {
                            return Err("不能将文件夹移动到其子文件夹之下".into());
                        }
                    }
                    tx.execute(
                        "UPDATE virtual_folders SET parent_id = ?1, sort_order = COALESCE(?2, sort_order) WHERE id = ?3",
                        params![req.parent_id, req.order, id],
                    )
                    .map_err(|e| e.to_string())?;
                }
                "delete" => {
                    let id = req.id.as_deref().ok_or("缺少文件夹 ID")?;
                    let descendants = collect_folder_descendants(&tx, id)?;
                    for fid in descendants {
                        tx.execute("DELETE FROM entry_folders WHERE folder_id = ?1", params![fid])
                            .map_err(|e| e.to_string())?;
                        tx.execute("DELETE FROM virtual_folders WHERE id = ?1", params![fid])
                            .map_err(|e| e.to_string())?;
                    }
                }
                other => return Err(format!("不支持的文件夹操作：{other}")),
            }
            tx.commit().map_err(|e| e.to_string())?;
        }
        self.list_virtual_folders()
    }

    pub fn list_smart_folders(&self) -> Result<Vec<SmartFolder>, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare("SELECT id, name, filter_json FROM smart_folders ORDER BY name COLLATE NOCASE ASC")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let raw: String = r.get(2)?;
                let filter = serde_json::from_str(&raw).unwrap_or(serde_json::json!({}));
                Ok(SmartFolder {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    filter,
                    count: None,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn manage_smart_folders(&self, req: &ManageSmartFoldersRequest) -> Result<Vec<SmartFolder>, String> {
        {
            let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
            match req.action.as_str() {
                "upsert" => {
                    let name = req.name.as_deref().map(str::trim).filter(|s| !s.is_empty())
                        .ok_or("智能文件夹名称不能为空")?;
                    let id = req.id.clone().filter(|s| !s.trim().is_empty())
                        .unwrap_or_else(|| format!("sf-{}", uuid::Uuid::new_v4().simple()));
                    if req.filter.as_ref().and_then(|f|f.get("referenceImageBase64")).is_some_and(|v|!v.is_null()){
                        return Err("参考图不能保存到智能文件夹".into());
                    }
                    let filter_json = serde_json::to_string(
                        req.filter.as_ref().unwrap_or(&serde_json::json!({})),
                    )
                    .map_err(|e| e.to_string())?;
                    conn.execute(
                        "INSERT INTO smart_folders (id, name, filter_json) VALUES (?1, ?2, ?3)
                         ON CONFLICT(id) DO UPDATE SET name = excluded.name, filter_json = excluded.filter_json",
                        params![id, name, filter_json],
                    )
                    .map_err(|e| e.to_string())?;
                }
                "delete" => {
                    let id = req.id.as_deref().ok_or("缺少智能文件夹 ID")?;
                    conn.execute("DELETE FROM smart_folders WHERE id = ?1", params![id])
                        .map_err(|e| e.to_string())?;
                }
                other => return Err(format!("不支持的智能文件夹操作：{other}")),
            }
        }
        self.list_smart_folders()
    }

    /// Apply batch metadata mutations or remove entries from the vault index.
    /// IMPORTANT: Removing indexed entries NEVER deletes files from disk.
    pub fn batch_mutate(&self, req: &AssetBatchMutation) -> Result<(u64, u64), String> {
        if req.ids.is_empty() {
            return Ok((0, 0));
        }
        let now = now_rfc3339();
        let mut conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;

        if req.remove_from_vault.unwrap_or(false) {
            let mut removed = 0u64;
            for id in &req.ids {
                tx.execute("DELETE FROM entries_fts WHERE entry_id = ?1", params![id])
                    .map_err(|e| e.to_string())?;
                tx.execute("DELETE FROM entries_ai_fts WHERE entry_id = ?1", params![id])
                    .map_err(|e| e.to_string())?;
                removed += tx
                    .execute("DELETE FROM entries WHERE id = ?1", params![id])
                    .map_err(|e| e.to_string())? as u64;
            }
            tx.commit().map_err(|e| e.to_string())?;
            return Ok((0, removed));
        }

        let mut updated = 0u64;
        for id in &req.ids {
            let mut changed = false;
            if let Some(cat) = &req.category {
                tx.execute("INSERT OR IGNORE INTO entry_ai_suppressed(entry_id,kind,value,created_at)
                    SELECT entry_id,kind,value,?2 FROM entry_ai_provenance WHERE entry_id=?1 AND kind='category' AND value!=?3",
                    params![id,now,cat]).map_err(|e|e.to_string())?;
                tx.execute("DELETE FROM entry_ai_provenance WHERE entry_id=?1 AND kind='category'",[id]).map_err(|e|e.to_string())?;
                tx.execute(
                    "UPDATE entries SET category = ?1, updated_at = ?2 WHERE id = ?3",
                    params![cat, now, id],
                )
                .map_err(|e| e.to_string())?;
                changed = true;
            }
            if let Some(rating) = req.rating {
                let r = rating.min(5) as i64;
                tx.execute(
                    "UPDATE entries SET rating = ?1, updated_at = ?2 WHERE id = ?3",
                    params![r, now, id],
                )
                .map_err(|e| e.to_string())?;
                changed = true;
            }
            if let Some(note) = &req.note {
                tx.execute(
                    "UPDATE entries SET note = ?1, updated_at = ?2 WHERE id = ?3",
                    params![note, now, id],
                )
                .map_err(|e| e.to_string())?;
                changed = true;
            }
            if let Some(url) = &req.source_url {
                tx.execute(
                    "UPDATE entries SET source_url = ?1, updated_at = ?2 WHERE id = ?3",
                    params![url, now, id],
                )
                .map_err(|e| e.to_string())?;
                changed = true;
            }
            if let Some(col) = &req.collection {
                tx.execute(
                    "UPDATE entries SET collection = ?1, updated_at = ?2 WHERE id = ?3",
                    params![col, now, id],
                )
                .map_err(|e| e.to_string())?;
                changed = true;
            }
            if let Some(add_tags) = &req.add_tags {
                for t in add_tags.iter().map(|s| s.trim()).filter(|s| !s.is_empty()) {
                    tx.execute(
                        "INSERT OR IGNORE INTO entry_tags (entry_id, tag) VALUES (?1, ?2)",
                        params![id, t],
                    )
                    .map_err(|e| e.to_string())?;
                    // Promote to manual tag: clear AI provenance and suppression
                    tx.execute(
                        "DELETE FROM entry_ai_provenance WHERE entry_id = ?1 AND kind = 'tag' AND value = ?2",
                        params![id, t],
                    )
                    .map_err(|e| e.to_string())?;
                    tx.execute(
                        "DELETE FROM entry_ai_suppressed WHERE entry_id = ?1 AND kind = 'tag' AND value = ?2",
                        params![id, t],
                    )
                    .map_err(|e| e.to_string())?;
                    changed = true;
                }
            }
            if let Some(rem_tags) = &req.remove_tags {
                for t in rem_tags {
                    let was_ai = tx
                        .execute(
                            "DELETE FROM entry_ai_provenance WHERE entry_id = ?1 AND kind = 'tag' AND value = ?2",
                            params![id, t],
                        )
                        .map_err(|e| e.to_string())?
                        > 0;
                    if was_ai {
                        tx.execute(
                            "INSERT OR IGNORE INTO entry_ai_suppressed (entry_id, kind, value, created_at) VALUES (?1, 'tag', ?2, ?3)",
                            params![id, t, now],
                        )
                        .map_err(|e| e.to_string())?;
                    }
                    tx.execute(
                        "DELETE FROM entry_tags WHERE entry_id = ?1 AND tag = ?2",
                        params![id, t],
                    )
                    .map_err(|e| e.to_string())?;
                    changed = true;
                }
            }
            if let Some(title) = &req.title {
                let t = title.trim();
                if !t.is_empty() {
                    tx.execute(
                        "UPDATE entries SET title = ?1, updated_at = ?2 WHERE id = ?3",
                        params![t, now, id],
                    )
                    .map_err(|e| e.to_string())?;
                    changed = true;
                }
            }
            if req.trash == Some(true) {
                tx.execute(
                    "UPDATE entries SET trashed_at = ?1, updated_at = ?1 WHERE id = ?2",
                    params![now, id],
                )
                .map_err(|e| e.to_string())?;
                changed = true;
            } else if req.restore == Some(true) {
                tx.execute(
                    "UPDATE entries SET trashed_at = NULL, updated_at = ?1 WHERE id = ?2",
                    params![now, id],
                )
                .map_err(|e| e.to_string())?;
                changed = true;
            }
            if let Some(annos) = &req.annotations {
                let json = serde_json::to_string(annos).map_err(|e| e.to_string())?;
                tx.execute(
                    "UPDATE entries SET annotations_json = ?1, updated_at = ?2 WHERE id = ?3",
                    params![json, now, id],
                )
                .map_err(|e| e.to_string())?;
                changed = true;
            }
            if let Some(proj) = &req.add_usage_project
                && !proj.root_path.trim().is_empty()
            {
                let existing: Option<String> = tx
                    .query_row(
                        "SELECT usage_projects_json FROM entries WHERE id = ?1",
                        params![id],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?
                    .flatten();
                let mut list: Vec<AssetUsageProject> = existing
                    .and_then(|s| serde_json::from_str(&s).ok())
                    .unwrap_or_default();
                let norm = proj.root_path.replace('\\', "/").to_lowercase();
                if let Some(found) = list
                    .iter_mut()
                    .find(|p| p.root_path.replace('\\', "/").to_lowercase() == norm)
                {
                    found.name = proj.name.clone();
                    found.used_at = now.clone();
                } else {
                    list.push(AssetUsageProject {
                        name: proj.name.clone(),
                        root_path: proj.root_path.clone(),
                        used_at: now.clone(),
                    });
                }
                let json = serde_json::to_string(&list).map_err(|e| e.to_string())?;
                tx.execute(
                    "UPDATE entries SET usage_projects_json = ?1 WHERE id = ?2",
                    params![json, id],
                )
                .map_err(|e| e.to_string())?;
                changed = true;
            }
            if let Some(set_folders) = &req.set_folder_ids {
                tx.execute("INSERT OR IGNORE INTO entry_ai_suppressed(entry_id,kind,value,created_at)
                    SELECT entry_id,kind,value,?2 FROM entry_ai_provenance WHERE entry_id=?1 AND kind='folder'",
                    params![id,now]).map_err(|e|e.to_string())?;
                tx.execute("DELETE FROM entry_ai_provenance WHERE entry_id=?1 AND kind='folder'",[id]).map_err(|e|e.to_string())?;
                tx.execute("DELETE FROM entry_folders WHERE entry_id = ?1", params![id])
                    .map_err(|e| e.to_string())?;
                for fid in set_folders.iter().map(|s| s.trim()).filter(|s| !s.is_empty()) {
                    tx.execute(
                        "INSERT OR IGNORE INTO entry_folders (entry_id, folder_id) VALUES (?1, ?2)",
                        params![id, fid],
                    )
                    .map_err(|e| e.to_string())?;
                    apply_folder_auto_tags(&tx, id, fid)?;
                }
                changed = true;
            } else {
                if let Some(add_f) = &req.add_folder_ids {
                    for fid in add_f.iter().map(|s| s.trim()).filter(|s| !s.is_empty()) {
                        tx.execute(
                            "INSERT OR IGNORE INTO entry_folders (entry_id, folder_id) VALUES (?1, ?2)",
                            params![id, fid],
                        )
                        .map_err(|e| e.to_string())?;
                        tx.execute(
                            "DELETE FROM entry_ai_provenance WHERE entry_id = ?1 AND kind = 'folder' AND value = ?2",
                            params![id, fid],
                        )
                        .map_err(|e| e.to_string())?;
                        tx.execute(
                            "DELETE FROM entry_ai_suppressed WHERE entry_id = ?1 AND kind = 'folder' AND value = ?2",
                            params![id, fid],
                        )
                        .map_err(|e| e.to_string())?;
                        apply_folder_auto_tags(&tx, id, fid)?;
                        changed = true;
                    }
                }
                if let Some(rem_f) = &req.remove_folder_ids {
                    for fid in rem_f {
                        let was_ai = tx
                            .execute(
                                "DELETE FROM entry_ai_provenance WHERE entry_id = ?1 AND kind = 'folder' AND value = ?2",
                                params![id, fid],
                            )
                            .map_err(|e| e.to_string())?
                            > 0;
                        if was_ai {
                            tx.execute(
                                "INSERT OR IGNORE INTO entry_ai_suppressed (entry_id, kind, value, created_at) VALUES (?1, 'folder', ?2, ?3)",
                                params![id, fid, now],
                            )
                            .map_err(|e| e.to_string())?;
                        }
                        tx.execute(
                            "DELETE FROM entry_folders WHERE entry_id = ?1 AND folder_id = ?2",
                            params![id, fid],
                        )
                        .map_err(|e| e.to_string())?;
                        changed = true;
                    }
                }
            }
            if changed {
                refresh_fts_for_entry(&tx, id)?;
                updated += 1;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok((updated, 0))
    }

    pub fn update_thumb_and_colors(
        &self,
        snapshot: &PublicArchiveEntry,
        thumb_state: AssetThumbState,
        thumb_key: Option<&str>,
        provider_ver: Option<&str>,
        width_px: Option<u32>,
        height_px: Option<u32>,
        dominant_colors: Option<&[AssetDominantColor]>,
        phash: Option<&str>,
    ) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let aspect = match (width_px, height_px) {
            (Some(w), Some(h)) if h > 0 => Some(w as f64 / h as f64),
            _ => None,
        };
        let colors_json = dominant_colors
            .map(serde_json::to_string)
            .transpose()
            .map_err(|e| e.to_string())?;

        // Decode runs outside the DB lock. Do not let an older request overwrite
        // a replacement file or downgrade another size that succeeded concurrently.
        let entry_id = &snapshot.id;
        let meta = snapshot.file_meta.as_ref().ok_or("缺少缩略图元数据")?;
        let changed = tx.execute(
            "UPDATE entries SET
               thumb_state = ?1,
               thumb_key = COALESCE(?2, thumb_key),
               thumb_provider_ver = COALESCE(?3, thumb_provider_ver),
               width_px = COALESCE(?4, width_px),
               height_px = COALESCE(?5, height_px),
               aspect_ratio = COALESCE(?6, aspect_ratio),
               dominant_colors_json = COALESCE(?7, dominant_colors_json),
               phash = COALESCE(?13, phash)
             WHERE id = ?8 AND mtime_ms = ?9 AND size_bytes = ?10
               AND source_path IS ?11 AND file_id IS ?12
               AND (?1 != 'failed' OR thumb_state != 'ready')",
            params![
                thumb_state_str(thumb_state),
                thumb_key,
                provider_ver,
                width_px.map(|v| v as i64),
                height_px.map(|v| v as i64),
                aspect,
                colors_json,
                entry_id,
                meta.mtime_ms.unwrap_or_default() as i64,
                meta.size_bytes.unwrap_or_default() as i64,
                snapshot.source_path,
                snapshot.disk_identity.as_ref().and_then(|d| d.file_id.as_ref()),
                phash,
            ],
        )
        .map_err(|e| e.to_string())?;
        if changed == 0 {
            return Ok(());
        }

        if let Some(cols) = dominant_colors {
            tx.execute("DELETE FROM entry_colors WHERE entry_id = ?1", params![entry_id])
                .map_err(|e| e.to_string())?;
            for c in cols {
                tx.execute(
                    "INSERT INTO entry_colors (entry_id, bucket, l, a, b, weight) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![entry_id, c.bucket, c.lab[0], c.lab[1], c.lab[2], c.weight],
                )
                .map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn update_fast_hash(&self, entry_id: &str, hash: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        conn.execute(
            "UPDATE entries SET fast_hash = ?1 WHERE id = ?2",
            params![hash, entry_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn update_entry_extensions(
        &self,
        entry_id: &str,
        plugin_id: &str,
        patch: &serde_json::Value,
        duration_ms: Option<u64>,
        width_px: Option<u32>,
        height_px: Option<u32>,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let existing: Option<String> = conn
            .query_row(
                "SELECT extensions_json FROM entries WHERE id = ?1",
                params![entry_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .flatten();
        let mut map = existing
            .and_then(|s| serde_json::from_str::<serde_json::Map<String, serde_json::Value>>(&s).ok())
            .unwrap_or_default();
        map.insert(plugin_id.to_string(), patch.clone());
        let json = serde_json::to_string(&map).map_err(|e| e.to_string())?;
        let aspect = match (width_px, height_px) {
            (Some(w), Some(h)) if h > 0 => Some(w as f64 / h as f64),
            _ => None,
        };
        conn.execute(
            "UPDATE entries SET
               extensions_json = ?1,
               duration_ms = COALESCE(?2, duration_ms),
               width_px = COALESCE(?3, width_px),
               height_px = COALESCE(?4, height_px),
               aspect_ratio = COALESCE(?5, aspect_ratio)
             WHERE id = ?6",
            params![
                json,
                duration_ms.map(|v| v as i64),
                width_px.map(|v| v as i64),
                height_px.map(|v| v as i64),
                aspect,
                entry_id,
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn update_entry_path(
        &self,
        entry_id: &str,
        new_path: &str,
        new_title: Option<&str>,
        status: AssetOnlineStatus,
    ) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        if let Some(title) = new_title {
            tx.execute(
                "UPDATE entries SET source_path = ?1, title = ?2, status = ?3, updated_at = ?4 WHERE id = ?5",
                params![new_path, title, status_str(status), now_rfc3339(), entry_id],
            )
            .map_err(|e| e.to_string())?;
        } else {
            tx.execute(
                "UPDATE entries SET source_path = ?1, status = ?2, updated_at = ?3 WHERE id = ?4",
                params![new_path, status_str(status), now_rfc3339(), entry_id],
            )
            .map_err(|e| e.to_string())?;
        }
        refresh_fts_for_entry(&tx, entry_id)?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn set_entry_status(&self, entry_id: &str, status: AssetOnlineStatus) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        conn.execute(
            "UPDATE entries SET status = ?1 WHERE id = ?2",
            params![status_str(status), entry_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_entries_missing_hash(&self, limit: usize) -> Result<Vec<(String, String)>, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, source_path FROM entries
                 WHERE is_directory = 0 AND source_path IS NOT NULL AND status = 'online'
                   AND (fast_hash IS NULL OR fast_hash = '')
                 LIMIT ?1",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![limit as i64], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn list_indexed_for_health_check(&self) -> Result<Vec<(String, String, Option<String>, Option<String>, Option<String>, u64, AssetOnlineStatus)>, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT e.id, e.source_path, COALESCE(e.volume_serial,s.volume_serial),
                        CASE WHEN s.kind='eagle_library' THEN NULL ELSE e.file_id END,
                        CASE WHEN s.kind='eagle_library' THEN NULL ELSE e.fast_hash END,
                        e.size_bytes, e.status
                 FROM entries e LEFT JOIN sources s ON s.id=e.source_id
                 WHERE e.storage_mode = 'indexed' AND e.source_path IS NOT NULL",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let st: String = r.get(6)?;
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get::<_, i64>(5)?.max(0) as u64,
                    parse_status(&st),
                ))
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn find_entry_by_path(&self, path: &str) -> Result<Option<String>, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let normalized = path.replace('\\', "/");
        conn.query_row(
            "SELECT id FROM entries WHERE REPLACE(source_path, '\\', '/') = ?1 COLLATE NOCASE LIMIT 1",
            params![normalized],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    /// Retry transient failures on open or explicit refresh, including an unchanged decoder.
    pub fn reset_stale_thumbs_for_providers<F>(&self, sig_for_ext: F) -> Result<u64, String>
    where
        F: Fn(&str) -> Option<String>,
    {
        let exts: Vec<String> = {
            let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
            let mut stmt = conn
                .prepare("SELECT DISTINCT ext FROM entries WHERE thumb_state IN ('none', 'failed') AND ext != ''")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?
        };

        let mut updated = 0u64;
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        for ext in exts {
            if let Some(sig) = sig_for_ext(&ext) {
                let n = conn
                    .execute(
                        "UPDATE entries SET thumb_state = 'pending', thumb_provider_ver = ?1
                         WHERE ext = ?2 AND thumb_state IN ('none', 'failed')
                           AND is_directory = 0 AND source_path IS NOT NULL",
                        params![sig, ext],
                    )
                    .map_err(|e| e.to_string())?;
                updated += n as u64;
            }
        }
        Ok(updated)
    }

    /// Export a `PublicArchiveStoreFile` view of the vault's managed entries so
    /// legacy `public-archive:*` callers stay seamlessly compatible.
    pub fn export_managed_store(&self) -> Result<PublicArchiveStoreFile, String> {
        let sources = self.list_sources()?;
        let virtual_folders = self.list_virtual_folders()?;
        let smart_folders = self.list_smart_folders()?;
        let groups: Vec<String> = self.get_meta("groups")?.unwrap_or_default();
        let tags: Vec<String> = self.get_meta("tags")?.unwrap_or_default();
        let updated_at: String = self.get_meta("updatedAt")?.unwrap_or_else(now_rfc3339);
        let extensions: Option<serde_json::Map<String, serde_json::Value>> =
            self.get_meta("extensions")?;

        let ids: Vec<String> = {
            let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
            let mut stmt = conn
                .prepare("SELECT id FROM entries WHERE storage_mode = 'managed' ORDER BY updated_at DESC")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?
        };
        let entries = self.fetch_window(&ids)?;

        Ok(PublicArchiveStoreFile {
            version: 3,
            storage_dir: Some(self.vault_dir.to_string_lossy().into_owned()),
            vault_id: Some(self.vault_id.clone()),
            vault_name: Some(self.vault_name.clone()),
            groups,
            tags,
            sources: Some(sources),
            virtual_folders: Some(virtual_folders),
            smart_folders: Some(smart_folders),
            extensions,
            entries,
            updated_at,
        })
    }

    pub fn sync_managed_store(
        &self,
        store: &PublicArchiveStoreFile,
        media: &crate::core::services::AssetMediaRegistry,
    ) -> Result<PublicArchiveStoreFile, String> {
        let now = now_rfc3339();
        self.set_meta("groups", &serde_json::json!(store.groups))?;
        self.set_meta("tags", &serde_json::json!(store.tags))?;
        self.set_meta("updatedAt", &serde_json::json!(now))?;
        if let Some(ext) = &store.extensions {
            self.set_meta("extensions", &serde_json::Value::Object(ext.clone()))?;
        }

        let incoming_ids: HashSet<&str> = store.entries.iter().map(|e| e.id.as_str()).collect();
        let existing_managed: Vec<String> = {
            let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
            let mut stmt = conn
                .prepare("SELECT id FROM entries WHERE storage_mode = 'managed'")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?
        };

        let to_remove: Vec<String> = existing_managed
            .into_iter()
            .filter(|id| !incoming_ids.contains(id.as_str()))
            .collect();
        if !to_remove.is_empty() {
            self.batch_mutate(&AssetBatchMutation {
                ids: to_remove,
                remove_from_vault: Some(true),
                ..Default::default()
            })?;
        }

        self.batch_upsert_entries(&Self::managed_records(&store.entries, media))?;
        self.export_managed_store()
    }

    fn managed_records(entries: &[PublicArchiveEntry], media: &crate::core::services::AssetMediaRegistry) -> Vec<NewEntryRecord> {
        entries.iter()
            .cloned()
            .map(|mut e| {
                // A legacy store has no authoritative thumbnail state. Seed new or
                // replaced files here; the upsert keeps the DB state for unchanged ones.
                if let Some(meta) = e.file_meta.as_mut() {
                    meta.thumb_key = None;
                    meta.thumb_provider_ver = media.provider_signature_for_ext(&meta.ext);
                    meta.thumb_state = Some(if meta.thumb_provider_ver.is_some()
                        && meta.is_directory != Some(true) && e.source_path.is_some() {
                        AssetThumbState::Pending
                    } else {
                        AssetThumbState::None
                    });
                }
                e.storage_mode = Some(AssetStorageMode::Managed);
                e.source_id = Some(
                    e.source_id
                        .unwrap_or_else(|| DEFAULT_MANAGED_SOURCE_ID.to_string()),
                );
                let tokens = tokenize_path(e.source_path.as_deref(), &e.title);
                NewEntryRecord {
                    entry: e,
                    path_tokens: tokens,
                }
            })
            .collect()
    }

    pub(super) fn import_copies(
        &self,
        mut req: crate::core::public_archive::ImportRequest,
        folder_ids: &[String],
        media: &crate::core::services::AssetMediaRegistry,
    ) -> Result<Vec<PublicArchiveEntry>, String> {
        use crate::core::public_archive::storage::{import_paths, stage_import};
        if Path::new(&req.directory) != self.vault_dir {
            return Err("资产库已切换，请重新拖入".into());
        }
        let paths = import_paths(&mut req);
        let names = {
            let conn = self.conn.lock().map_err(|e| e.to_string())?;
            let mut stmt = conn.prepare("SELECT DISTINCT collection FROM entries WHERE collection IS NOT NULL")
                .map_err(|e| e.to_string())?;
            stmt.query_map([], |r| r.get::<_, String>(0)).map_err(|e| e.to_string())?
                .collect::<Result<_, _>>().map_err(|e| e.to_string())?
        };
        let (mut entries, staged) = stage_import(&req, paths, names)?;
        for entry in &mut entries {
            entry.folder_ids = Some(folder_ids.to_vec());
        }
        let records = Self::managed_records(&entries, media);
        // A single transaction lets TempDir roll back every staged file on failure.
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        for rec in &records {
            upsert_entry_in_tx(&tx, &rec.entry, &rec.path_tokens)?;
        }
        if !records.is_empty() {
            tx.execute(
                "INSERT OR REPLACE INTO vault_meta (key, value_json) VALUES ('updatedAt', ?1)",
                [serde_json::to_string(&now_rfc3339()).map_err(|e| e.to_string())?],
            ).map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        for stage in staged { let _ = stage.keep(); }
        Ok(records.into_iter().map(|rec| rec.entry).collect())
    }
}

fn merge_smart_query(target: &mut AssetVaultQuery, sf: &AssetVaultQuery) {
    if target.ai_attribute.is_none() {target.ai_attribute=sf.ai_attribute.clone();}
    if target.query.is_none() {
        target.query = sf.query.clone();
    }
    if target.source_id.is_none() {
        target.source_id = sf.source_id.clone();
    }
    if target.folder_id.is_none() {
        target.folder_id = sf.folder_id.clone();
    }
    if target.collection.is_none() {
        target.collection = sf.collection.clone();
    }
    if target.category.is_none() {
        target.category = sf.category.clone();
    }
    if target.tags.is_empty() && !sf.tags.is_empty() {
        target.tags = sf.tags.clone();
        target.tag_mode = sf.tag_mode.clone();
    }
    if target.exclude_tags.is_empty() && !sf.exclude_tags.is_empty() {
        target.exclude_tags = sf.exclude_tags.clone();
    }
    if target.ext.is_none() {
        target.ext = sf.ext.clone();
    }
    if target.kind.is_none() {
        target.kind = sf.kind;
    }
    if target.storage_mode.is_none() {
        target.storage_mode = sf.storage_mode;
    }
    if target.status.is_none() {
        target.status = sf.status;
    }
    if target.min_rating.is_none() {
        target.min_rating = sf.min_rating;
    }
    if target.color_hex.is_none() {
        target.color_hex = sf.color_hex.clone();
        target.color_tolerance = sf.color_tolerance;
    }
    if target.aspect_filter.is_none() {
        target.aspect_filter = sf.aspect_filter.clone();
    }
    if target.media_category.is_none() {
        target.media_category = sf.media_category.clone();
    }
    if target.min_width_px.is_none() {
        target.min_width_px = sf.min_width_px;
    }
    if target.max_width_px.is_none() {
        target.max_width_px = sf.max_width_px;
    }
    if target.min_height_px.is_none() {
        target.min_height_px = sf.min_height_px;
    }
    if target.max_height_px.is_none() {
        target.max_height_px = sf.max_height_px;
    }
    if target.has_note.is_none() {
        target.has_note = sf.has_note;
    }
    if target.source_domain.is_none() {
        target.source_domain = sf.source_domain.clone();
    }
    if target.unclassified.is_none() {
        target.unclassified = sf.unclassified;
    }
    if target.untagged.is_none() {
        target.untagged = sf.untagged;
    }
}

fn apply_folder_auto_tags(
    tx: &rusqlite::Transaction<'_>,
    entry_id: &str,
    folder_id: &str,
) -> Result<(), String> {
    let raw: Option<String> = tx
        .query_row(
            "SELECT auto_tags_json FROM virtual_folders WHERE id = ?1",
            params![folder_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .flatten();
    if let Some(json) = raw
        && let Ok(tags) = serde_json::from_str::<Vec<String>>(&json)
    {
        for tag in tags.iter().map(|t| t.trim()).filter(|t| !t.is_empty()) {
            tx.execute(
                "INSERT OR IGNORE INTO entry_tags (entry_id, tag) VALUES (?1, ?2)",
                params![entry_id, tag],
            )
            .map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

fn extract_url_host(url: &str) -> Option<String> {
    let rest = url
        .trim()
        .strip_prefix("https://")
        .or_else(|| url.trim().strip_prefix("http://"))
        .unwrap_or(url.trim());
    let host = rest.split(['/', '?', '#', ':']).next()?.trim().to_ascii_lowercase();
    if host.is_empty() || !host.contains('.') {
        None
    } else {
        Some(host)
    }
}

fn collect_folder_descendants(conn: &Connection, root_id: &str) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare("SELECT id, parent_id FROM virtual_folders")
        .map_err(|e| e.to_string())?;
    let mut children: HashMap<Option<String>, Vec<String>> = HashMap::new();
    let rows = stmt
        .query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
        })
        .map_err(|e| e.to_string())?;
    for row in rows {
        let (id, parent) = row.map_err(|e| e.to_string())?;
        children.entry(parent).or_default().push(id);
    }

    let mut out = vec![root_id.to_string()];
    let mut stack = vec![root_id.to_string()];
    let mut visited: HashSet<String> = [root_id.to_string()].into_iter().collect();
    while let Some(curr) = stack.pop() {
        if let Some(kids) = children.get(&Some(curr)) {
            for k in kids {
                if visited.insert(k.clone()) {
                    out.push(k.clone());
                    stack.push(k.clone());
                }
            }
        }
    }
    Ok(out)
}

fn query_count_map(conn: &Connection, sql: &str) -> Result<HashMap<String, u64>, String> {
    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?.max(0) as u64))
        })
        .map_err(|e| e.to_string())?;
    let mut map = HashMap::new();
    for row in rows {
        let (k, v) = row.map_err(|e| e.to_string())?;
        map.insert(k, v);
    }
    Ok(map)
}

fn query_facet_list(conn: &Connection, sql: &str) -> Result<Vec<AssetFacetCount>, String> {
    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(AssetFacetCount {
                key: r.get(0)?,
                label: None,
                count: r.get::<_, i64>(1)?.max(0) as u64,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

pub(super) fn indexed_source_exists(conn:&Connection, id:&str)->Result<bool,String>{
    conn.query_row("SELECT EXISTS(SELECT 1 FROM sources WHERE id=? AND mode='indexed')",[id],|r|r.get(0)).map_err(|e|e.to_string())
}

pub(super) fn upsert_entry_in_tx(
    tx: &rusqlite::Transaction<'_>,
    entry: &PublicArchiveEntry,
    _path_tokens: &str,
) -> Result<(), String> {
    let meta = entry.file_meta.as_ref();
    let ext = meta
        .map(|m| m.ext.trim_start_matches('.').to_ascii_lowercase())
        .unwrap_or_else(|| {
            entry
                .source_path
                .as_deref()
                .and_then(|p| Path::new(p).extension())
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_ascii_lowercase()
        });
    let is_dir = meta.and_then(|m| m.is_directory).unwrap_or(false);
    let size_bytes = meta.and_then(|m| m.size_bytes).unwrap_or(0) as i64;
    let mtime_ms = meta.and_then(|m| m.mtime_ms).unwrap_or(0) as i64;
    let width_px = meta.and_then(|m| m.width_px).map(|v| v as i64);
    let height_px = meta.and_then(|m| m.height_px).map(|v| v as i64);
    let aspect_ratio = meta.and_then(|m| m.aspect_ratio).or_else(|| match (width_px, height_px) {
        (Some(w), Some(h)) if h > 0 => Some(w as f64 / h as f64),
        _ => None,
    });
    let duration_ms = meta.and_then(|m| m.duration_ms).map(|v| v as i64);
    let thumb_state = meta.and_then(|m| m.thumb_state).unwrap_or(AssetThumbState::None);
    let thumb_key = meta.and_then(|m| m.thumb_key.as_deref());
    let thumb_provider_ver = meta.and_then(|m| m.thumb_provider_ver.as_deref());
    let file_meta_extra = meta
        .and_then(|m| serde_json::to_string(&serde_json::json!({
            "widthMm": m.width_mm,
            "heightMm": m.height_mm,
            "pageCount": m.page_count,
        })).ok());

    let mode = entry.storage_mode.unwrap_or(AssetStorageMode::Managed);
    let source_id = entry
        .source_id
        .as_deref()
        .unwrap_or(DEFAULT_MANAGED_SOURCE_ID);
    let disk = entry.disk_identity.as_ref();
    let status = disk.and_then(|d| d.status).unwrap_or(AssetOnlineStatus::Online);

    let template_slots_json = entry
        .template_slots
        .as_ref()
        .map(serde_json::to_string)
        .transpose()
        .map_err(|e| e.to_string())?;
    let palette_json = entry
        .palette_colors
        .as_ref()
        .map(serde_json::to_string)
        .transpose()
        .map_err(|e| e.to_string())?;
    let dominant_json = entry
        .dominant_colors
        .as_ref()
        .map(serde_json::to_string)
        .transpose()
        .map_err(|e| e.to_string())?;
    let ext_json = entry
        .extensions
        .as_ref()
        .map(serde_json::to_string)
        .transpose()
        .map_err(|e| e.to_string())?;
    let annotations_json = entry
        .annotations
        .as_ref()
        .map(serde_json::to_string)
        .transpose()
        .map_err(|e| e.to_string())?;
    let usage_projects_json = entry
        .usage_projects
        .as_ref()
        .map(serde_json::to_string)
        .transpose()
        .map_err(|e| e.to_string())?;

    tx.execute(
        "INSERT INTO entries (
            id, source_id, storage_mode, kind, title, category, collection, collection_path,
            source_path, ext, is_directory, size_bytes, mtime_ms, width_px, height_px,
            aspect_ratio, duration_ms, thumb_state, thumb_key, thumb_provider_ver, rating,
            status, volume_serial, file_id, fast_hash, created_at, updated_at, note,
            source_url, origin_project, file_meta_extra_json, template_slots_json,
            template_scanned_at, palette_colors_json, dominant_colors_json, extensions_json,
            trashed_at, phash, annotations_json, usage_projects_json
        ) VALUES (
            ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8,
            ?9, ?10, ?11, ?12, ?13, ?14, ?15,
            ?16, ?17, ?18, ?19, ?20, ?21,
            ?22, ?23, ?24, ?25, ?26, ?27, ?28,
            ?29, ?30, ?31, ?32,
            ?33, ?34, ?35, ?36,
            ?37, ?38, ?39, ?40
        )
        ON CONFLICT(id) DO UPDATE SET
            source_id = excluded.source_id,
            storage_mode = excluded.storage_mode,
            kind = excluded.kind,
            title = excluded.title,
            category = excluded.category,
            collection = excluded.collection,
            collection_path = excluded.collection_path,
            source_path = excluded.source_path,
            ext = excluded.ext,
            is_directory = excluded.is_directory,
            size_bytes = excluded.size_bytes,
            mtime_ms = excluded.mtime_ms,
            width_px = COALESCE(excluded.width_px, entries.width_px),
            height_px = COALESCE(excluded.height_px, entries.height_px),
            aspect_ratio = COALESCE(excluded.aspect_ratio, entries.aspect_ratio),
            duration_ms = COALESCE(excluded.duration_ms, entries.duration_ms),
            thumb_state = CASE WHEN entries.source_path IS excluded.source_path
                AND entries.mtime_ms = excluded.mtime_ms AND entries.size_bytes = excluded.size_bytes
                AND entries.thumb_state IN ('ready', 'pending')
                THEN entries.thumb_state ELSE excluded.thumb_state END,
            thumb_key = CASE WHEN entries.source_path IS excluded.source_path
                AND entries.mtime_ms = excluded.mtime_ms AND entries.size_bytes = excluded.size_bytes
                THEN entries.thumb_key END,
            thumb_provider_ver = CASE WHEN entries.source_path IS excluded.source_path
                AND entries.mtime_ms = excluded.mtime_ms AND entries.size_bytes = excluded.size_bytes
                THEN COALESCE(entries.thumb_provider_ver, excluded.thumb_provider_ver)
                ELSE excluded.thumb_provider_ver END,
            rating = excluded.rating,
            status = excluded.status,
            volume_serial = COALESCE(excluded.volume_serial, entries.volume_serial),
            file_id = COALESCE(excluded.file_id, entries.file_id),
            fast_hash = COALESCE(excluded.fast_hash, entries.fast_hash),
            updated_at = excluded.updated_at,
            note = excluded.note,
            source_url = excluded.source_url,
            origin_project = excluded.origin_project,
            file_meta_extra_json = excluded.file_meta_extra_json,
            template_slots_json = excluded.template_slots_json,
            template_scanned_at = excluded.template_scanned_at,
            palette_colors_json = excluded.palette_colors_json,
            dominant_colors_json = COALESCE(excluded.dominant_colors_json, entries.dominant_colors_json),
            extensions_json = COALESCE(excluded.extensions_json, entries.extensions_json),
            trashed_at = COALESCE(excluded.trashed_at, entries.trashed_at),
            phash = COALESCE(excluded.phash, entries.phash),
            annotations_json = COALESCE(excluded.annotations_json, entries.annotations_json),
            usage_projects_json = COALESCE(excluded.usage_projects_json, entries.usage_projects_json)",
        params![
            entry.id,
            source_id,
            storage_mode_str(mode),
            kind_str(entry.kind),
            entry.title,
            entry.category,
            entry.collection,
            entry.collection_path,
            entry.source_path,
            ext,
            if is_dir { 1 } else { 0 },
            size_bytes,
            mtime_ms,
            width_px,
            height_px,
            aspect_ratio,
            duration_ms,
            thumb_state_str(thumb_state),
            thumb_key,
            thumb_provider_ver,
            entry.rating.unwrap_or(0).min(5) as i64,
            status_str(status),
            disk.and_then(|d| d.volume_serial.as_deref()),
            disk.and_then(|d| d.file_id.as_deref()),
            disk.and_then(|d| d.fast_hash.as_deref()),
            entry.created_at,
            entry.updated_at,
            entry.note,
            entry.source_url,
            entry.origin_project,
            file_meta_extra,
            template_slots_json,
            entry.template_scanned_at,
            palette_json,
            dominant_json,
            ext_json,
            entry.trashed_at,
            entry.phash,
            annotations_json,
            usage_projects_json,
        ],
    )
    .map_err(|e| e.to_string())?;

    // Tags
    tx.execute("DELETE FROM entry_tags WHERE entry_id = ?1 AND tag NOT IN (SELECT trim(value) FROM json_each(?2))",
        params![entry.id,serde_json::to_string(&entry.tags).map_err(|e|e.to_string())?])
        .map_err(|e| e.to_string())?;
    for tag in entry.tags.iter().map(|t| t.trim()).filter(|t| !t.is_empty()) {
        tx.execute(
            "INSERT OR IGNORE INTO entry_tags (entry_id, tag) VALUES (?1, ?2)",
            params![entry.id, tag],
        )
        .map_err(|e| e.to_string())?;
    }

    // Virtual folders
    if let Some(fids) = &entry.folder_ids {
        tx.execute("DELETE FROM entry_folders WHERE entry_id = ?1", params![entry.id])
            .map_err(|e| e.to_string())?;
        for fid in fids.iter().map(|f| f.trim()).filter(|f| !f.is_empty()) {
            tx.execute(
                "INSERT OR IGNORE INTO entry_folders (entry_id, folder_id) VALUES (?1, ?2)",
                params![entry.id, fid],
            )
            .map_err(|e| e.to_string())?;
        }
    }

    // Dominant colors
    if let Some(cols) = &entry.dominant_colors {
        tx.execute("DELETE FROM entry_colors WHERE entry_id = ?1", params![entry.id])
            .map_err(|e| e.to_string())?;
        for c in cols {
            tx.execute(
                "INSERT INTO entry_colors (entry_id, bucket, l, a, b, weight) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![entry.id, c.bucket, c.lab[0], c.lab[1], c.lab[2], c.weight],
            )
            .map_err(|e| e.to_string())?;
        }
    }

    refresh_fts_for_entry(tx, &entry.id)
}

pub(super) fn refresh_fts_for_entry(tx: &rusqlite::Transaction<'_>, entry_id: &str) -> Result<(), String> {
    let row: Option<(String, Option<String>, Option<String>, String)> = tx
        .query_row(
            "SELECT title, source_path, note, ext FROM entries WHERE id = ?1",
            params![entry_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((title, source_path, note, ext)) = row else {
        return Ok(());
    };
    let mut stmt = tx
        .prepare("SELECT tag FROM entry_tags WHERE entry_id = ?1")
        .map_err(|e| e.to_string())?;
    let tags: Vec<String> = stmt
        .query_map(params![entry_id], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    drop(stmt);

    let ai_row: Option<(Option<String>, Option<String>, Option<String>)> = tx
        .query_row(
            "SELECT caption, ocr_text, structured_json FROM entry_ai_index WHERE entry_id = ?1",
            params![entry_id],
            |r| Ok((r.get(0)?, r.get(1)?,r.get(2)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let (ai_caption, ai_ocr, attributes) = ai_row.unwrap_or_default();
    let note_str = note.unwrap_or_default();
    let tags_joined = tags.join(" ");

    let tokens = tokenize_path(source_path.as_deref(), &title);
    tx.execute("DELETE FROM entries_fts WHERE rowid=(SELECT plain FROM ai_fts_links WHERE entry_id=?1) AND entry_id=?1", params![entry_id])
        .map_err(|e| e.to_string())?;
    tx.execute(
        "INSERT INTO entries_fts (entry_id, title, path_tokens, tags_text, note, ext_text)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            entry_id,
            title,
            tokens,
            tags_joined,
            note_str,
            ext
        ],
    )
    .map_err(|e| e.to_string())?;

    let plain_id=tx.last_insert_rowid();
    let cjk_source = format!(
        "{title} {tags_joined} {note_str} {} {} {}",
        super::ai::db_ext::attribute_text(attributes.as_deref()),
        ai_caption.unwrap_or_default(),
        ai_ocr.unwrap_or_default(),
    );
    let cjk_tokens = super::ai::vector::tokenize_cjk_bigrams(&cjk_source);
    tx.execute("DELETE FROM entries_ai_fts WHERE rowid=(SELECT ai FROM ai_fts_links WHERE entry_id=?1) AND entry_id=?1", params![entry_id])
        .map_err(|e| e.to_string())?;
    tx.execute(
        "INSERT INTO entries_ai_fts (entry_id, cjk_tokens) VALUES (?1, ?2)",
        params![entry_id, cjk_tokens],
    )
    .map_err(|e| e.to_string())?;
    tx.execute("INSERT INTO ai_fts_links(entry_id,plain,ai) VALUES(?,?,?)
        ON CONFLICT(entry_id) DO UPDATE SET plain=excluded.plain,ai=excluded.ai",
        params![entry_id,plain_id,tx.last_insert_rowid()]).map_err(|e|e.to_string())?;
    Ok(())
}

fn row_to_entry(r: &rusqlite::Row<'_>) -> rusqlite::Result<PublicArchiveEntry> {
    let source_id: String = r.get(1)?;
    let storage_mode: String = r.get(2)?;
    let kind_s: String = r.get(3)?;
    let ext: String = r.get(9)?;
    let is_dir: i64 = r.get(10)?;
    let size_bytes: i64 = r.get(11)?;
    let mtime_ms: i64 = r.get(12)?;
    let width_px: Option<i64> = r.get(13)?;
    let height_px: Option<i64> = r.get(14)?;
    let aspect_ratio: Option<f64> = r.get(15)?;
    let duration_ms: Option<i64> = r.get(16)?;
    let thumb_state: String = r.get(17)?;
    let thumb_key: Option<String> = r.get(18)?;
    let thumb_provider_ver: Option<String> = r.get(19)?;
    let rating: i64 = r.get(20)?;
    let status: String = r.get(21)?;
    let volume_serial: Option<String> = r.get(22)?;
    let file_id: Option<String> = r.get(23)?;
    let fast_hash: Option<String> = r.get(24)?;
    let extra_json: Option<String> = r.get(30)?;
    let slots_json: Option<String> = r.get(31)?;
    let palette_json: Option<String> = r.get(33)?;
    let dominant_json: Option<String> = r.get(34)?;
    let ext_json: Option<String> = r.get(35)?;
    let trashed_at: Option<String> = r.get(36)?;
    let phash: Option<String> = r.get(37)?;
    let annotations_json: Option<String> = r.get(38)?;
    let usage_projects_json: Option<String> = r.get(39)?;

    let extra_val: Option<serde_json::Value> = extra_json.and_then(|s| serde_json::from_str(&s).ok());
    let file_meta = Some(PublicArchiveFileMeta {
        ext,
        is_directory: (is_dir != 0).then_some(true),
        size_bytes: Some(size_bytes.max(0) as u64),
        mtime_ms: (mtime_ms > 0).then_some(mtime_ms as u64),
        width_mm: extra_val.as_ref().and_then(|v| v.get("widthMm")).and_then(|v| v.as_f64()),
        height_mm: extra_val.as_ref().and_then(|v| v.get("heightMm")).and_then(|v| v.as_f64()),
        page_count: extra_val.as_ref().and_then(|v| v.get("pageCount")).and_then(|v| v.as_u64()).map(|n| n as u32),
        width_px: width_px.map(|n| n.max(0) as u32),
        height_px: height_px.map(|n| n.max(0) as u32),
        aspect_ratio,
        duration_ms: duration_ms.map(|n| n.max(0) as u64),
        thumb_state: Some(parse_thumb_state(&thumb_state)),
        thumb_key,
        thumb_provider_ver,
    });

    let disk_identity = if volume_serial.is_some() || file_id.is_some() || fast_hash.is_some() || status != "online" {
        Some(AssetDiskIdentity {
            volume_serial,
            file_id,
            fast_hash,
            status: Some(parse_status(&status)),
        })
    } else {
        Some(AssetDiskIdentity {
            volume_serial: None,
            file_id: None,
            fast_hash: None,
            status: Some(AssetOnlineStatus::Online),
        })
    };

    Ok(PublicArchiveEntry {
        id: r.get(0)?,
        collection: r.get(6)?,
        collection_path: r.get(7)?,
        kind: parse_kind(&kind_s),
        title: r.get(4)?,
        category: r.get(5)?,
        tags: Vec::new(),
        source_path: r.get(8)?,
        note: r.get(27)?,
        file_meta,
        template_slots: slots_json
            .and_then(|s| serde_json::from_str::<Vec<TemplateSlotDescriptor>>(&s).ok()),
        template_scanned_at: r.get(32)?,
        palette_colors: palette_json.and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok()),
        origin_project: r.get(29)?,
        storage_mode: Some(parse_storage_mode(&storage_mode)),
        source_id: Some(source_id),
        folder_ids: None,
        rating: (rating > 0).then_some(rating.clamp(0, 5) as u8),
        source_url: r.get(28)?,
        dominant_colors: dominant_json
            .and_then(|s| serde_json::from_str::<Vec<AssetDominantColor>>(&s).ok()),
        disk_identity,
        trashed_at,
        phash,
        annotations: annotations_json
            .and_then(|s| serde_json::from_str::<Vec<AssetAnnotation>>(&s).ok()),
        usage_projects: usage_projects_json
            .and_then(|s| serde_json::from_str::<Vec<AssetUsageProject>>(&s).ok()),
        extensions: ext_json
            .and_then(|s| serde_json::from_str::<serde_json::Map<String, serde_json::Value>>(&s).ok()),
        created_at: r.get(25)?,
        updated_at: r.get(26)?,
    })
}

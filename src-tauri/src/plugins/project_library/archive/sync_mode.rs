//! Local per-library policy. Never store a device's role in the synchronized tree.
use super::{
    Request, catalog,
    engine::{self, Result},
    lock, lock_paths,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{fs, path::Path};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    #[default]
    Local,
    Primary,
    Replica,
    Auto,
}

pub(super) fn file(config: &Path, library: &Path) -> std::path::PathBuf {
    let id = Sha256::digest(engine::normalize_path_key(library).as_bytes());
    config.join("library-sync").join(format!("{id:x}.json"))
}

pub(super) fn read(config: &Path, library: &Path) -> Result<Mode> {
    match fs::read(file(config, library)) {
        Ok(data) => Ok(serde_json::from_slice(&data)?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Mode::Local),
        Err(e) => Err(e.into()),
    }
}

pub fn settings(config: &Path, library: &Path, req: &Request) -> Result<Value> {
    lock_paths::check_root(library)?;
    if req.action == "setSyncMode" {
        let target = file(config, library);
        let guard = super::tx::project_lock(&target);
        let _write = guard
            .try_write()
            .map_err(|_| "归档操作中，稍后再切换模式")?;
        let folder = target.parent().ok_or("本机配置目录无效")?;
        fs::create_dir_all(folder)?;
        let _process = super::automatic::process_lease(config, library)?;
        if req.sync_mode == Mode::Auto {
            super::automatic::enable(config, library)?;
        }
        let tmp = tempfile::NamedTempFile::new_in(folder)?;
        serde_json::to_writer(tmp.as_file(), &req.sync_mode)?;
        tmp.as_file().sync_all()?;
        tmp.persist(target)?;
    }
    let mode = read(config, library)?;
    let mut response = json!({"mode": mode});
    if mode == Mode::Auto {
        response["automatic"] = super::automatic::status(config, library)?;
    }
    Ok(response)
}

fn library(req: &Request) -> Result<&Path> {
    match req.action.as_str() {
        "lockLibrary" | "unlockLibrary" | "exportUnlockScript" | "isolateConflicts" | "autoTick" => {
            Ok(&req.path)
        }
        _ => req
            .path
            .parent()
            .ok_or_else(|| "项目目录缺少上级目录".into()),
    }
}

pub fn guard(config: &Path, req: &Request) -> Result<std::sync::Arc<std::sync::RwLock<()>>> {
    Ok(super::tx::project_lock(&file(config, library(req)?)))
}

pub fn enforce(config: &Path, req: &mut Request) -> Result<Mode> {
    let root = &req.path;
    let library = library(req)?.to_path_buf();
    let library = library.as_path();
    let mode = read(config, library)?;
    if mode == Mode::Local {
        return Ok(mode);
    }
    // A sync client can deliver the new manifest and indexes before its data volume.
    // A read-only receiver must not return stale content during that window.
    if mode == Mode::Replica && matches!(req.action.as_str(), "preview"|"snippet"|"mount"|"save"|"export") {
        let meta = catalog::read_catalog(root)?;
        if let Some(name)=meta["archive"]["archiveFileName"].as_str().filter(|_|meta["archive"]["archiveLayout"]=="backup-chunk") {
            let n=meta["archive"]["volumeCount"].as_u64().ok_or("同步副本缺少分卷数")?;
            let (_,parts)=catalog::volumes(root,name)?;
            catalog::check_volumes(&parts,n,name)?;
            let stem=&name[..name.len()-5];
            if meta["catalogOutOfSync"]==true || parts.len() as u64 != n+2 ||
                !parts.contains(&root.join(format!("{stem}_00000000_backup.index"))) ||
                !parts.contains(&root.join(format!("{stem}_00000000_backup.txt"))) {
                return Err("同步副本的分卷、索引与清单尚未一致，请等待同步完成".into());
            }
            super::conflicts::require_clear(root,&meta)?;
        }
    }
    req.auto_lock = false;
    match req.action.as_str() {
        "lock" | "lockLibrary" => {
            return Err("同步盘兼容模式下禁止开启防删锁，以免阻止同步替换".into());
        }
        "unlock"
        | "unlockLibrary"
        | "lockStatus"
        | "verify"
        | "plan"
        | "mount"
        | "unmount"
        | "preview"
        | "snippet"
        | "inspectThumbs"
        | "inspectOrphanThumbs" => {}
        "save" | "export" | "exportUnlockScript" => {
            crate::core::fs_walk::check_library_ancestors(&req.destination)?;
            let dst = engine::normalize_path_key(&req.destination);
            let lib = engine::normalize_path_key(library);
            if dst == lib || dst.starts_with(&format!("{}/", lib.trim_end_matches('/'))) {
                return Err("请选择同步项目库之外的目录".into());
            }
        }
        "autoEdit" | "autoPreview" | "autoTick" | "autoReview" | "autoAdopt" if mode == Mode::Auto => {}
        _ if mode == Mode::Auto => {
            return Err("自动增量归档已接管写入，请使用本地编辑".into());
        }
        _ if mode == Mode::Replica => {
            return Err("本机为同步只读副本，请在主机操作，或另存到库外目录".into());
        }
        "pack" | "append" => {
            if req.reclaim_after {
                return Err("同步盘归档必须保留工作文件，避免同步删除".into());
            }
            if req.action == "append" {
                let meta = lock_paths::catalog_for_lock(root)?;
                let name = meta["archive"]["archiveFileName"]
                    .as_str()
                    .ok_or("同步归档清单尚未就绪")?;
                let (_, files) = catalog::volumes(root, name)?;
                for path in &files {
                    super::conflicts::local_file(path)?;
                }
                let state = lock::inspect_project_lock(root, &files);
                if state.supported && (state.locked || state.partial || state.unknown) {
                    return Err("请先解除并核验已有防删锁，避免阻止同步替换".into());
                }
            }
        }
        "reconcile" | "saveAnnotations" | "thumb" | "migrateFolio" | "pruneOrphanThumbs" => {}
        _ => {
            return Err(
                "同步库禁止直接检出、释放或移除归档，请使用只读挂载或另存到库外目录".into(),
            );
        }
    }
    Ok(mode)
}

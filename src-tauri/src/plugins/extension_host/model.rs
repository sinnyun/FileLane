//! Bounded version 3 mesh output. No executable content, URLs or external files.
//! A digest token addresses host-written artifacts via a dedicated local protocol.
use super::{
    Host,
    package::{R, err},
    worker::Runtime,
};
use crate::core::{
    fs_walk::{check_library_ancestors, existing_library_path},
    services::AssetMediaRegistry,
    thumb_revision::SourceRevision,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};

pub const MAX_TRIANGLES: u32 = 250_000;
const MAX_MESH_V1: u64 = 12 + 84 * MAX_TRIANGLES as u64;
pub const CACHE_DIR: &str = "extension-model-v1";
const MAGIC: &[u8; 8] = b"FLMESH01";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct LoadRequest {
    pub path: String,
    pub request_id: Option<String>,
}
#[derive(Serialize)]
pub(super) struct LoadResult {
    pub path: Option<String>,
}

fn float_at(bytes: &[u8], offset: usize) -> f32 {
    f32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap())
}
/// Validate exact count, bounded finite vertex values and full file size before exposing memory.
pub(super) fn validate(data: &[u8]) -> R<u32> {
    if data.get(..8) == Some(super::model_format::MAGIC.as_slice()) {
        return super::model_format::validate(data);
    }
    validate_v1(data)
}
fn validate_v1(data: &[u8]) -> R<u32> {
    if data.len() < 12 || &data[..8] != MAGIC {
        return Err("扩展三维模型头部无效".into());
    }
    let count = u32::from_le_bytes(data[8..12].try_into().unwrap());
    if !(1..=MAX_TRIANGLES).contains(&count) || data.len() != 12 + count as usize * 84 {
        return Err("扩展三维模型三角形数量或长度超限".into());
    }
    for vertex in data[12..].chunks_exact(28) {
        let mut values = [0.0f32; 6];
        for (i, x) in values.iter_mut().enumerate() {
            *x = float_at(vertex, i * 4);
            if !x.is_finite() || x.abs() > 1.0 {
                return Err("模型顶点或法线超出有限单位坐标范围".into());
            }
        }
        let a = values[3] * values[3] + values[4] * values[4] + values[5] * values[5];
        if !(0.81..=1.21).contains(&a) || vertex[27] != 255 {
            return Err("模型法线或颜色不合法".into());
        }
    }
    Ok(count)
}
pub(super) fn max_mesh(protocol: u32) -> u64 {
    if protocol == 4 {
        super::model_format::MAX_BYTES
    } else {
        MAX_MESH_V1
    }
}
pub(super) fn validate_protocol(data: &[u8], protocol: u32) -> R<u32> {
    match protocol {
        3 => validate_v1(data),
        4 => super::model_format::validate(data),
        _ => Err("未知模型协议".into()),
    }
}
pub(super) fn read_mesh(path: &Path, protocol: Option<u32>) -> R<Vec<u8>> {
    check_library_ancestors(path).map_err(err)?;
    let f = fs::File::open(path).map_err(err)?;
    if !f.metadata().map_err(err)?.is_file() {
        return Err("模型必须是普通文件".into());
    }
    let mut bytes = vec![];
    let max = protocol.map_or(super::model_format::MAX_BYTES, max_mesh);
    f.take(max + 1).read_to_end(&mut bytes).map_err(err)?;
    if bytes.len() as u64 > max {
        return Err("模型输出超限".into());
    }
    if let Some(v) = protocol {
        validate_protocol(&bytes, v)?;
    } else {
        validate(&bytes)?;
    }
    Ok(bytes)
}
fn safe_token(token: &str) -> bool {
    token.strip_suffix(".flmesh").is_some_and(|key| {
        key.len() == 64
            && key
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    })
}
/// Only a host-derived, opaque hash key may address an entry, never a source location.
pub(crate) fn serve_cache(cache_dir: &Path, token: &str) -> R<Vec<u8>> {
    if !safe_token(token) {
        return Err("模型缓存标识无效".into());
    }
    read_mesh(&cache_dir.join(CACHE_DIR).join(token), None)
}
fn key(
    path: &Path,
    provider_id: &str,
    provider_version: &str,
    rev: SourceRevision,
    protocol: u32,
) -> String {
    let mut h = Sha256::new();
    for p in [
        path.to_string_lossy().as_ref(),
        provider_id,
        provider_version,
        &rev.token(),
        if protocol == 4 { "flmesh2" } else { "flmesh1" },
    ] {
        h.update((p.len() as u64).to_le_bytes());
        h.update(p.as_bytes());
    }
    format!("{:x}.flmesh", h.finalize())
}
fn check_active(
    media: &AssetMediaRegistry,
    rt: &Runtime,
    path: &Path,
    ext: &str,
    rev: SourceRevision,
    cancel: &AtomicBool,
    version: &str,
) -> R<()> {
    rt.check()?;
    if cancel.load(Ordering::Acquire) {
        return Err("模型加载已取消".into());
    }
    let id = format!("extension:{}", rt.row.manifest.id);
    if !media
        .resolve_preview_provider(ext)
        .is_some_and(|p| p.id() == id && p.version() == version)
        || SourceRevision::read(path) != Some(rev)
    {
        return Err("扩展或模型来源已切换，旧结果已丢弃".into());
    }
    Ok(())
}
fn prepare(
    cache: &Path,
    media: &AssetMediaRegistry,
    rt: &Runtime,
    path: &Path,
    cancel: &AtomicBool,
    version: &str,
) -> R<String> {
    if !path.is_absolute() {
        return Err("必须提供本地模型绝对路径".into());
    }
    check_library_ancestors(path).map_err(err)?;
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let rev = SourceRevision::read(path).ok_or("模型文件不可读")?;
    let protocol = rt
        .row
        .manifest
        .worker
        .protocol_version
        .ok_or("模型协议缺失")?;
    let filename = key(path, &rt.row.manifest.id, version, rev, protocol);
    let f = cache.join(&filename);
    let live = || check_active(media, rt, path, &ext, rev, cancel, version);
    live()?;
    existing_library_path(cache).map_err(err)?;
    fs::create_dir_all(cache).map_err(err)?;
    check_library_ancestors(cache).map_err(err)?;
    if existing_library_path(&f).map_err(err)? && read_mesh(&f, Some(protocol)).is_ok() {
        live()?;
        return Ok(filename);
    }
    let bytes = rt.render_model(path, cancel)?;
    live()?;
    validate_protocol(&bytes, protocol)?;
    let mut tmp = tempfile::NamedTempFile::new_in(cache).map_err(err)?;
    tmp.write_all(&bytes).map_err(err)?;
    tmp.flush().map_err(err)?;
    live()?;
    tmp.persist(&f).map_err(err)?;
    // Evict only previously generated model names, leave unrelated files untouched.
    let items = fs::read_dir(cache)
        .map_err(err)?
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().into_string().ok()?;
            if !safe_token(&name) || e.path() == f || !e.file_type().ok()?.is_file() {
                return None;
            }
            let m = e.metadata().ok()?;
            Some((e.path(), m.len(), m.modified().ok()?))
        })
        .collect::<Vec<_>>();
    for victim in
        crate::core::disk_cache::select_eviction_victims(&items, (128 << 20) - bytes.len() as u64)
    {
        if check_library_ancestors(&victim).is_ok() {
            let _ = fs::remove_file(victim);
        }
    }
    live()?;
    Ok(filename)
}
impl Host {
    pub(super) async fn load_model(
        &self,
        media: &Arc<AssetMediaRegistry>,
        cache: &Path,
        r: LoadRequest,
    ) -> R<LoadResult> {
        if r.path.len() > 32768 {
            return Err("模型路径超限".into());
        }
        let path = PathBuf::from(&r.path);
        let ext = super::actions::ext(&r.path);
        let Some(provider) = media.resolve_preview_provider(&ext) else {
            return Ok(LoadResult { path: None });
        };
        // Resolve through the existing winning preview provider, never pick an unrelated package.
        let rt = {
            let i = self.inner.lock().await;
            Self::check(&i)?;
            let Some(id) = provider.id().strip_prefix("extension:") else {
                return Ok(LoadResult { path: None });
            };
            let Some(active) = i.live.get(id) else {
                return Ok(LoadResult { path: None });
            };
            let rt = active.runtime.clone();
            if !rt.row.manifest.supports_mesh(&ext)
                || provider.version() != format!("{}-{}", rt.row.manifest.version, rt.row.digest)
            {
                return Ok(LoadResult { path: None });
            }
            rt
        };
        let task = self.actions.task(r.request_id, true)?;
        let cancel = task.cancel.clone();
        let cache = cache.to_owned();
        let media = media.clone();
        let version = provider.version().to_owned();
        let filename = tokio::task::spawn_blocking(move || {
            prepare(&cache, &media, &rt, &path, &cancel, &version)
        })
        .await
        .map_err(err)??;
        if task.cancel.load(Ordering::Acquire) {
            return Err("模型加载已取消".into());
        }
        Ok(LoadResult {
            path: Some(filename),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> Vec<u8> {
        let mut f = b"FLMESH01".to_vec();
        f.extend(1u32.to_le_bytes());
        for point in [[-1f32, 0., 0.], [1f32, 0., 0.], [0f32, 1., 0.]] {
            for n in point.into_iter().chain([0.0, 0.0, 1.0]) {
                f.extend(n.to_le_bytes());
            }
            f.extend([0, 127, 255, 255]);
        }
        f
    }
    #[test]
    fn model_requires_explicit_v3_or_v4_preview_and_preserves_old_capabilities() {
        let mut raw = serde_json::json!({"schemaVersion":1,"id":"io.filelane.test.model","name":"Model","version":"1.0.0","worker":{"entry":"worker.exe","protocolVersion":3},"capabilities":[{"kind":"preview","previewMode":"mesh","extensions":["obj"]},{"kind":"inspector","extensions":["obj"]}]});
        let m: super::super::package::Manifest = serde_json::from_value(raw.clone()).unwrap();
        m.validate().unwrap();
        assert!(m.supports_mesh("obj"));
        assert!(m.supports_reports());
        raw["worker"]["protocolVersion"] = serde_json::json!(4);
        let m: super::super::package::Manifest = serde_json::from_value(raw.clone()).unwrap();
        m.validate().unwrap();
        assert!(m.supports_mesh("obj"));
        assert!(m.supports_reports());
        raw["worker"]["protocolVersion"] = serde_json::json!(2);
        let m: super::super::package::Manifest = serde_json::from_value(raw.clone()).unwrap();
        assert!(m.validate().is_err());
        assert!(!m.supports_mesh("obj"));
        assert!(m.supports_reports());
        raw["worker"]["protocolVersion"] = serde_json::json!(3);
        raw["capabilities"][0]["kind"] = serde_json::json!("thumbnail");
        let m: super::super::package::Manifest = serde_json::from_value(raw).unwrap();
        assert!(m.validate().is_err());
    }
    #[test]
    fn mesh_header_vertex_limits() {
        let f = fixture();
        assert_eq!(validate(&f).unwrap(), 1);
        for (off, bad) in [
            (12, f32::NAN),
            (12, 1.01),
            (12, f32::INFINITY),
            (32, 0.0),
            (32, 2.0),
        ] {
            let mut badfile = f.clone();
            badfile[off..off + 4].copy_from_slice(&bad.to_le_bytes());
            assert!(validate(&badfile).is_err());
        }
        let mut bad = f.clone();
        bad[39] = 0;
        assert!(validate(&bad).is_err());
        let mut bad = f.clone();
        bad.push(0);
        assert!(validate(&bad).is_err());
        assert!(validate(&f[..f.len() - 1]).is_err());
        let mut bad = f.clone();
        bad[8..12].copy_from_slice(&(MAX_TRIANGLES + 1).to_le_bytes());
        assert!(validate(&bad).is_err());
    }
    #[test]
    fn serving_cache_rejects_external_and_malformed_data() {
        let t = tempfile::tempdir().unwrap();
        let cache = t.path().join(CACHE_DIR);
        fs::create_dir(&cache).unwrap();
        let token = "a".repeat(64) + ".flmesh";
        let file = cache.join(&token);
        fs::write(&file, fixture()).unwrap();
        assert_eq!(serve_cache(t.path(), &token).unwrap(), fixture());
        assert!(serve_cache(t.path(), "../document.flmesh").is_err());
        assert!(serve_cache(t.path(), &format!("/{token}")).is_err());
        assert!(serve_cache(t.path(), "C:/document.flmesh").is_err());
        fs::write(&file, b"poison").unwrap();
        assert!(serve_cache(t.path(), &token).is_err());
    }
}

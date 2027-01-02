//! The sole built-in extension host. Every enabled local extension is a real Cordis child fiber.
mod actions;
mod background;
mod catalog;
mod installed_index;
mod model;
mod model_format;
mod package;
mod report;
mod worker;
mod template_scan;
#[cfg(windows)]
mod worker_windows;
use crate::core::{BoxFuture, BridgeRegistry, HostPaths, services::AssetMediaRegistry};
use crate::shared::protocol::commands;
use cordis::{Context, FiberHandle, InjectSpec, Plugin, PreparedPlugin, Service};
use package::{Installed, Kind, Manifest, R, err};
use serde::{Deserialize, Serialize};
use std::{
    borrow::Cow,
    collections::BTreeMap,
    convert::Infallible,
    io,
    path::{Path, PathBuf},
    sync::Arc,
};
use worker::{Provider, Runtime};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    manifest: Manifest,
    enabled: bool,
    active: bool,
    error: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct InstallRequest {
    path: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Toggle {
    id: String,
    enabled: bool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Remove {
    id: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct PreviewRequest {
    path: String,
    max_size: Option<u32>,
}
enum InstallSource {
    Local(InstallRequest),
    Remote {
        archive: std::fs::File,
        entry: catalog::Entry,
    },
}
struct Active {
    handle: FiberHandle,
    runtime: Arc<Runtime>,
}
struct Inner {
    index: installed_index::Index,
    rows: Vec<Installed>,
    live: BTreeMap<String, Active>,
    errors: BTreeMap<String, String>,
    closing: bool,
}
struct Host {
    root: PathBuf,
    ctx: Context,
    inner: tokio::sync::Mutex<Inner>,
    actions: actions::Actions,
    catalog: catalog::Store,
}
impl Host {
    fn record(i: &Inner, row: &Installed) -> Record {
        Record {
            manifest: row.manifest.clone(),
            enabled: row.enabled,
            active: i.live.contains_key(&row.manifest.id),
            error: i.errors.get(&row.manifest.id).cloned(),
        }
    }
    async fn start(&self, i: &mut Inner, row: &Installed) -> R<()> {
        worker::allowed()?;
        if !row
            .manifest
            .capabilities
            .iter()
            .any(|c| row.manifest.enabled_kind(c.kind))
        {
            return Err("旧版本 worker 只支持媒体能力，请更新支持协议2的扩展".into());
        }
        let path = self.root.clone();
        let work = row.clone();
        tokio::task::spawn_blocking(move || package::verify(&path, &work))
            .await
            .map_err(err)??;
        let rt = Arc::new(Runtime::new(row.clone(), self.root.clone()));
        let plugin = Child {
            runtime: rt.clone(),
        };
        let handle = self
            .ctx
            .spawn(PreparedPlugin::from_input(plugin, ()))
            .await
            .map_err(err)?;
        i.live.insert(
            row.manifest.id.clone(),
            Active {
                handle,
                runtime: rt,
            },
        );
        i.errors.remove(&row.manifest.id);
        Ok(())
    }
    async fn stop(i: &mut Inner, id: &str) -> R<()> {
        if let Some(a) = i.live.remove(id) {
            a.runtime.stop();
            a.handle.dispose().await.map_err(err)?;
        }
        Ok(())
    }
    fn check(i: &Inner) -> R<()> {
        if i.closing {
            return Err("扩展宿主正在关闭".into());
        }
        Ok(())
    }
    async fn list(&self) -> R<serde_json::Value> {
        let i = self.inner.lock().await;
        Self::check(&i)?;
        Ok(
            serde_json::json!({"extensions":i.rows.iter().map(|r|Self::record(&i,r)).collect::<Vec<_>>(), "indexReadOnly": i.index.read_only(), "indexNotice": i.index.notice() }),
        )
    }
    async fn install_remote(&self, req: catalog::Selection) -> R<Record> {
        let _slot = self
            .catalog
            .downloads
            .try_acquire()
            .map_err(|_| "另一个扩展正在下载，请稍后再试")?;
        let entry = self.catalog.current_selection(&self.root, &req).await?;
        {
            let i = self.inner.lock().await;
            Self::check(&i)?;
            i.index.allow(Some(&entry.id))?;
            if i.rows.iter().any(|r| {
                r.manifest.id == entry.id
                    && package::version(&r.manifest.version) > package::version(&entry.version)
            }) {
                return Err("本机扩展版本较新，未下载或降级".into());
            }
        }
        let archive = catalog::download(&self.root, &entry).await?;
        self.install(InstallSource::Remote { archive, entry }).await
    }
    async fn install(&self, source: InstallSource) -> R<Record> {
        let mut i = self.inner.lock().await;
        Self::check(&i)?;
        let lease = i.index.write_lease(&self.root)?;
        let reserved = i.index.reserved_ids();
        let approved = i
            .rows
            .iter()
            .map(|r| {
                (
                    r.manifest.id.clone(),
                    (r.manifest.version.clone(), r.digest.clone()),
                )
            })
            .collect::<BTreeMap<_, _>>();
        let allow = move |row: &Installed| -> R<()> {
            if reserved.contains(&row.manifest.id) {
                return Err("此 ID 的安装记录已隔离，不能覆盖，请修复原始清单后重启".into());
            }
            if let Some((v, d)) = approved.get(&row.manifest.id) {
                if !(v == &row.manifest.version && d == &row.digest)
                    && package::version(&row.manifest.version) <= package::version(v)
                {
                    return Err("必须安装更高版本；同版本不同内容不得覆盖已批准扩展".into());
                }
            }
            Ok(())
        };
        let root = self.root.clone();
        let (row, created) = tokio::task::spawn_blocking(move || match source {
            InstallSource::Local(req) => package::import(&root, Path::new(&req.path), allow),
            InstallSource::Remote { archive, entry } => {
                package::import_checked(&root, archive, Some((&entry.id, &entry.version)), allow)
            }
        })
        .await
        .map_err(err)??;
        let id = row.manifest.id.clone();
        let old_idx = i.rows.iter().position(|r| r.manifest.id == id);
        let mut next = i.rows.clone();
        if let Some(n) = old_idx {
            if i.rows[n].digest == row.digest {
                return Ok(Self::record(&i, &i.rows[n]));
            }
            next[n] = row.clone();
        } else {
            next.push(row.clone());
        }
        // Only newly created payloads are ours to unwind. Never delete an existing version.
        if let Err(e) = i.index.save(&self.root, &next, &lease) {
            if created && i.index.check_source(&self.root).is_ok() {
                if let Err(cleanup) = package::remove_version(&self.root, &row) {
                    tracing::warn!(extension=%id,error=%cleanup,"unpublished package retained");
                }
            }
            return Err(e);
        }
        let old = old_idx.map(|n| i.rows[n].clone());
        i.rows = next;
        let pause = if old.is_some() {
            self.actions.background.pause_extension(&id, false)
        } else {
            Ok(())
        };
        self.actions.invalidate(&id);
        Self::stop(&mut i, &id).await?;
        if let Err(e) = pause {
            i.errors.insert(
                id.clone(),
                format!("新版本已保存为禁用；未能保存后台任务暂停状态：{e}"),
            );
            return Ok(Self::record(&i, &row));
        }
        i.errors.remove(&id);
        if let Some(old) = old {
            // Obsolete payload is no longer in the active manifest. Cleanup failure is non-destructive.
            if let Err(e) = package::remove_version(&self.root, &old) {
                tracing::warn!(extension=%id,error=%e,"old package retained");
            }
        }
        Ok(Self::record(&i, &row))
    }
    async fn toggle(&self, req: Toggle) -> R<Record> {
        let mut i = self.inner.lock().await;
        Self::check(&i)?;
        i.index.allow(Some(&req.id))?;
        let lease = i.index.write_lease(&self.root)?;
        let n = i
            .rows
            .iter()
            .position(|r| r.manifest.id == req.id)
            .ok_or("扩展不存在")?;
        let mut next = i.rows.clone();
        next[n].enabled = req.enabled;
        i.index.save(&self.root, &next, &lease)?;
        i.rows = next;
        let row = i.rows[n].clone();
        if req.enabled && !i.live.contains_key(&req.id) {
            if let Err(e) = self.start(&mut i, &row).await {
                i.errors.insert(req.id, e);
            }
        } else if !req.enabled {
            let pause = self.actions.background.pause_extension(&req.id, false);
            self.actions.invalidate(&req.id);
            Self::stop(&mut i, &req.id).await?;
            i.errors.remove(&req.id);
            if let Err(e) = pause {
                i.errors.insert(
                    req.id.clone(),
                    format!("已禁用扩展；未能保存后台任务暂停状态：{e}"),
                );
            }
        }
        Ok(Self::record(&i, &row))
    }
    async fn remove(&self, req: Remove) -> R<serde_json::Value> {
        let mut i = self.inner.lock().await;
        Self::check(&i)?;
        i.index.allow(Some(&req.id))?;
        let lease = i.index.write_lease(&self.root)?;
        let Some(n) = i.rows.iter().position(|r| r.manifest.id == req.id) else {
            return Ok(serde_json::json!({"removed":false}));
        };
        let mut next = i.rows.clone();
        let row = next.remove(n);
        i.index.save(&self.root, &next, &lease)?;
        i.rows = next;
        let pause = self.actions.background.pause_extension(&req.id, true);
        self.actions.invalidate(&req.id);
        Self::stop(&mut i, &req.id).await?;
        pause.map_err(|e| format!("已卸载扩展；未能清理后台任务配置：{e}"))?;
        i.errors.remove(&req.id);
        package::remove_version(&self.root, &row)?;
        Ok(serde_json::json!({"removed":true}))
    }
    async fn close(&self) {
        let mut i = self.inner.lock().await;
        i.closing = true;
        self.actions.stop();
        let handles = std::mem::take(&mut i.live);
        // Stop current requests before awaiting cleanup. Old cloned providers cannot publish new results.
        for a in handles.values() {
            a.runtime.stop()
        }
        drop(i);
        for (id, a) in handles {
            if let Err(e) = a.handle.dispose().await {
                tracing::warn!(extension=%id,error=%e,"extension disposal error");
            }
        }
    }
}
struct Child {
    runtime: Arc<Runtime>,
}
impl Plugin for Child {
    type Config = ();
    type Input = ();
    type PrepareError = Infallible;
    type ApplyError = io::Error;
    fn name(&self) -> Cow<'_, str> {
        Cow::Borrowed(&self.runtime.row.manifest.id)
    }
    fn inject(&self) -> InjectSpec {
        InjectSpec::none().require(AssetMediaRegistry::NAME)
    }
    fn prepare(&self, _: ()) -> Result<(), Infallible> {
        Ok(())
    }
    async fn apply(&self, ctx: Context, _: &()) -> Result<(), io::Error> {
        let rt = self.runtime.clone();
        let media = ctx
            .try_service::<AssetMediaRegistry>()
            .map_err(io::Error::other)?;
        let id = format!("extension:{}", rt.row.manifest.id);
        let version = format!("{}-{}", rt.row.manifest.version, rt.row.digest);
        // Each disposer names the exact registration, not its reusable ID.
        // This also releases any partial contributions if effect registration fails.
        struct Registrations(Vec<Box<dyn FnOnce() + Send>>);
        impl Drop for Registrations {
            fn drop(&mut self) {
                for dispose in self.0.drain(..) {
                    dispose();
                }
            }
        }
        let mut registrations = Registrations(Vec::new());
        for k in [Kind::Thumbnail, Kind::Preview] {
            if rt.row.manifest.capabilities.iter().any(|c| c.kind == k) {
                let provider = Arc::new(Provider {
                    runtime: rt.clone(),
                    kind: k,
                    version: version.clone(),
                    id: id.clone(),
                });
                let dispose = if k == Kind::Thumbnail {
                    media.register_thumb_provider(provider)
                } else {
                    media.register_preview_provider(provider)
                };
                registrations.0.push(dispose);
            }
        }
        let _ = ctx
            .effect(move || async move {
                rt.stop();
                drop(registrations);
                let _ = tokio::task::spawn_blocking(move || rt.wait()).await;
            })
            .map_err(io::Error::other)?;
        Ok(())
    }
}

pub struct ExtensionHostPlugin;
impl Plugin for ExtensionHostPlugin {
    type Config = ();
    type Input = ();
    type PrepareError = Infallible;
    type ApplyError = io::Error;
    fn name(&self) -> Cow<'_, str> {
        Cow::Borrowed("extension_host")
    }
    fn inject(&self) -> InjectSpec {
        InjectSpec::none()
            .require(BridgeRegistry::NAME)
            .require(HostPaths::NAME)
            .require(AssetMediaRegistry::NAME)
    }
    fn prepare(&self, _: ()) -> Result<(), Infallible> {
        Ok(())
    }
    async fn apply(&self, ctx: Context, _: &()) -> Result<(), io::Error> {
        let paths = ctx.try_service::<HostPaths>().map_err(io::Error::other)?;
        let bridge = ctx
            .try_service::<BridgeRegistry>()
            .map_err(io::Error::other)?;
        let media = ctx
            .try_service::<AssetMediaRegistry>()
            .map_err(io::Error::other)?;
        let root = paths.config_dir.join("extensions-v1");
        crate::core::fs_walk::existing_library_path(&root).map_err(io::Error::other)?;
        std::fs::create_dir_all(&root)?;
        crate::core::fs_walk::check_library_ancestors(&root).map_err(io::Error::other)?;
        let (index, rows) = installed_index::Index::open(&root);
        let actions = actions::Actions::new(&root).map_err(io::Error::other)?;
        let host = Arc::new(Host {
            root,
            actions,
            catalog: catalog::Store::new(),
            ctx: ctx.clone(),
            inner: tokio::sync::Mutex::new(Inner {
                index,
                rows: rows.clone(),
                live: BTreeMap::new(),
                errors: BTreeMap::new(),
                closing: false,
            }),
        });
        let _ = ctx.provide(Arc::new(crate::core::services::TemplateScanService(Arc::new(
            template_scan::Provider { host: Arc::downgrade(&host) },
        )))).map_err(io::Error::other)?;
        {
            let mut i = host.inner.lock().await;
            for row in &rows {
                if row.enabled {
                    if let Err(e) = host.start(&mut i, row).await {
                        i.errors.insert(row.manifest.id.clone(), e);
                    }
                }
            }
        }
        let list = host.clone();
        let install = host.clone();
        let toggle = host.clone();
        let remove = host.clone();
        let mut d: Vec<Box<dyn FnOnce() + Send>> = vec![];
        d.push(Box::new(bridge.register_typed(
            commands::EXTENSION_HOST_LIST,
            move |_: serde_json::Value| {
                let h = list.clone();
                async move { h.list().await }
            },
        )));
        d.push(Box::new(bridge.register_typed(
            commands::EXTENSION_HOST_INSTALL,
            move |r: InstallRequest| {
                let h = install.clone();
                async move { h.install(InstallSource::Local(r)).await }
            },
        )));
        d.push(Box::new(bridge.register_typed(
            commands::EXTENSION_HOST_SET_ENABLED,
            move |r: Toggle| {
                let h = toggle.clone();
                async move { h.toggle(r).await }
            },
        )));
        d.push(Box::new(bridge.register_typed(
            commands::EXTENSION_HOST_UNINSTALL,
            move |r: Remove| {
                let h = remove.clone();
                async move { h.remove(r).await }
            },
        )));
        let catalog_query = host.clone();
        d.push(Box::new(bridge.register_typed(
            commands::EXTENSION_HOST_CATALOG,
            move |r: catalog::Query| {
                let h = catalog_query.clone();
                async move { h.catalog.query(&h.root, r.force).await }
            },
        )));
        let remote = host.clone();
        d.push(Box::new(bridge.register_typed(
            commands::EXTENSION_HOST_INSTALL_REMOTE,
            move |r: catalog::Selection| {
                let h = remote.clone();
                async move { h.install_remote(r).await }
            },
        )));
        let tool = host.clone();
        d.push(Box::new(bridge.register_typed(
            commands::EXTENSION_HOST_RUN_TOOL,
            move |r: actions::RunTool| {
                let h = tool.clone();
                async move { h.run_tool(r).await }
            },
        )));
        let inspect = host.clone();
        d.push(Box::new(bridge.register_typed(
            commands::EXTENSION_HOST_INSPECT,
            move |r: actions::Inspect| {
                let h = inspect.clone();
                async move { h.inspect(r).await }
            },
        )));
        let bg_list = host.clone();
        d.push(Box::new(bridge.register_typed(
            commands::EXTENSION_HOST_LIST_BACKGROUND,
            move |_: serde_json::Value| {
                let h = bg_list.clone();
                async move { h.background_list().await }
            },
        )));
        let bg_config = host.clone();
        d.push(Box::new(bridge.register_typed(
            commands::EXTENSION_HOST_CONFIGURE_BACKGROUND,
            move |r: background::Configure| {
                let h = bg_config.clone();
                async move { h.background_configure(r).await }
            },
        )));
        let bg_run = host.clone();
        d.push(Box::new(bridge.register_typed(
            commands::EXTENSION_HOST_RUN_BACKGROUND,
            move |r: background::Run| {
                let h = bg_run.clone();
                async move { h.background_run(r).await }
            },
        )));
        let cancel = host.clone();
        d.push(Box::new(bridge.register_typed(
            commands::EXTENSION_HOST_CANCEL_TASK,
            move |r: actions::Cancel| {
                let h = cancel.clone();
                async move { Ok(serde_json::json!({"cancelled":h.actions.cancel(&r.request_id)})) }
            },
        )));
        // Exactly one scheduler for the actual host fiber. Keep only a Weak reference between ticks.
        let weak = Arc::downgrade(&host);
        let scheduler = tokio::spawn(async move {
            loop {
                tokio::time::sleep(std::time::Duration::from_millis(500)).await;
                let Some(h) = weak.upgrade() else { break };
                if h.inner.lock().await.closing {
                    break;
                }
                h.background_tick().await;
            }
        });
        let model_host = host.clone();
        let model_cache = paths.cache_dir.join(model::CACHE_DIR);
        let model_media = media.clone();
        d.push(Box::new(bridge.register_typed(
            commands::EXTENSION_HOST_LOAD_MODEL,
            move |r: model::LoadRequest| {
                let h = model_host.clone();
                let cache = model_cache.clone();
                let media = model_media.clone();
                async move { h.load_model(&media, &cache, r).await }
            },
        )));
        let cache = paths.cache_dir.join("extension-preview");
        d.push(Box::new(bridge.register_typed(
            commands::EXTENSION_HOST_RENDER_PREVIEW,
            move |r: PreviewRequest| {
                let media = media.clone();
                let cache = cache.clone();
                async move {
                    tokio::task::spawn_blocking(move || render_preview(&media, &cache, r))
                        .await
                        .map_err(err)?
                }
            },
        )));
        let _ = ctx
            .effect(move || async move {
                for dispose in d {
                    dispose()
                }
                host.close().await;
                let _ = scheduler.await;
            })
            .map_err(io::Error::other)?;
        Ok(())
    }
}

fn render_preview(
    media: &AssetMediaRegistry,
    cache: &Path,
    r: PreviewRequest,
) -> R<serde_json::Value> {
    let path = Path::new(&r.path);
    let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("");
    let Some(p) = media.resolve_preview_provider(ext) else {
        return Ok(serde_json::json!({"path":null}));
    };
    use crate::core::thumb_revision::SourceRevision;
    use sha2::{Digest, Sha256};
    let size = r.max_size.unwrap_or(1536).clamp(1, 2048);
    crate::core::fs_walk::check_library_ancestors(path).map_err(err)?;
    let rev = SourceRevision::read(path).ok_or("预览来源不可读")?;
    let mut h = Sha256::new();
    for part in [
        r.path.as_str(),
        p.id(),
        p.version(),
        &rev.token(),
        &size.to_string(),
    ] {
        h.update((part.len() as u64).to_le_bytes());
        h.update(part.as_bytes());
    }
    let active = || {
        media
            .resolve_preview_provider(ext)
            .is_some_and(|current| current.id() == p.id() && current.version() == p.version())
    };
    crate::core::fs_walk::existing_library_path(cache).map_err(err)?;
    std::fs::create_dir_all(cache).map_err(err)?;
    crate::core::fs_walk::check_library_ancestors(cache).map_err(err)?;
    let saved = cache.join(format!("{:x}.png", h.finalize()));
    if crate::core::fs_walk::existing_library_path(&saved).map_err(err)?
        && std::fs::metadata(&saved)
            .is_ok_and(|m| m.is_file() && m.len() > 8 && m.len() <= 32 << 20)
        && active()
    {
        return Ok(serde_json::json!({"path":saved}));
    }
    let raw = p.generate(path, size)?;
    let image =
        image::RgbaImage::from_raw(raw.width, raw.height, raw.rgba).ok_or("扩展图像像素无效")?;
    let mut temp = tempfile::Builder::new()
        .prefix("preview-")
        .suffix(".png")
        .tempfile_in(cache)
        .map_err(err)?;
    image::DynamicImage::ImageRgba8(image)
        .write_to(&mut temp, image::ImageFormat::Png)
        .map_err(err)?;
    if !active() || SourceRevision::read(path) != Some(rev) {
        return Err("扩展或来源已切换，已丢弃旧结果".into());
    }
    temp.persist(&saved).map_err(err)?;
    // Periodic eviction is restricted to known host-generated names and never touches source files.
    static WRITES: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    if WRITES.fetch_add(1, std::sync::atomic::Ordering::Relaxed) % 32 == 0 {
        let entries = std::fs::read_dir(cache)
            .map_err(err)?
            .flatten()
            .filter_map(|e| {
                let name = e.file_name().into_string().ok()?;
                let key = name.strip_suffix(".png")?;
                if key.len() != 64
                    || !key.bytes().all(|b| b.is_ascii_hexdigit())
                    || !e.file_type().ok()?.is_file()
                    || e.path() == saved
                {
                    return None;
                }
                let m = e.metadata().ok()?;
                Some((e.path(), m.len(), m.modified().ok()?))
            })
            .collect::<Vec<_>>();
        for victim in crate::core::disk_cache::select_eviction_victims(&entries, 128 << 20) {
            if crate::core::fs_walk::check_library_ancestors(&victim).is_ok() {
                let _ = std::fs::remove_file(victim);
            }
        }
    }
    Ok(serde_json::json!({"path":saved}))
}
pub(crate) use model::serve_cache;
pub fn spawn(ctx: &Context) -> BoxFuture<R<FiberHandle>> {
    let ctx = ctx.clone();
    Box::pin(async move {
        ctx.spawn(PreparedPlugin::from_input(ExtensionHostPlugin, ()))
            .await
            .map_err(err)
    })
}

//! One-shot native worker, a bounded private input copy and fixed PNG output.
use super::package::{self, Installed, Kind, R, err};
use crate::core::fs_walk::check_library_ancestors;
use crate::core::services::{AssetThumbProvider, RawThumbOutput, ThumbCostTier};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
pub const BUSY: &str = "此扩展忙，请重试";
const WAIT: Duration = Duration::from_secs(15);
const INPUT_LIMIT: u64 = 512 << 20;
const MAX_REPLY: u64 = 64 << 10;
const MAX_PNG: u64 = 32 << 20;

#[cfg(windows)]
pub fn allowed() -> R<()> {
    if crate::core::admin_mode::checked_process_elevation().map_err(err)? {
        return Err("管理员模式禁止运行扩展 worker，请普通权限重启 FileLane".into());
    }
    Ok(())
}
#[cfg(not(windows))]
pub fn allowed() -> R<()> {
    Err("此版本的本地 EXE 扩展只支持 Windows".into())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Request<'a> {
    protocol_version: u32,
    operation: &'a str,
    path: &'a Path,
    output_path: &'a Path,
    max_width: u32,
    max_height: u32,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ModelRequest<'a> {
    protocol_version: u32,
    operation: &'static str,
    path: &'a Path,
    output_path: &'a Path,
}
#[derive(Serialize)]
#[serde(rename_all="camelCase")]
struct TemplateScanRequest<'a> {
    protocol_version: u32,
    operation: &'static str,
    capability_id: &'a str,
    path: &'a Path,
    size_bytes: u64,
    output_path: &'a Path,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Reply {
    ok: bool,
    #[serde(default)]
    error: Option<String>,
}

pub struct Runtime {
    pub row: Installed,
    pub root: PathBuf,
    pub alive: AtomicBool,
    concurrency: std::sync::Mutex<()>,
}
impl Runtime {
    pub fn new(row: Installed, root: PathBuf) -> Self {
        Self {
            row,
            root,
            alive: AtomicBool::new(true),
            concurrency: std::sync::Mutex::new(()),
        }
    }
    pub fn stop(&self) {
        self.alive.store(false, Ordering::Release)
    }
    pub fn wait(&self) {
        let _done = self.concurrency.lock();
    }
    pub fn check(&self) -> R<()> {
        if !self.alive.load(Ordering::Acquire) {
            return Err("扩展已禁用".into());
        }
        allowed()
    }
    fn render(&self, kind: Kind, p: &Path, size: u32) -> R<image::DynamicImage> {
        let _one = self.concurrency.lock().map_err(err)?;
        self.check()?;
        if !p.is_absolute() {
            return Err("必须提供本地绝对文件路径".into());
        }
        check_library_ancestors(p).map_err(err)?;
        let ext = p
            .extension()
            .and_then(|x| x.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if !self.row.manifest.supports(kind, &ext) {
            return Err("扩展未声明此格式".into());
        }
        let exe = package::verify(&self.root, &self.row)?;
        let meta = fs::metadata(p).map_err(err)?;
        if !meta.is_file() || meta.len() > INPUT_LIMIT {
            return Err("输入必须为本地普通文件，且不大于512MiB".into());
        }
        let work = tempfile::Builder::new()
            .prefix("worker-")
            .tempdir_in(&self.root)
            .map_err(err)?;
        let input = work.path().join(format!("input.{ext}"));
        let output = work.path().join("output.png");
        if std::io::copy(
            &mut fs::File::open(p).map_err(err)?.take(meta.len() + 1),
            &mut fs::File::create_new(&input).map_err(err)?,
        )
        .map_err(err)?
            != meta.len()
        {
            return Err("输入文件在复制时变化".into());
        }
        let size = size.clamp(1, 2048);
        let request = Request {
            protocol_version: 1,
            operation: if kind == Kind::Preview {
                "preview"
            } else {
                "thumbnail"
            },
            path: &input,
            output_path: &output,
            max_width: size,
            max_height: size,
        };
        let (buf, status) = self.execute(
            &exe,
            work.path(),
            &request,
            Some((&output, MAX_PNG)),
            false,
            &AtomicBool::new(false),
        )?;
        let reply: Reply = serde_json::from_slice(&buf).map_err(err)?;
        if !status || !reply.ok {
            return Err(reply.error.unwrap_or_else(|| "扩展 worker 返回失败".into()));
        }
        check_library_ancestors(&output).map_err(err)?;
        if !fs::metadata(&output).map_err(err)?.is_file() {
            return Err("缺少固定输出 PNG".into());
        }
        let mut bytes = vec![];
        fs::File::open(output)
            .map_err(err)?
            .take(MAX_PNG + 1)
            .read_to_end(&mut bytes)
            .map_err(err)?;
        if bytes.len() as u64 > MAX_PNG {
            return Err("PNG 输出超限".into());
        }
        // Limit allocation before decoding. PNG IHDR dimensions must fit the requested rectangle.
        let w = u32::from_be_bytes(
            bytes
                .get(16..20)
                .ok_or("PNG 缺少宽度")?
                .try_into()
                .map_err(err)?,
        );
        let h = u32::from_be_bytes(
            bytes
                .get(20..24)
                .ok_or("PNG 缺少高度")?
                .try_into()
                .map_err(err)?,
        );
        if !bytes.starts_with(b"\x89PNG\r\n\x1a\n")
            || bytes.get(12..16) != Some(b"IHDR")
            || w == 0
            || h == 0
            || w > size
            || h > size
        {
            return Err("扩展 PNG 尺寸或头部不符合请求".into());
        }
        image::load_from_memory_with_format(&bytes, image::ImageFormat::Png).map_err(err)
    }
    pub fn render_model(&self, p: &Path, cancel: &AtomicBool) -> R<Vec<u8>> {
        let started = Instant::now();
        let _one = loop {
            self.check()?;
            if cancel.load(Ordering::Acquire) {
                return Err("模型加载已取消".into());
            }
            match self.concurrency.try_lock() {
                Ok(guard) => break guard,
                Err(std::sync::TryLockError::WouldBlock) if started.elapsed() < WAIT => {
                    std::thread::sleep(Duration::from_millis(25))
                }
                _ => return Err(BUSY.into()),
            }
        };
        if !p.is_absolute() {
            return Err("必须提供本地绝对文件路径".into());
        }
        check_library_ancestors(p).map_err(err)?;
        let ext = p
            .extension()
            .and_then(|x| x.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if !self.row.manifest.supports_mesh(&ext) {
            return Err("扩展未声明此模型预览格式".into());
        }
        let exe = package::verify(&self.root, &self.row)?;
        let meta = fs::metadata(p).map_err(err)?;
        if !meta.is_file() || meta.len() > INPUT_LIMIT {
            return Err("输入必须为本地普通文件且不大于512MiB".into());
        }
        let rev = crate::core::thumb_revision::SourceRevision::read(p).ok_or("模型源文件不可读")?;
        let work = tempfile::Builder::new()
            .prefix("worker-model-")
            .tempdir_in(&self.root)
            .map_err(err)?;
        let input = work.path().join(format!("input.{ext}"));
        let output = work.path().join("output.flmesh");
        let mut src = fs::File::open(p).map_err(err)?;
        let mut out = fs::File::create_new(&input).map_err(err)?;
        let mut buf = [0u8; 128 * 1024];
        let mut copied = 0u64;
        loop {
            self.check()?;
            if cancel.load(Ordering::Acquire) {
                return Err("模型加载已取消".into());
            }
            let n = src.read(&mut buf).map_err(err)?;
            if n == 0 {
                break;
            }
            copied += n as u64;
            if copied > meta.len() {
                return Err("模型源文件在复制时变化".into());
            }
            out.write_all(&buf[..n]).map_err(err)?;
        }
        drop(out);
        if copied != meta.len() || crate::core::thumb_revision::SourceRevision::read(p) != Some(rev)
        {
            return Err("模型源文件在复制时变化".into());
        }
        let mut permissions = fs::metadata(&input).map_err(err)?.permissions();
        permissions.set_readonly(true);
        fs::set_permissions(&input, permissions).map_err(err)?;
        let _cleanup = ReadOnlyCleanup(vec![input.clone()]);
        let protocol = self
            .row
            .manifest
            .worker
            .protocol_version
            .ok_or("模型协议缺失")?;
        let request = ModelRequest {
            protocol_version: protocol,
            operation: "model",
            path: &input,
            output_path: &output,
        };
        let (bytes, status) = self.execute(
            &exe,
            work.path(),
            &request,
            Some((&output, super::model::max_mesh(protocol))),
            false,
            cancel,
        )?;
        let reply: Reply = serde_json::from_slice(&bytes).map_err(err)?;
        if !status || !reply.ok {
            return Err(reply
                .error
                .unwrap_or_else(|| "扩展模型 worker 返回失败".into()));
        }
        let data = super::model::read_mesh(&output, Some(protocol))?;
        self.check()?;
        if cancel.load(Ordering::Acquire) {
            return Err("模型加载已取消".into());
        }
        if crate::core::thumb_revision::SourceRevision::read(p) != Some(rev) {
            return Err("模型源文件在加载期间发生变化，旧结果已丢弃".into());
        }
        Ok(data)
    }

    /// Protocol 5: one immutable .tdraw input copy and one fixed slots.json
    /// result. Reuse the existing process job, timeout, verification, and
    /// cancellation path rather than introducing an executable RPC interpreter.
    pub(super) fn scan_template(
        &self, p: &Path, capability: &str, cancel: &AtomicBool,
    ) -> R<Vec<crate::shared::domain::TemplateSlotDescriptor>> {
        let started = Instant::now();
        let _one = loop {
            self.check()?;
            if cancel.load(Ordering::Acquire) { return Err("任务已取消".into()); }
            match self.concurrency.try_lock() {
                Ok(guard) => break guard,
                Err(std::sync::TryLockError::WouldBlock) if started.elapsed() < WAIT => {
                    std::thread::sleep(Duration::from_millis(25))
                }
                _ => return Err(BUSY.into()),
            }
        };
        if !p.is_absolute() || p.extension().is_none_or(|x| !x.eq_ignore_ascii_case("tdraw")) {
            return Err("必须提供本地绝对.tdraw文件路径".into());
        }
        check_library_ancestors(p).map_err(err)?;
        if self.row.manifest.worker.protocol_version != Some(5)
            || !self.row.manifest.capabilities.iter().any(|cap| {
                cap.kind == Kind::TemplateScan && cap.key() == capability && cap.accepts("tdraw")
            })
        {
            return Err("此扩展未声明对应的模板扫描能力".into());
        }
        let exe = package::verify(&self.root, &self.row)?;
        let meta = fs::metadata(p).map_err(err)?;
        if !meta.is_file() || meta.len() > INPUT_LIMIT {
            return Err("模板输入必须为普通文件且不大于512MiB".into());
        }
        let rev = crate::core::thumb_revision::SourceRevision::read(p).ok_or("模板源文件不可读")?;
        let work = tempfile::Builder::new().prefix("worker-template-").tempdir_in(&self.root).map_err(err)?;
        let input = work.path().join("input.tdraw");
        let output = work.path().join("slots.json");
        let mut src = fs::File::open(p).map_err(err)?;
        let mut out = fs::File::create_new(&input).map_err(err)?;
        let mut buf = [0u8; 128 * 1024];
        let mut copied = 0u64;
        loop {
            self.check()?;
            if cancel.load(Ordering::Acquire) { return Err("任务已取消".into()); }
            let count = src.read(&mut buf).map_err(err)?;
            if count == 0 { break; }
            copied += count as u64;
            if copied > meta.len() { return Err("模板在复制时变化".into()); }
            out.write_all(&buf[..count]).map_err(err)?;
        }
        drop(out);
        if copied != meta.len() || crate::core::thumb_revision::SourceRevision::read(p) != Some(rev) {
            return Err("模板源文件在复制时变化".into());
        }
        let mut permissions = fs::metadata(&input).map_err(err)?.permissions();
        permissions.set_readonly(true);
        let _cleanup = ReadOnlyCleanup(vec![input.clone()]);
        fs::set_permissions(&input, permissions).map_err(err)?;
        let request = TemplateScanRequest {
            protocol_version: 5, operation:"template_scan", capability_id:capability,
            path:&input, size_bytes:meta.len(), output_path:&output,
        };
        let (raw,status) = self.execute(&exe,work.path(),&request,
            Some((&output,super::template_scan::MAX_BYTES)),false,cancel)?;
        let reply: Reply = serde_json::from_slice(&raw).map_err(err)?;
        if !status || !reply.ok {
            return Err(reply.error.unwrap_or_else(|| "模板扫描 worker 返回失败".into()));
        }
        let slots = super::template_scan::read_slots(&output)?;
        self.check()?;
        if cancel.load(Ordering::Acquire) { return Err("任务已取消".into()); }
        if crate::core::thumb_revision::SourceRevision::read(p) != Some(rev) {
            return Err("模板源文件在扫描期间发生变化，旧结果已丢弃".into());
        }
        Ok(slots)
    }
    fn execute<T: Serialize>(
        &self,
        exe: &Path,
        work: &Path,
        request: &T,
        output: Option<(&Path, u64)>,
        low_priority: bool,
        cancel: &AtomicBool,
    ) -> R<(Vec<u8>, bool)> {
        let stdin = work.join("request");
        let stdout = work.join("response");
        let bytes = serde_json::to_vec(request).map_err(err)?;
        if bytes.len() as u64 > MAX_REPLY {
            return Err("扩展请求超限".into());
        }
        let mut req = fs::File::create_new(&stdin).map_err(err)?;
        req.write_all(&bytes).map_err(err)?;
        req.write_all(b"\n").map_err(err)?;
        drop(req);
        self.check()?;
        if cancel.load(Ordering::Acquire) {
            return Err("任务已取消".into());
        }
        #[cfg(not(windows))]
        return Err("仅支持 Windows".into());
        #[cfg(windows)]
        {
            // Protocol 4 may invoke complex native decoders, so cap each process's
            // committed memory before it starts; older protocol limits are unchanged.
            let memory_limit =
                matches!(self.row.manifest.worker.protocol_version, Some(4 | 5)).then_some(768usize << 20);
            let child = super::worker_windows::Child::launch(
                exe,
                work,
                &stdin,
                &stdout,
                low_priority,
                memory_limit,
            )?;
            let start = Instant::now();
            let status = loop {
                if !self.alive.load(Ordering::Acquire)
                    || cancel.load(Ordering::Acquire)
                    || start.elapsed() > WAIT
                    || fs::metadata(&stdout).is_ok_and(|m| m.len() > MAX_REPLY)
                    || output.is_some_and(|(p, max)| fs::metadata(p).is_ok_and(|m| m.len() > max))
                {
                    child.kill();
                    return Err("扩展超时、任务已取消、已禁用或输出超限".into());
                }
                match child.status() {
                    Ok(Some(s)) => break s,
                    Ok(None) => (),
                    Err(e) => {
                        child.kill();
                        return Err(err(e));
                    }
                }
                std::thread::sleep(Duration::from_millis(25));
            };
            self.check()?;
            if cancel.load(Ordering::Acquire) {
                return Err("任务已取消".into());
            }
            check_library_ancestors(&stdout).map_err(err)?;
            let mut buf = vec![];
            fs::File::open(&stdout)
                .map_err(err)?
                .take(MAX_REPLY + 1)
                .read_to_end(&mut buf)
                .map_err(err)?;
            if buf.len() as u64 > MAX_REPLY {
                return Err("扩展响应超限".into());
            }
            Ok((buf, status))
        }
    }
    pub fn report(
        &self,
        kind: Kind,
        capability: &str,
        paths: &[String],
        cancel: &AtomicBool,
    ) -> R<super::report::Report> {
        let started = Instant::now();
        let _one = loop {
            self.check()?;
            if cancel.load(Ordering::Acquire) {
                return Err("任务已取消".into());
            }
            match self.concurrency.try_lock() {
                Ok(g) => break g,
                Err(std::sync::TryLockError::WouldBlock)
                    if kind != Kind::Background && started.elapsed() < WAIT =>
                {
                    std::thread::sleep(Duration::from_millis(25))
                }
                _ => return Err(BUSY.into()),
            }
        };
        if !self.row.manifest.supports_reports() {
            return Err("旧 worker 不支持报告协议".into());
        }
        let cap = self
            .row
            .manifest
            .capabilities
            .iter()
            .find(|c| c.kind == kind && c.key() == capability)
            .ok_or("扩展未声明此能力")?;
        if !matches!(kind, Kind::Tool | Kind::Inspector | Kind::Background)
            || paths.is_empty()
            || paths.len() > 16
        {
            return Err("操作需要选择1至16个普通文件".into());
        }
        let exe = package::verify(&self.root, &self.row)?;
        let work = tempfile::Builder::new()
            .prefix("worker-")
            .tempdir_in(&self.root)
            .map_err(err)?;
        let mut bytes = 0u64;
        let mut inputs = vec![];
        let mut cleanup = ReadOnlyCleanup(vec![]);
        let mut signatures = vec![];
        let mut seen = std::collections::HashSet::new();
        for (n, path) in paths.iter().enumerate() {
            self.check()?;
            if cancel.load(Ordering::Acquire) {
                return Err("任务已取消".into());
            }
            let p = Path::new(path);
            check_library_ancestors(p).map_err(err)?;
            let canonical = p.canonicalize().map_err(err)?;
            if !seen.insert(canonical.clone()) {
                return Err("输入文件重复".into());
            }
            let meta = fs::metadata(p).map_err(err)?;
            let size = meta.len();
            bytes = bytes
                .checked_add(size)
                .filter(|b| *b <= INPUT_LIMIT)
                .ok_or("输入总量大于512MiB")?;
            let rev =
                crate::core::thumb_revision::SourceRevision::read(p).ok_or("输入文件不可读")?;
            let file_name = p.file_name().and_then(|n| n.to_str()).ok_or("无效文件名")?;
            let ext = p
                .extension()
                .and_then(|n| n.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            if !meta.is_file() || !cap.accepts(&ext) {
                return Err("扩展不支持所选文件格式".into());
            }
            let folder = work.path().join(format!("input-{n}"));
            fs::create_dir(&folder).map_err(err)?;
            // The worker gets a private copy; preserving the filename does not reveal its original parent directory.
            let target = folder.join(file_name);
            let mut src = fs::File::open(p).map_err(err)?;
            let mut out = fs::File::create_new(&target).map_err(err)?;
            let mut buf = [0u8; 128 * 1024];
            let mut copied = 0u64;
            loop {
                if !self.alive.load(Ordering::Acquire) || cancel.load(Ordering::Acquire) {
                    return Err("任务已取消".into());
                }
                let count = src.read(&mut buf).map_err(err)?;
                if count == 0 {
                    break;
                }
                copied += count as u64;
                if copied > size {
                    return Err("输入文件在复制时变化".into());
                }
                out.write_all(&buf[..count]).map_err(err)?;
            }
            drop(out);
            if copied != size || crate::core::thumb_revision::SourceRevision::read(p) != Some(rev) {
                return Err("输入文件在复制时变化".into());
            }
            let mut permissions = fs::metadata(&target).map_err(err)?.permissions();
            permissions.set_readonly(true);
            fs::set_permissions(&target, permissions).map_err(err)?;
            cleanup.0.push(target.clone());
            signatures.push((p.to_owned(), rev));
            inputs.push(Input {
                path: target,
                file_name: file_name.into(),
                size_bytes: size,
            });
        }
        // Remove read-only attributes before dropping the private work directory (Windows cleanup).
        let request = ReportRequest {
            protocol_version: 2,
            operation: kind.key(),
            capability_id: capability,
            inputs,
        };
        let (raw, status) = self.execute(
            &exe,
            work.path(),
            &request,
            None,
            kind == Kind::Background,
            cancel,
        )?;
        let result = super::report::parse(&raw, status)?;
        self.check()?;
        if cancel.load(Ordering::Acquire) {
            return Err("任务已取消".into());
        }
        if signatures
            .iter()
            .any(|(p, r)| crate::core::thumb_revision::SourceRevision::read(p) != Some(*r))
        {
            return Err("源文件在扩展运行期间发生变化，旧结果已丢弃".into());
        }
        Ok(result)
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Input {
    path: PathBuf,
    file_name: String,
    size_bytes: u64,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ReportRequest<'a> {
    protocol_version: u32,
    operation: &'a str,
    capability_id: &'a str,
    inputs: Vec<Input>,
}
struct ReadOnlyCleanup(Vec<PathBuf>);
impl Drop for ReadOnlyCleanup {
    fn drop(&mut self) {
        for p in &self.0 {
            if check_library_ancestors(p).is_ok() {
                if let Ok(m) = fs::metadata(p) {
                    let mut permissions = m.permissions();
                    permissions.set_readonly(false);
                    let _ = fs::set_permissions(p, permissions);
                }
            }
        }
    }
}
pub struct Provider {
    pub runtime: Arc<Runtime>,
    pub kind: Kind,
    pub version: String,
    pub id: String,
}
impl AssetThumbProvider for Provider {
    fn id(&self) -> &str {
        &self.id
    }
    fn version(&self) -> &str {
        &self.version
    }
    fn priority(&self) -> i32 {
        100
    }
    fn cost_tier(&self) -> ThumbCostTier {
        ThumbCostTier::Heavy
    }
    fn supports_ext(&self, ext: &str) -> bool {
        self.runtime.alive.load(Ordering::Acquire)
            && self.runtime.row.manifest.supports(self.kind, ext)
    }
    fn generate(&self, p: &Path, max_dim: u32) -> R<RawThumbOutput> {
        let img = self.runtime.render(self.kind, p, max_dim)?;
        Ok(RawThumbOutput {
            width: img.width(),
            height: img.height(),
            rgba: img.into_rgba8().into_raw(),
            source_width: None,
            source_height: None,
        })
    }
    fn is_external(&self) -> bool {
        true
    }
}

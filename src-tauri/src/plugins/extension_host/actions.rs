//! Shared foreground execution, cancellable request IDs and revision-keyed inspector cache.
use super::{
    Host,
    background::Background,
    package::{Capability, Kind, R, err},
    report::Report,
    worker::Runtime,
};
use crate::core::{fs_walk::check_library_ancestors, thumb_revision::SourceRevision};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, VecDeque},
    path::Path,
    sync::{
        Arc, Mutex, Weak,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RunTool {
    pub id: String,
    pub capability_id: Option<String>,
    pub paths: Vec<String>,
    pub request_id: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Inspect {
    pub path: String,
    pub request_id: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Cancel {
    pub request_id: String,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Group {
    pub extension_id: String,
    pub capability_id: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub report: Option<Report>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cached: Option<bool>,
}
pub struct Selection {
    pub rt: Arc<Runtime>,
    pub cap: Capability,
}
impl Selection {
    pub fn label(&self) -> String {
        self.cap
            .label
            .clone()
            .unwrap_or_else(|| self.rt.row.manifest.name.clone())
    }
}
pub struct Task {
    pub cancel: Arc<AtomicBool>,
    id: Option<String>,
    requests: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
    _permit: Option<OwnedSemaphorePermit>,
}
impl Drop for Task {
    fn drop(&mut self) {
        // Dropping an IPC future (e.g. window closed) must not leave its worker running.
        self.cancel.store(true, Ordering::Release);
        if let Some(id) = &self.id {
            if let Ok(mut q) = self.requests.lock() {
                if q.get(id).is_some_and(|v| Arc::ptr_eq(v, &self.cancel)) {
                    q.remove(id);
                }
            }
        }
    }
}
type CacheKey = (String, String, String, String);
struct CacheItem {
    key: CacheKey,
    report: Report,
    valid_until: Instant,
}
pub struct Actions {
    foreground: Arc<Semaphore>,
    requests: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
    cache: Mutex<VecDeque<CacheItem>>,
    inspector_flights: Mutex<HashMap<CacheKey, Weak<tokio::sync::Mutex<()>>>>,
    pub background: Background,
}
impl Actions {
    pub fn new(root: &Path) -> R<Self> {
        Ok(Self {
            foreground: Arc::new(Semaphore::new(4)),
            requests: Arc::new(Mutex::new(HashMap::new())),
            cache: Mutex::new(VecDeque::new()),
            inspector_flights: Mutex::new(HashMap::new()),
            background: Background::load(root)?,
        })
    }
    pub fn task(&self, id: Option<String>, foreground: bool) -> R<Task> {
        let permit = if foreground {
            Some(
                self.foreground
                    .clone()
                    .try_acquire_owned()
                    .map_err(|_| "扩展任务过多，请稍后重试")?,
            )
        } else {
            None
        };
        let cancel = Arc::new(AtomicBool::new(false));
        if let Some(id) = &id {
            if id.is_empty() || id.len() > 128 || id.chars().any(char::is_control) {
                return Err("请求 ID 不合法".into());
            }
            let mut q = self.requests.lock().map_err(err)?;
            if q.len() >= 32 || q.contains_key(id) {
                return Err("请求 ID 已活动或队列超限".into());
            }
            q.insert(id.clone(), cancel.clone());
        }
        Ok(Task {
            cancel,
            id,
            requests: self.requests.clone(),
            _permit: permit,
        })
    }
    pub fn cancel(&self, id: &str) -> bool {
        self.requests
            .lock()
            .ok()
            .and_then(|q| q.get(id).cloned())
            .is_some_and(|v| {
                v.store(true, Ordering::Release);
                true
            })
    }
    pub fn stop(&self) {
        if let Ok(q) = self.requests.lock() {
            for v in q.values() {
                v.store(true, Ordering::Release)
            }
        }
        self.background.cancel_all();
    }
    pub fn invalidate(&self, id: &str) {
        if let Ok(mut cache) = self.cache.lock() {
            cache.retain(|entry| entry.key.0 != id)
        }
    }
    fn flight(&self, key: &CacheKey) -> R<Arc<tokio::sync::Mutex<()>>> {
        let mut flights = self.inspector_flights.lock().map_err(err)?;
        flights.retain(|_, v| v.strong_count() > 0);
        if let Some(current) = flights.get(key).and_then(Weak::upgrade) {
            return Ok(current);
        }
        let flight = Arc::new(tokio::sync::Mutex::new(()));
        flights.insert(key.clone(), Arc::downgrade(&flight));
        Ok(flight)
    }
    fn hit(&self, key: &CacheKey) -> Option<Report> {
        self.cache
            .lock()
            .ok()?
            .iter()
            .find(|c| &c.key == key && c.valid_until > Instant::now())
            .map(|c| c.report.clone())
    }
    fn store(&self, key: CacheKey, report: Report) {
        if let Ok(mut c) = self.cache.lock() {
            let now = Instant::now();
            c.retain(|entry| entry.valid_until > now && entry.key != key);
            while c.len() >= 128 {
                c.pop_front();
            }
            c.push_back(CacheItem {
                key,
                report,
                valid_until: now + Duration::from_secs(300),
            });
        }
    }
}
pub fn ext(path: &str) -> String {
    Path::new(path)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}
pub fn validate_paths(paths: &[String], cap: &Capability, empty: bool) -> R<()> {
    if (!empty && paths.is_empty()) || paths.len() > 16 {
        return Err("需要选择1至16个普通文件".into());
    }
    let mut bytes = 0u64;
    let mut seen = std::collections::HashSet::new();
    for raw in paths {
        if raw.len() > 32768 {
            return Err("文件路径超限".into());
        }
        let p = Path::new(raw);
        check_library_ancestors(p).map_err(err)?;
        let m = std::fs::metadata(p).map_err(err)?;
        if !m.is_file() || !cap.accepts(&ext(raw)) {
            return Err("扩展不支持所选路径或文件格式".into());
        }
        if !seen.insert(p.canonicalize().map_err(err)?) {
            return Err("输入文件重复".into());
        }
        bytes = bytes
            .checked_add(m.len())
            .filter(|n| *n <= 512 << 20)
            .ok_or("输入总量超过512MiB")?;
    }
    Ok(())
}
impl Host {
    pub async fn select(&self, id: &str, kind: Kind, cap_id: Option<&str>) -> R<Selection> {
        let i = self.inner.lock().await;
        Host::check(&i)?;
        let live = i.live.get(id).ok_or("扩展未启用")?;
        if !live.runtime.row.manifest.enabled_kind(kind) {
            return Err("旧 worker 不支持此能力".into());
        }
        let mut selected = live
            .runtime
            .row
            .manifest
            .capabilities
            .iter()
            .filter(|c| c.kind == kind && cap_id.is_none_or(|x| x == c.key()));
        let cap = selected.next().ok_or("未声明该能力")?.clone();
        if selected.next().is_some() {
            return Err("有多个能力，请明确能力 ID".into());
        }
        Ok(Selection {
            rt: live.runtime.clone(),
            cap,
        })
    }
    pub async fn run_tool(&self, r: RunTool) -> R<Group> {
        let task = self.actions.task(r.request_id, true)?;
        let Selection { rt, cap } = self
            .select(&r.id, Kind::Tool, r.capability_id.as_deref())
            .await?;
        let label = cap
            .label
            .clone()
            .unwrap_or_else(|| rt.row.manifest.name.clone());
        let id = cap.key().to_owned();
        let control = task.cancel.clone();
        let report =
            tokio::task::spawn_blocking(move || rt.report(Kind::Tool, &id, &r.paths, &control))
                .await
                .map_err(err)??;
        if task.cancel.load(Ordering::Acquire) {
            return Err("任务已取消".into());
        }
        Ok(Group {
            extension_id: r.id,
            capability_id: cap.key().into(),
            label,
            report: Some(report),
            error: None,
            cached: None,
        })
    }
    pub async fn inspect(&self, r: Inspect) -> R<serde_json::Value> {
        let task = self.actions.task(r.request_id, true)?;
        let extension = ext(&r.path);
        let selected = {
            let i = self.inner.lock().await;
            Host::check(&i)?;
            i.live
                .values()
                .filter(|a| a.runtime.row.manifest.supports_reports())
                .flat_map(|active| {
                    active
                        .runtime
                        .row
                        .manifest
                        .capabilities
                        .iter()
                        .filter(|c| c.kind == Kind::Inspector && c.accepts(&extension))
                        .map(|cap| Selection {
                            rt: active.runtime.clone(),
                            cap: cap.clone(),
                        })
                })
                .collect::<Vec<_>>()
        };
        if selected.len() > 16 {
            return Err("当前文件的检查能力超过16项，请停用不需要的扩展".into());
        }
        if selected.is_empty() {
            return Ok(serde_json::json!({"groups":[]}));
        }
        let path = Path::new(&r.path);
        check_library_ancestors(path).map_err(err)?;
        let revision = SourceRevision::read(path).ok_or("检查文件不可读")?;
        let canonical = path
            .canonicalize()
            .map_err(err)?
            .to_string_lossy()
            .into_owned();
        let mut groups = vec![];
        for sel in selected {
            if task.cancel.load(Ordering::Acquire) {
                return Err("任务已取消".into());
            }
            let mut group = Group {
                extension_id: sel.rt.row.manifest.id.clone(),
                capability_id: sel.cap.key().into(),
                label: sel.label(),
                report: None,
                error: None,
                cached: Some(false),
            };
            let key = (
                group.extension_id.clone(),
                format!(
                    "{}:{}:{}",
                    sel.rt.row.manifest.version,
                    sel.rt.row.digest,
                    sel.cap.key()
                ),
                canonical.clone(),
                revision.token(),
            );
            // A single-flight per revision ensures parallel panels share cold work, too.
            let flight = self.actions.flight(&key)?;
            let acquire = flight.lock();
            tokio::pin!(acquire);
            let started = Instant::now();
            let _guard = loop {
                tokio::select! {
                    lock=&mut acquire=>break lock,
                    _=tokio::time::sleep(Duration::from_millis(25))=>{
                        if task.cancel.load(Ordering::Acquire)||started.elapsed()>Duration::from_secs(30){return Err("检查已取消或等待超时".into())}
                    }
                }
            };
            // Recheck source revision and active child before serving even a cached report.
            if sel.rt.check().is_err() {
                continue;
            }
            if let Some(hit) = self.actions.hit(&key) {
                if SourceRevision::read(path) != Some(revision) {
                    return Err("选中的文件已发生变化".into());
                }
                group.report = Some(hit);
                group.cached = Some(true);
            } else {
                let rt = sel.rt.clone();
                let cap = sel.cap.key().to_owned();
                let path = r.path.clone();
                let cancel = task.cancel.clone();
                match tokio::task::spawn_blocking(move || {
                    rt.report(Kind::Inspector, &cap, &[path], &cancel)
                })
                .await
                .map_err(err)?
                {
                    Ok(report) => {
                        if sel.rt.check().is_err() {
                            continue;
                        }
                        self.actions.store(key, report.clone());
                        group.report = Some(report);
                    }
                    Err(e) => group.error = Some(e),
                }
            }
            if sel.rt.check().is_ok() {
                groups.push(group)
            }
        }
        if task.cancel.load(Ordering::Acquire) || SourceRevision::read(path) != Some(revision) {
            return Err("检查任务已取消或文件已变化".into());
        }
        Ok(serde_json::json!({"groups":groups}))
    }
}

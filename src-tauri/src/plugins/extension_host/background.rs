//! User-configured background jobs. One global worker; no automatic filesystem writes.
use super::{
    Host,
    actions::{Selection, validate_paths},
    package::{Kind, R, err},
    report::Report,
};
use crate::core::{
    fs_walk::{check_library_ancestors, existing_library_path},
    thumb_revision::SourceRevision,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant, SystemTime},
};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Trigger {
    Interval,
    OnChange,
    Manual,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Configure {
    pub id: String,
    pub capability_id: Option<String>,
    pub enabled: bool,
    pub paths: Vec<String>,
    pub interval_seconds: u64,
    pub trigger: Trigger,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Run {
    pub id: String,
    pub capability_id: Option<String>,
    pub request_id: Option<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Config {
    extension_id: String,
    capability_id: String,
    enabled: bool,
    paths: Vec<String>,
    interval_seconds: u64,
    trigger: Trigger,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Persisted {
    config: Config,
    #[serde(default)]
    last_run_at: Option<String>,
    #[serde(default)]
    last_report: Option<Report>,
    #[serde(default)]
    error: Option<String>,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    extension_id: String,
    capability_id: String,
    label: String,
    enabled: bool,
    paths: Vec<String>,
    interval_seconds: u64,
    trigger: Trigger,
    running: bool,
    last_run_at: Option<String>,
    last_report: Option<Report>,
    error: Option<String>,
}
type Key = (String, String);
struct State {
    saved: Persisted,
    next: Instant,
    baseline: Vec<Option<String>>,
    running: Option<Running>,
}
struct Running {
    control: Arc<AtomicBool>,
    candidate: Vec<Option<String>>,
}
pub struct Background {
    root: PathBuf,
    jobs: Mutex<BTreeMap<Key, State>>,
    permit: Arc<Semaphore>,
}
fn revisions(paths: &[String]) -> Vec<Option<String>> {
    paths
        .iter()
        .map(|p| {
            let path = Path::new(p);
            if check_library_ancestors(path).is_err() {
                None
            } else {
                SourceRevision::read(path).map(|r| r.token())
            }
        })
        .collect()
}
fn default_config(id: &str, cap: &str) -> Config {
    Config {
        extension_id: id.into(),
        capability_id: cap.into(),
        enabled: false,
        paths: vec![],
        interval_seconds: 60,
        trigger: Trigger::Manual,
    }
}
fn new_state(saved: Persisted) -> State {
    let baseline = revisions(&saved.config.paths);
    let next = Instant::now() + Duration::from_secs(saved.config.interval_seconds);
    State {
        saved,
        next,
        baseline,
        running: None,
    }
}
fn valid_config(c: &Config) -> bool {
    (10..=86400).contains(&c.interval_seconds)
        && c.paths.len() <= 16
        && (!c.enabled || !c.paths.is_empty())
        && c.paths
            .iter()
            .all(|p| p.len() <= 32768 && Path::new(p).is_absolute())
}
impl State {
    fn job(&self, label: String) -> Job {
        let c = &self.saved.config;
        Job {
            extension_id: c.extension_id.clone(),
            capability_id: c.capability_id.clone(),
            label,
            enabled: c.enabled,
            paths: c.paths.clone(),
            interval_seconds: c.interval_seconds,
            trigger: c.trigger,
            running: self.running.is_some(),
            last_run_at: self.saved.last_run_at.clone(),
            last_report: self.saved.last_report.clone(),
            error: self.saved.error.clone(),
        }
    }
    fn cancel(&mut self) {
        if let Some(c) = self.running.take() {
            c.control.store(true, Ordering::Release)
        }
    }
}
impl Background {
    pub fn load(root: &Path) -> R<Self> {
        let p = root.join("background.json");
        let mut jobs = BTreeMap::new();
        if existing_library_path(&p).map_err(err)? {
            let mut bytes = vec![];
            fs::File::open(p)
                .map_err(err)?
                .take((8 << 20) + 1)
                .read_to_end(&mut bytes)
                .map_err(err)?;
            if bytes.len() > 8 << 20 {
                return Err("后台配置超限".into());
            }
            let rows: Vec<Persisted> = serde_json::from_slice(&bytes).map_err(err)?;
            if rows.len() > 64 {
                return Err("后台配置数量超限".into());
            }
            for row in rows {
                if !valid_config(&row.config)
                    || row
                        .last_report
                        .as_ref()
                        .is_some_and(|r| r.validate().is_err())
                {
                    return Err("后台配置无效".into());
                }
                let key = (
                    row.config.extension_id.clone(),
                    row.config.capability_id.clone(),
                );
                if jobs.insert(key, new_state(row)).is_some() {
                    return Err("后台配置重复".into());
                }
            }
        }
        Ok(Self {
            root: root.to_owned(),
            jobs: Mutex::new(jobs),
            permit: Arc::new(Semaphore::new(1)),
        })
    }
    fn save(&self, jobs: &BTreeMap<Key, State>) -> R<()> {
        let path = self.root.join("background.json");
        existing_library_path(&path).map_err(err)?;
        let mut t = tempfile::NamedTempFile::new_in(&self.root).map_err(err)?;
        let rows = jobs.values().map(|s| &s.saved).collect::<Vec<_>>();
        serde_json::to_writer(&mut t, &rows).map_err(err)?;
        t.flush().map_err(err)?;
        t.as_file().sync_all().map_err(err)?;
        t.persist(path).map_err(err)?;
        Ok(())
    }
    pub fn cancel_all(&self) {
        if let Ok(mut jobs) = self.jobs.lock() {
            for s in jobs.values_mut() {
                s.cancel()
            }
        }
    }
    pub fn pause_extension(&self, id: &str, remove: bool) -> R<()> {
        let mut jobs = self.jobs.lock().map_err(err)?;
        for (key, s) in jobs.iter_mut().filter(|(key, _)| key.0 == id) {
            let _ = key;
            s.cancel();
            s.saved.config.enabled = false
        }
        if remove {
            jobs.retain(|key, _| key.0 != id)
        }
        self.save(&jobs)
    }
    fn status(&self, id: &str, cap: &str, label: String) -> R<Job> {
        let jobs = self.jobs.lock().map_err(err)?;
        Ok(jobs
            .get(&(id.into(), cap.into()))
            .map(|s| s.job(label.clone()))
            .unwrap_or_else(|| {
                new_state(Persisted {
                    config: default_config(id, cap),
                    last_run_at: None,
                    last_report: None,
                    error: None,
                })
                .job(label)
            }))
    }
    fn configure(&self, c: Config, label: String) -> R<Job> {
        if !valid_config(&c) {
            return Err("后台周期必须为10至86400秒；启用需要显式文件列表".into());
        }
        let key = (c.extension_id.clone(), c.capability_id.clone());
        let mut jobs = self.jobs.lock().map_err(err)?;
        if !jobs.contains_key(&key) && jobs.len() >= 64 {
            return Err("后台任务数量超过64".into());
        }
        if let Some(old) = jobs.get_mut(&key) {
            old.cancel()
        }
        let prev = jobs.remove(&key);
        let same = prev
            .as_ref()
            .filter(|old| old.saved.config.paths == c.paths);
        let saved = Persisted {
            config: c,
            last_run_at: same.and_then(|old| old.saved.last_run_at.clone()),
            last_report: same.and_then(|old| old.saved.last_report.clone()),
            error: same.and_then(|old| old.saved.error.clone()),
        };
        let state = new_state(saved);
        let snapshot = state.job(label);
        jobs.insert(key.clone(), state);
        if let Err(e) = self.save(&jobs) {
            jobs.remove(&key);
            if let Some(p) = prev {
                jobs.insert(key, p);
            }
            return Err(e);
        }
        Ok(snapshot)
    }
    fn due(&self) -> Option<Key> {
        let mut jobs = self.jobs.lock().ok()?;
        let now = Instant::now();
        let mut due: Option<(Instant, Key)> = None;
        for (key, s) in jobs.iter_mut() {
            let c = &s.saved.config;
            if !c.enabled || c.trigger == Trigger::Manual || s.running.is_some() || s.next > now {
                continue;
            }
            if c.trigger == Trigger::OnChange && revisions(&c.paths) == s.baseline {
                s.next = now + Duration::from_secs(c.interval_seconds);
                continue;
            }
            // Earliest deadline wins; a frequently scheduled slow plugin cannot starve later jobs.
            if due.as_ref().is_none_or(|(earlier, _)| s.next < *earlier) {
                due = Some((s.next, key.clone()));
            }
        }
        due.map(|(_, k)| k)
    }
    fn postpone(&self, key: &Key) {
        if let Ok(mut jobs) = self.jobs.lock() {
            if let Some(state) = jobs.get_mut(key) {
                state.next = Instant::now() + Duration::from_secs(1)
            }
        }
    }
    fn begin(
        &self,
        key: &Key,
        auto: bool,
        cancel: Arc<AtomicBool>,
    ) -> R<(OwnedSemaphorePermit, Vec<String>)> {
        let permit = self
            .permit
            .clone()
            .try_acquire_owned()
            .map_err(|_| "后台扩展忙，稍后重试")?;
        let mut jobs = self.jobs.lock().map_err(err)?;
        let state = jobs.get_mut(key).ok_or("请先配置后台文件列表")?;
        if state.running.is_some()
            || state.saved.config.paths.is_empty()
            || auto && !state.saved.config.enabled
        {
            return Err("后台任务未配置、已暂停或正在运行".into());
        }
        let c = &state.saved.config;
        if auto && c.trigger == Trigger::Manual {
            return Err("手动任务不自动启动".into());
        }
        let candidate = revisions(&c.paths);
        state.next = Instant::now() + Duration::from_secs(c.interval_seconds);
        state.running = Some(Running {
            control: cancel,
            candidate,
        });
        Ok((permit, c.paths.clone()))
    }
    fn finish(
        &self,
        key: &Key,
        label: String,
        cancel: &Arc<AtomicBool>,
        result: R<Report>,
    ) -> R<Job> {
        let mut jobs = self.jobs.lock().map_err(err)?;
        let state = jobs.get_mut(key).ok_or("后台配置已经移除")?;
        if state
            .running
            .as_ref()
            .is_some_and(|current| Arc::ptr_eq(&current.control, cancel))
        {
            let running = state.running.take().unwrap();
            if result
                .as_ref()
                .err()
                .is_some_and(|e| e == super::worker::BUSY)
            {
                // A foreground call already owns this worker. Do not consume an on_change revision;
                // retry later instead of dropping the event.
                state.next = Instant::now() + Duration::from_secs(1);
                state.saved.error = Some(super::worker::BUSY.into());
                return Ok(state.job(label));
            }
            state.baseline = running.candidate;
            state.next = Instant::now() + Duration::from_secs(state.saved.config.interval_seconds);
            state.saved.last_run_at =
                Some(chrono::DateTime::<chrono::Utc>::from(SystemTime::now()).to_rfc3339());
            match result {
                Ok(report) if !cancel.load(Ordering::Acquire) => {
                    state.saved.last_report = Some(report);
                    state.saved.error = None
                }
                Ok(_) => state.saved.error = Some("任务已取消".into()),
                Err(e) => state.saved.error = Some(e.chars().take(1024).collect()),
            }
        }
        let job = state.job(label);
        self.save(&jobs)?;
        Ok(job)
    }
}
impl Host {
    pub async fn background_list(&self) -> R<serde_json::Value> {
        let i = self.inner.lock().await;
        Host::check(&i)?;
        let mut jobs = vec![];
        for row in &i.rows {
            if !row.manifest.supports_reports() {
                continue;
            }
            for cap in row
                .manifest
                .capabilities
                .iter()
                .filter(|c| c.kind == Kind::Background)
            {
                jobs.push(
                    self.actions.background.status(
                        &row.manifest.id,
                        cap.key(),
                        cap.label
                            .clone()
                            .unwrap_or_else(|| row.manifest.name.clone()),
                    )?,
                );
            }
        }
        Ok(serde_json::json!({"jobs":jobs}))
    }
    pub async fn background_configure(&self, r: Configure) -> R<Job> {
        // A disabled extension can be configured only as a disabled job.
        let i = self.inner.lock().await;
        Host::check(&i)?;
        let row = i
            .rows
            .iter()
            .find(|r0| r0.manifest.id == r.id)
            .ok_or("扩展不存在")?;
        if !row.manifest.supports_reports() {
            return Err("旧 worker 不支持后台任务".into());
        }
        if r.enabled && !i.live.contains_key(&r.id) {
            return Err("请先启用扩展，再启动后台任务".into());
        }
        let mut caps = row.manifest.capabilities.iter().filter(|c| {
            c.kind == Kind::Background && r.capability_id.as_deref().is_none_or(|id| id == c.key())
        });
        let cap = caps.next().ok_or("后台能力不存在")?;
        if caps.next().is_some() {
            return Err("请明确后台能力 ID".into());
        }
        // Pausing preserves the user's explicit list, including a temporarily offline file.
        if r.enabled || !r.paths.is_empty() {
            if let Err(e) = validate_paths(&r.paths, cap, !r.enabled) {
                let prior = self
                    .actions
                    .background
                    .status(&r.id, cap.key(), String::new())?;
                if r.enabled || r.paths != prior.paths {
                    return Err(e);
                }
            }
        }
        let config = Config {
            extension_id: r.id,
            capability_id: cap.key().into(),
            enabled: r.enabled,
            paths: r.paths,
            interval_seconds: r.interval_seconds,
            trigger: r.trigger,
        };
        self.actions.background.configure(
            config,
            cap.label
                .clone()
                .unwrap_or_else(|| row.manifest.name.clone()),
        )
    }
    async fn execute_background(
        &self,
        sel: Selection,
        auto: bool,
        cancel: Arc<AtomicBool>,
    ) -> R<Job> {
        let key = (sel.rt.row.manifest.id.clone(), sel.cap.key().to_owned());
        let label = sel.label();
        let (permit, paths) = self.actions.background.begin(&key, auto, cancel.clone())?;
        let rt = sel.rt.clone();
        let k = key.1.clone();
        let control = cancel.clone();
        let result =
            tokio::task::spawn_blocking(move || rt.report(Kind::Background, &k, &paths, &control))
                .await
                .map_err(err)
                .and_then(|r| r);
        let result = self.actions.background.finish(&key, label, &cancel, result);
        drop(permit);
        result
    }
    pub async fn background_run(self: &Arc<Self>, r: Run) -> R<Job> {
        let task = self.actions.task(r.request_id, false)?;
        let selected = self
            .select(&r.id, Kind::Background, r.capability_id.as_deref())
            .await?;
        // Persist completion even if the requesting window disappears: its Task guard cancels
        // the worker, while this detached supervisor drains the job state and releases the permit.
        let host = self.clone();
        let cancel = task.cancel.clone();
        tokio::spawn(async move { host.execute_background(selected, false, cancel).await })
            .await
            .map_err(err)?
    }
    pub async fn background_tick(&self) {
        let Some(key) = self.actions.background.due() else {
            return;
        };
        let selected = self.select(&key.0, Kind::Background, Some(&key.1)).await;
        if let Ok(s) = selected {
            if self
                .execute_background(s, true, Arc::new(AtomicBool::new(false)))
                .await
                .is_err()
            {
                self.actions.background.postpone(&key)
            }
        } else {
            self.actions.background.postpone(&key)
        }
    }
}

use super::{BackendKernel, IndexUpdateService, fs_walk::system_time_to_ms, win_path};
use crate::shared::{
    domain::{FsChangeEvent, FsChangeKind},
    protocol::{MoveEntryRequest, RenameEntryRequest, commands},
};
use rf_win::{fastcopy, fileops, taskbar_progress as taskbar};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    io::Read,
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicIsize, Ordering::Relaxed},
    },
};

mod analysis;
mod mutations;
type Result<T> = std::result::Result<T, String>;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
static WINDOW: AtomicIsize = AtomicIsize::new(0);
pub fn set_window(hwnd: isize) {
    WINDOW.store(hwnd, Relaxed);
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Request {
    op: String,
    paths: Vec<PathBuf>,
    job: String,
    target: PathBuf,
    query: String,
    replace: String,
    mode: String,
    key: String,
    hidden: bool,
    expected: Vec<PathBuf>,
}
impl Request {
    fn path(&self) -> Result<&Path> {
        self.paths
            .first()
            .map(PathBuf::as_path)
            .ok_or("请先选择文件或目录".into())
    }
}
#[derive(Default)]
struct Job {
    cancel: Arc<AtomicBool>,
    status: Mutex<Value>,
}
impl Job {
    fn check(&self) -> Result<()> {
        if self.cancel.load(Relaxed) {
            Err("已取消".into())
        } else {
            Ok(())
        }
    }
    fn progress(&self, done: u64, total: u64, name: String) {
        *self.status.lock().unwrap() = json!({"done":done,"total":total,"text":name});
    }
    fn tracker(self: &Arc<Self>, replace: bool) -> Arc<fileops::Tracker> {
        let job = self.clone();
        let mut tracker = fileops::Tracker::new(
            Box::new(move |total, done, name| {
                job.progress(done.into(), total.into(), name.unwrap_or_default());
                let hwnd = WINDOW.load(Relaxed);
                if hwnd != 0 && total > 0 {
                    taskbar::set(hwnd, taskbar::State::Normal(done as f32 / total as f32));
                }
            }),
            self.cancel.clone(),
        );
        tracker.ask = Some(Box::new(move |items| {
            (replace && items.iter().all(|c| !c.src_dir && !c.dst_dir))
                .then(|| vec![fastcopy::Resolve::Replace; items.len()])
        }));
        Arc::new(tracker)
    }
}
pub fn register(kernel: &Arc<BackendKernel>) {
    let weak = Arc::downgrade(kernel);
    let jobs = Arc::new(Mutex::new(HashMap::<String, Arc<Job>>::new()));
    let writes = Arc::new(Mutex::new(()));
    let _ = kernel
        .bridge()
        .register_typed(commands::FS_TOOLS, move |mut req: Request| {
            let jobs = jobs.clone();
            let host = weak.upgrade();
            let writes = writes.clone();
            async move {
                let host = host.ok_or("服务已停止")?;
                req.paths = req.paths.into_iter().map(win_path::to_os_path).collect();
                if !req.target.as_os_str().is_empty() {
                    req.target = win_path::to_os_path(req.target);
                }
                if matches!(req.op.as_str(), "cancel" | "status") {
                    let map = jobs.lock().unwrap();
                    if let Some(job) = map.get(&req.job) {
                        if req.op == "cancel" {
                            job.cancel.store(true, Relaxed);
                        }
                        return Ok(job.status.lock().unwrap().clone());
                    }
                    return Ok(json!({}));
                }
                if req.paths.iter().any(|p| !p.is_absolute()) {
                    return Err("需要绝对路径".into());
                }
                let job = Arc::new(Job {
                    status: Mutex::new(json!({})),
                    ..Default::default()
                });
                let id = req.job.clone();
                if !id.is_empty() {
                    let mut map = jobs.lock().unwrap();
                    if map.contains_key(&id) {
                        return Err("任务正在运行".into());
                    }
                    map.insert(id.clone(), job.clone());
                }
                let result = tokio::task::spawn_blocking(move || {
                    thread_local! { static COM: () = rf_win::shell::ensure_com(); }
                    COM.with(|_| {});
                    let write = matches!(
                        req.op.as_str(),
                        "applyRename"
                            | "applyOrganize"
                            | "transfer"
                            | "resume"
                            | "restore"
                            | "discard"
                            | "branchFile"
                            | "createFile"
                            | "zip"
                            | "unzip"
                    );
                    let _guard = if write {
                        Some(writes.lock().map_err(|_| "写入任务异常，请重启")?)
                    } else {
                        None
                    };
                    job.check()?;
                    let result = run(&host, &req, &job);
                    let hwnd = WINDOW.load(Relaxed);
                    if write && hwnd != 0 {
                        taskbar::set(hwnd, taskbar::State::None);
                    }
                    result
                })
                .await;
                if !id.is_empty() {
                    jobs.lock().unwrap().remove(&id);
                }
                result.map_err(err)?
            }
        });
}
fn row(label: impl AsRef<str>, value: impl ToString) -> Value {
    json!({"label":label.as_ref(),"value":value.to_string()})
}
fn rows(items: Vec<Value>) -> Value {
    json!({"rows":items})
}
fn bytes(n: u64) -> String {
    format!("{n} B · {:.2} MiB", n as f64 / 1048576.)
}
fn online(p: &Path) -> bool {
    p.metadata()
        .is_ok_and(|m| rf_win::propcols::is_online_only(m.file_attributes()))
}
fn local(p: &Path) -> Result<()> {
    if online(p) {
        return Err(format!("请先下载仅联机文件：{}", p.display()));
    }
    Ok(())
}
fn run(host: &BackendKernel, r: &Request, j: &Arc<Job>) -> Result<Value> {
    use rf_win::{complete, everything, fileinfo, foldersize, lockers, recycle, shortcut};
    match r.op.as_str() {
        "complete" => Ok(
            json!({"paths":if complete::completable(&r.query){complete::complete_dirs(&r.query,12,r.hidden)}else{vec![]}}),
        ),
        "sequence" => Ok(json!({"sequence":rf_win::clipboard::sequence()})),
        "everything" => {
            if !everything::available() {
                return Err("Everything 未运行，可用 Ctrl+K 搜索 FileLane 索引".into());
            }
            Ok(rows(
                everything::search(&r.query, false, 300)
                    .into_iter()
                    .map(|(p, d)| json!({"label":if d{"目录"}else{"文件"},"value":p,"path":p}))
                    .collect(),
            ))
        }
        "details" => {
            let mut out = vec![];
            for p in r.paths.iter().take(100) {
                j.check()?;
                let meta = p.metadata().map_err(err)?;
                out.push(row("路径", p.display()));
                if let Ok(t) = meta.modified() {
                    out.push(json!({"label":"修改时间","value":"","time":system_time_to_ms(t)}))
                }
                if let Ok(t) = meta.created() {
                    out.push(json!({"label":"创建时间","value":"","time":system_time_to_ms(t)}))
                }
                out.push(row(
                    "只读",
                    if meta.permissions().readonly() {
                        "是"
                    } else {
                        "否"
                    },
                ));
                if meta.is_file() {
                    out.push(row("类型", fileinfo::type_name(p).unwrap_or_default()));
                    out.push(row("打开方式", fileinfo::opens_with(p).unwrap_or_default()));
                    out.push(row("文件大小", bytes(meta.len())));
                    out.push(row(
                        "磁盘占用",
                        fileinfo::size_on_disk(p, meta.len())
                            .map(bytes)
                            .unwrap_or("未知".into()),
                    ));
                    if !online(p) {
                        if p.extension().is_some_and(|e| e.eq_ignore_ascii_case("lnk")) {
                            match shortcut::resolve(p){Ok(s)=>out.push(json!({"label":"快捷方式目标","value":s.target,"path":s.target})),Err(e)=>out.push(row("快捷方式",e))}
                        }
                        out.extend(
                            rf_win::props::media_props(p)
                                .into_iter()
                                .map(|(k, v)| row(k, v)),
                        );
                    }
                }
                if online(p) {
                    out.push(row("云盘", "仅联机"))
                } else if let (Some(parent), Some(name)) = (p.parent(), p.file_name()) {
                    for (_, s) in rf_win::syncstatus::read(
                        parent,
                        vec![name.to_string_lossy().into_owned()],
                        j.cancel.clone(),
                    ) {
                        if let Some(state) = s.state {
                            out.push(row(
                                "云盘",
                                match state {
                                    rf_core::syncstate::SyncState::OnlineOnly => "仅联机",
                                    rf_core::syncstate::SyncState::Available => "本地可用",
                                    rf_core::syncstate::SyncState::AlwaysHere => "始终保留",
                                    rf_core::syncstate::SyncState::Pending => "等待同步",
                                    rf_core::syncstate::SyncState::Syncing => "正在同步",
                                    rf_core::syncstate::SyncState::Error => "同步失败",
                                    rf_core::syncstate::SyncState::Warning => "同步警告",
                                    rf_core::syncstate::SyncState::Excluded => "已排除",
                                },
                            ))
                        }
                    }
                }
            }
            if r.paths.len() > 100 {
                out.push(row("提示", "仅列出前 100 项"))
            }
            Ok(rows(out))
        }
        "locks" => {
            let held = if r.paths.iter().any(|p| p.is_dir()) {
                lockers::who_holds_within(&r.paths, std::time::Duration::from_secs(8))
            } else {
                lockers::who_holds(&r.paths).map_err(err)?
            };
            Ok(rows(
                held.into_iter()
                    .map(|l| row(l.name, format!("PID {}", l.pid)))
                    .collect(),
            ))
        }
        "size" => {
            let p = r.path()?;
            let mut out = vec![];
            if everything::available() {
                if let Some(size) = everything::folder_sizes(&[p.to_owned()]).get(p) {
                    out.push(row("Everything 索引", bytes(*size)))
                }
            }
            let size = foldersize::folder_size(p, &|| j.cancel.load(Relaxed), &mut |s| {
                j.progress(s.files, 0, bytes(s.bytes))
            })
            .map_err(err)?;
            j.check()?;
            out.extend([
                row("逻辑大小", bytes(size.bytes)),
                row(
                    "磁盘占用估算",
                    size.allocated.map(bytes).unwrap_or("未知".into()),
                ),
                row("文件", size.files),
                row("子目录", size.dirs),
            ]);
            Ok(rows(out))
        }
        "hash" => {
            let mut out = vec![];
            for p in &r.paths {
                local(p)?;
                j.check()?;
                let before = p.metadata().map_err(err)?;
                let h = rf_win::hash::compute(
                    p,
                    &mut |a, b| j.progress(a, b, p.display().to_string()),
                    &|| j.cancel.load(Relaxed),
                )
                .map_err(err)?;
                let after = p.metadata().map_err(err)?;
                if before.len() != after.len() || before.modified().ok() != after.modified().ok() {
                    return Err("校验期间文件已变化".into());
                }
                out.extend([
                    row("文件", p.display()),
                    row("SHA-256", h.sha256),
                    row("SHA-512", h.sha512),
                    row("CRC32", h.crc32),
                ]);
            }
            Ok(rows(out))
        }
        "bin" => {
            let mut items = recycle::list().map_err(err)?;
            items.sort_by_key(|i| std::cmp::Reverse(i.deleted_ms));
            Ok(rows(items.into_iter().filter(|i|i.name.to_lowercase().contains(&r.query.to_lowercase())).take(500).map(|i|json!({"label":i.name,"value":i.original_location,"key":i.parsing_path,"time":i.deleted_ms})).collect()))
        }
        "restore" => {
            let items = recycle::items_by_keys(std::slice::from_ref(&r.key)).map_err(err)?;
            if items.len() != 1 {
                return Err("回收站条目已变化，请刷新".into());
            }
            let path = Path::new(&items[0].original_location).join(&items[0].name);
            recycle::restore(&items).map_err(err)?;
            if !recycle::items_by_keys(std::slice::from_ref(&r.key))
                .map_err(err)?
                .is_empty()
            {
                return Err("未完成恢复".into());
            }
            if path.exists() {
                mutations::created(host, &path)
            }
            Ok(json!({"text":"已恢复","changed":true}))
        }
        "interrupted" => {
            let jobs = fastcopy::interrupted()
                .into_iter()
                .map(|i| {
                    let sources = i
                        .sources
                        .iter()
                        .map(|s| s.display().to_string())
                        .collect::<Vec<_>>()
                        .join(", ");
                    let kind = if matches!(i.kind, fileops::Transfer::Move) {
                        "移动"
                    } else {
                        "复制"
                    };
                    json!({
                      "label":format!("{kind} {}/{} 项",i.done,i.files),
                      "value":format!("{} → {}",sources,i.dest.display()),
                      "key":i.journal.file_name().and_then(|n|n.to_str())
                    })
                })
                .collect();
            Ok(rows(jobs))
        }
        "resume" | "discard" | "rename" | "applyRename" | "organize" | "applyOrganize"
        | "transfer" | "branchFile" | "createFile" | "zip" | "unzip" | "openTerminal" => {
            mutations::run(host, r, j)
        }
        _ => analysis::run(r, j),
    }
}

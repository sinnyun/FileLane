//! File drags belong to the host, independently of the project library plugin.
use super::win_path::to_os_path;
use std::{collections::HashSet, path::PathBuf};

#[derive(serde::Deserialize)]
pub struct Request {
    paths: Vec<String>,
}

pub fn paths_for_drag(paths: Vec<String>) -> Result<Vec<PathBuf>, String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for raw in paths {
        let path = to_os_path(&raw);
        if raw.contains('\0')
            || !path.is_absolute()
            || path.file_name().is_none()
            || path
                .components()
                .any(|c| c == std::path::Component::ParentDir)
        {
            return Err(format!("无法拖出无效路径：{raw}"));
        }
        #[cfg(windows)]
        if !matches!(path.components().next(), Some(std::path::Component::Prefix(prefix))
            if matches!(prefix.kind(), std::path::Prefix::Disk(_) | std::path::Prefix::UNC(..)
                | std::path::Prefix::VerbatimDisk(_) | std::path::Prefix::VerbatimUNC(..)))
        {
            return Err("仅支持磁盘或共享目录中的文件".into());
        }
        if seen.insert(path.to_string_lossy().to_lowercase()) {
            out.push(path);
        }
    }
    if out.is_empty() {
        return Err("请选择要拖出的文件或文件夹".into());
    }
    Ok(out)
}

pub async fn drop_kinds(req: Request) -> Result<Vec<Option<&'static str>>, String> {
    tokio::task::spawn_blocking(move || {
        req.paths.into_iter().map(|raw| {
            let path = to_os_path(raw);
            if !path.is_absolute() { return None; }
            let meta = path.metadata().ok()?;
            if meta.is_dir() { Some("folder") } else if meta.is_file() { Some("file") } else { None }
        }).collect()
    }).await.map_err(|e| e.to_string())
}

pub async fn start(req: Request) -> Result<bool, String> {
    #[cfg(windows)]
    return run(paths_for_drag(req.paths)?, None).await;
    #[cfg(not(windows))]
    {
        let _ = req.paths;
        Err("当前平台不支持原生文件拖放".into())
    }
}

#[cfg(windows)]
pub use windows_drag::{initialize, run};

#[cfg(windows)]
mod windows_drag {
    use rf_win::{dnd, sta};
    use std::{
        path::PathBuf,
        sync::{
            Arc,
            atomic::{AtomicBool, AtomicU32, Ordering},
        },
    };

    static UI_THREAD: AtomicU32 = AtomicU32::new(0);
    static ACTIVE: AtomicBool = AtomicBool::new(false);

    pub fn initialize(hwnd: isize) {
        // SAFETY: read the owner of the live main window, without requesting a process ID.
        let thread = unsafe {
            windows_sys::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId(
                hwnd as _,
                std::ptr::null_mut(),
            )
        };
        UI_THREAD.store(thread, Ordering::Relaxed);
        sta::run_drag(|_| {}); // warm the OLE apartment before the first short drag
    }

    struct Session;
    impl Drop for Session {
        fn drop(&mut self) {
            ACTIVE.store(false, Ordering::Release);
        }
    }

    type Prepare = Box<dyn FnOnce(Arc<AtomicBool>) -> Result<Vec<PathBuf>, String> + Send>;

    /// A zero drop effect (including Escape and an early release) is a normal cancellation.
    pub async fn run(paths: Vec<PathBuf>, prepare: Option<Prepare>) -> Result<bool, String> {
        let Some(button) = dnd::held_drag_button() else {
            return Ok(false);
        };
        if ACTIVE.swap(true, Ordering::Acquire) {
            return Ok(false);
        }
        let guard = Session;
        dnd::drag_asked();
        let (tx, rx) = tokio::sync::oneshot::channel();
        sta::run_drag(move |owner| {
            let _session = guard;
            let ui = UI_THREAD.load(Ordering::Relaxed);
            let result = (|| -> Result<bool, String> {
                if !dnd::drag_button_down(button) {
                    return Ok(false);
                }
                let effect = if let Some(prepare) = prepare {
                    // Offer CF_HDROP immediately. Waiting for extraction before starting OLE
                    // loses the gesture when the user releases over the drop target.
                    let cancel = Arc::new(AtomicBool::new(false));
                    let flag = Arc::clone(&cancel);
                    let failure = Arc::new(std::sync::OnceLock::new());
                    let report = Arc::clone(&failure);
                    let ready = std::thread::Builder::new()
                        .name("library-drag".into())
                        .spawn(move || {
                            prepare(flag).map_err(|why| {
                                let _ = report.set(why.clone());
                                std::io::Error::other(why).into()
                            })
                        })
                        .map_err(|e| e.to_string())?;
                    let dropped = dnd::drag_out_deferred(owner, ui, paths, ready, cancel.clone());
                    cancel.store(true, Ordering::Relaxed);
                    if let Some(message) = failure.get() {
                        return Err(message.clone());
                    }
                    dropped
                } else {
                    for path in &paths {
                        if !path.exists() {
                            return Err(format!("文件不存在或不可访问：{}", path.display()));
                        }
                    }
                    // Even a same-volume Explorer drop must never move a canvas original.
                    dnd::drag_downloads(owner, ui, &paths, button)
                };
                effect
                    .map(|e| e.0 != 0)
                    .map_err(|e| format!("Windows 拖放失败：{e}"))
            })();
            let _ = tx.send(result);
        });
        rx.await.map_err(|e| e.to_string())?
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn reads_drop_kinds_in_order_without_inferring_from_extensions() {
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("README");
        let dir = temp.path().join("素材.jpg");
        std::fs::write(&file, "ok").unwrap();
        std::fs::create_dir(&dir).unwrap();
        let paths = [file, temp.path().join("missing"), dir].into_iter()
            .map(|p| p.to_string_lossy().into_owned()).collect();
        assert_eq!(drop_kinds(Request { paths }).await.unwrap(), [Some("file"), None, Some("folder")]);
    }

    #[test]
    fn validates_the_entire_selection_and_preserves_order() {
        let root = std::env::temp_dir();
        let a = root.join("目录 甲").to_string_lossy().into_owned();
        let b = root.join("b").join("二.txt").to_string_lossy().into_owned();
        let result = paths_for_drag(vec![a.clone(), b.clone(), a.clone()]).unwrap();
        assert_eq!(result, [PathBuf::from(&a), PathBuf::from(b)]);
        assert!(paths_for_drag(vec![a, "relative".into()]).is_err());
        assert!(paths_for_drag(vec![]).is_err());
        assert!(paths_for_drag(vec!["web://card".into()]).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn shell_exposes_all_paths_to_a_windows_file_receiver() {
        use windows::Win32::{
            System::{
                Com::{DVASPECT_CONTENT, FORMATETC, TYMED_HGLOBAL},
                Ole::{CF_HDROP, ReleaseStgMedium},
            },
            UI::Shell::{DragQueryFileW, HDROP},
        };
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("文件夹");
        std::fs::create_dir(&folder).unwrap();
        let a = folder.join("中文 a.txt");
        let b = dir.path().join("中文 a.txt");
        std::fs::write(&a, "a").unwrap();
        std::fs::write(&b, "b").unwrap();
        for selection in [vec![folder.clone(), b.clone()], vec![a, b]] {
            let expected = selection.clone();
            let (tx, rx) = std::sync::mpsc::channel();
            rf_win::sta::run_drag(move |_| {
                let data = rf_win::dnd::data_object(&selection).unwrap();
                let received = super::super::file_drop::paths(&data).unwrap();
                assert_eq!(received.len(), selection.len());
                let format = FORMATETC {
                    cfFormat: CF_HDROP.0,
                    dwAspect: DVASPECT_CONTENT.0,
                    lindex: -1,
                    tymed: TYMED_HGLOBAL.0 as u32,
                    ..Default::default()
                };
                // SAFETY: the Shell supplies an HDROP for this format. The medium
                // owns the handle until ReleaseStgMedium, after all names are copied.
                let paths = unsafe {
                    let mut medium = data.GetData(&format).unwrap();
                    let hdrop = HDROP(medium.u.hGlobal.0);
                    let paths = (0..DragQueryFileW(hdrop, u32::MAX, None))
                        .map(|i| {
                            let len = DragQueryFileW(hdrop, i, None) as usize;
                            let mut buf = vec![0; len + 1];
                            DragQueryFileW(hdrop, i, Some(&mut buf));
                            PathBuf::from(String::from_utf16_lossy(&buf[..len]))
                        })
                        .collect::<Vec<_>>();
                    ReleaseStgMedium(&mut medium);
                    paths
                };
                tx.send(paths).unwrap();
            });
            let got = rx.recv_timeout(std::time::Duration::from_secs(10)).unwrap();
            assert_eq!(got.len(), expected.len());
            assert!(
                expected.iter().all(|p| got
                    .iter()
                    .any(|other| other.canonicalize().unwrap() == p.canonicalize().unwrap())),
                "{got:?} vs {expected:?}"
            );
        }
    }

    #[cfg(windows)]
    #[test]
    fn shell_paths() {
        let paths = paths_for_drag(vec![
            "C:/素材//A.jpg".into(),
            r"c:\素材\a.jpg".into(),
            "//server/share/item".into(),
        ])
        .unwrap();
        assert_eq!(
            paths,
            [
                PathBuf::from(r"C:\素材\A.jpg"),
                PathBuf::from(r"\\server\share\item")
            ]
        );
        for bad in ["C:/", "C:/x/../f", r"\\.\pipe\file", "C:/name\0.txt"] {
            assert!(paths_for_drag(vec![bad.into()]).is_err());
        }
    }
}

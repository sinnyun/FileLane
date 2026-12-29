//! Native QL-Win integration, following the pinned RustyFiles rf-app QuickLook
//! protocol. Only a real, explicitly selected file is sent; no shell arguments,
//! extraction, internal-viewer fallback, or privilege elevation.
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    pub path: String,
}
#[derive(Serialize)]
pub(crate) struct Response {
    pub sent: bool,
}

#[cfg(windows)]
#[path = "system_quicklook_windows.rs"]
mod windows;

const TOGGLE: &str = "QuickLook.App.PipeMessages.Toggle";

fn toggle_line(path: &str) -> Result<String, String> {
    if path.is_empty() || path.contains(['|', '\r', '\n', '\0']) {
        return Err("文件路径不能用于 QuickLook 的原生消息".into());
    }
    Ok(format!("{TOGGLE}|{path}|\r\n"))
}

fn real_file(text: &str) -> Result<PathBuf, String> {
    toggle_line(text)?;
    let path = Path::new(text);
    if !path.is_absolute() {
        return Err("请选择一个真实文件，不能预览虚拟路径".into());
    }
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        let mut components = path.components();
        if !matches!(components.next(),Some(Component::Prefix(p)) if matches!(p.kind(),Prefix::Disk(_)|Prefix::VerbatimDisk(_)|Prefix::UNC(_,_)|Prefix::VerbatimUNC(_, _)))
        {
            return Err("请选择 Windows 真实磁盘文件或共享文件".into());
        }
        if components.any(|c| matches!(c, Component::ParentDir)) {
            return Err("不支持含目录穿越的文件路径".into());
        }
        if text
            .as_bytes()
            .iter()
            .enumerate()
            .any(|(i, b)| *b == b':' && i != 1 && !(i == 5 && text.starts_with(r"\\?\")))
        {
            return Err("不支持设备路径或替代数据流".into());
        }
    }
    let metadata = path.metadata().map_err(|e| format!("文件暂不可用：{e}"))?;
    if !metadata.is_file() {
        return Err("请选择一个真实文件，而不是文件夹或其他对象".into());
    }
    // Preserve the user's selected path; don't force cloud-provider hydration or
    // pass a virtual archive-member URL to an external program.
    Ok(path.to_owned())
}
pub(crate) async fn preview(req: Request) -> Result<Response, String> {
    #[cfg(windows)]
    {
        return tokio::task::spawn_blocking(move || {
            let file = real_file(&req.path)?;
            windows::toggle(&file)?;
            Ok(Response { sent: true })
        })
        .await
        .map_err(|e| format!("系统 QuickLook 请求失败：{e}"))?;
    }
    #[cfg(not(windows))]
    {
        let _ = req;
        Err("系统 QuickLook 当前仅支持 Windows 桌面版".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_quicklook_line_matches_pinned_rustyfiles() {
        assert_eq!(
            toggle_line(r"C:\中文 预览\设计.psd").unwrap(),
            "QuickLook.App.PipeMessages.Toggle|C:\\中文 预览\\设计.psd|\r\n"
        );
        for bad in ["a|b", "a\nb", "a\rb", "a\0b", ""] {
            assert!(toggle_line(bad).is_err());
        }
    }
    #[test]
    fn native_quicklook_accepts_single_real_file_without_reading_payload() {
        let t = tempfile::tempdir().unwrap();
        let f = t.path().join("中文 文件.txt");
        std::fs::write(&f, "fixture").unwrap();
        assert_eq!(real_file(f.to_str().unwrap()).unwrap(), f);
        assert!(real_file(t.path().to_str().unwrap()).is_err());
        assert!(real_file(t.path().join("missing.txt").to_str().unwrap()).is_err());
        assert!(real_file("relative.file").is_err());
        assert!(real_file("blob:synthetic").is_err());
        #[cfg(windows)]
        {
            assert!(real_file(r"\\.\pipe\test").is_err());
            assert!(real_file(r"C:\temp\..\other.txt").is_err());
            assert!(real_file(r"C:\Windows\desktop.ini:extra").is_err());
        }
    }
}

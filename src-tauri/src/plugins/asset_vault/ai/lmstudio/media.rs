//! Optional, bounded local previews from installed command-line tools.
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use base64::Engine as _;
use tokio::process::Command;

mod geometry;

const MAX_JPEG_BYTES: u64 = 4 * 1024 * 1024;

// Reject UNC paths and use ordinary Windows paths for external tools.
fn local_input(path: &Path) -> Option<std::path::PathBuf> {
    #[cfg(windows)]
    {
        let text = path.to_string_lossy();
        if text.starts_with(r"\\") && !text.starts_with(r"\\?\") {
            return None;
        }
        if text.starts_with(r"\\?\UNC\") {
            return None;
        }
    }
    let canonical = std::fs::canonicalize(path).ok()?;
    #[cfg(windows)]
    {
        let text = canonical.to_str()?;
        if text.starts_with(r"\\?\UNC\") || text.starts_with(r"\\") && !text.starts_with(r"\\?\") {
            return None;
        }
        if let Some(local) = text.strip_prefix(r"\\?\") {
            return Some(std::path::PathBuf::from(local));
        }
    }
    Some(canonical)
}

async fn run_tool(mut command: Command) -> bool {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    command.kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let Ok(mut child) = command.spawn() else {
        return false;
    };
    match tokio::time::timeout(Duration::from_secs(8), child.wait()).await {
        Ok(Ok(status)) => status.success(),
        _ => {
            let _ = child.kill().await;
            false
        }
    }
}

async fn read_jpeg(path: &Path) -> Option<String> {
    let meta = tokio::fs::metadata(path).await.ok()?;
    if !meta.is_file() || meta.len() < 4 || meta.len() > MAX_JPEG_BYTES {
        return None;
    }
    let bytes = tokio::fs::read(path).await.ok()?;
    if !bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        return None;
    }
    Some(base64::engine::general_purpose::STANDARD.encode(bytes))
}

/// Returns additional pages or video frames when local tools are installed.
/// Missing tools, unsupported formats and failed conversions produce no preview.
/// OBJ and binary STL use a bounded local software renderer. Other 3D formats
/// require a separate renderer and are skipped.
pub async fn extra_previews(path: &Path, ext: &str, include_first: bool) -> Vec<(String, String)> {
    let ext = ext.trim_start_matches('.').to_ascii_lowercase();
    let Some(path) = local_input(path) else {
        return Vec::new();
    };
    if matches!(ext.as_str(), "obj" | "stl") {
        let path = path.to_owned();
        return tokio::task::spawn_blocking(move || geometry::previews(&path, &ext))
            .await
            .unwrap_or_default();
    }
    let pdf = ext == "pdf";
    let video = matches!(ext.as_str(), "mp4" | "mov" | "mkv" | "avi" | "webm" | "m4v");
    if !pdf && !video {
        return Vec::new();
    }
    // Absolute filesystem paths prevent input being interpreted as a URL or option.
    let input = path;
    if !input.is_file() {
        return Vec::new();
    }
    let Ok(staging) = tempfile::tempdir() else {
        return Vec::new();
    };
    let mut previews = Vec::new();
    for n in 0..3 {
        let prefix = staging.path().join(format!("preview-{n}"));
        let jpg = prefix.with_extension("jpg");
        let (command, label) = if pdf {
            let page = (n + if include_first { 1 } else { 2 }).to_string();
            let mut cmd = Command::new("pdftoppm");
            cmd.args([
                "-f",
                &page,
                "-l",
                &page,
                "-scale-to",
                "1280",
                "-jpeg",
                "-singlefile",
            ])
            .arg(&input)
            .arg(&prefix);
            (cmd, format!("第 {page} 页"))
        } else {
            let seconds = [1, 5, 10][n].to_string();
            let mut cmd = Command::new("ffmpeg");
            cmd.args([
                "-nostdin",
                "-v",
                "error",
                "-protocol_whitelist",
                "file,pipe",
                "-ss",
                &seconds,
                "-i",
            ])
            .arg(&input)
            .args([
                "-frames:v",
                "1",
                "-vf",
                "scale=1280:1280:force_original_aspect_ratio=decrease",
                "-q:v",
                "3",
                "-y",
            ])
            .arg(&jpg);
            (cmd, format!("{} 秒", seconds))
        };
        if run_tool(command).await {
            if let Some(data) = read_jpeg(&jpg).await {
                previews.push((label, data));
            } else if pdf {
                break;
            }
        } else if pdf {
            break;
        }
    }
    previews
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn unsupported_and_missing_inputs_are_skipped() {
        let path = Path::new("missing-file.pdf");
        assert!(extra_previews(path, "pdf", true).await.is_empty());
        assert!(extra_previews(path, "blend", false).await.is_empty());
    }
}

//! Host-owned publication. The pure encoder never sees the destination.
//! Automatic versions are atomically no-clobber. The existing explicit
//! autoVersion:false mode is an atomic replacement of the one requested name.
use std::fs;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};

/// Scan `output_dir` for `<base_name>_v<N>.pdf` and return the next versioned path.
fn next_versioned_pdf_path(
    output_dir: &Path,
    base_name: &str,
    auto_version: bool,
) -> Result<(PathBuf, u32), String> {
    let clean_base = base_name
        .trim()
        .trim_end_matches(".pdf")
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            c if c.is_control() => '_',
            _ => c,
        })
        .collect::<String>();
    let base = if clean_base.trim().is_empty() {
        "方案审阅"
    } else {
        clean_base.trim()
    };

    if !auto_version {
        return Ok((output_dir.join(format!("{base}.pdf")), 1));
    }

    let prefix = format!("{base}_v").to_ascii_lowercase();
    let mut max_ver: u32 = 0;
    {
        let entries =
            fs::read_dir(output_dir).map_err(|e| format!("无法读取 PDF 输出目录：{e}"))?;
        for entry in entries {
            let entry = entry.map_err(|e| format!("无法读取 PDF 输出名称：{e}"))?;
            let name = entry.file_name().to_string_lossy().to_string();
            let lower = name.to_ascii_lowercase();
            if let Some(rest) = lower.strip_prefix(&prefix)
                && let Some(num_str) = rest.strip_suffix(".pdf")
                && let Ok(num) = num_str.parse::<u32>()
            {
                max_ver = max_ver.max(num);
            }
        }
    }
    let next_ver = max_ver
        .checked_add(1)
        .ok_or("PDF 版本号已达上限，请更换文件名称")?;
    Ok((output_dir.join(format!("{base}_v{next_ver}.pdf")), next_ver))
}

/// Publish verified in-memory bytes via a same-directory temp file. Automatic
/// version races retry without re-encoding. No delete-before-write fallback.
pub(super) fn publish_pdf(
    output_dir: &Path,
    base_name: &str,
    auto_version: bool,
    pdf_bytes: &[u8],
) -> Result<(PathBuf, u32), String> {
    let mut tmp = tempfile::NamedTempFile::new_in(output_dir)
        .map_err(|e| format!("创建临时 PDF 失败：{e}"))?;
    tmp.write_all(pdf_bytes)
        .map_err(|e| format!("写入 PDF 失败：{e}"))?;
    tmp.flush().map_err(|e| format!("刷新 PDF 失败：{e}"))?;
    tmp.as_file()
        .sync_all()
        .map_err(|e| format!("同步 PDF 失败：{e}"))?;

    if !auto_version {
        let (path, version) = next_versioned_pdf_path(output_dir, base_name, false)?;
        tmp.persist(&path)
            .map_err(|e| format!("落盘 PDF 失败 ({}): {}", path.display(), e.error))?;
        return Ok((path, version));
    }

    // More than a single caller can choose the same version before publishing.
    // Retry only actual name collisions; never force permissions or overwrite
    // a locked/readonly target to make an export "succeed".
    for _ in 0..32 {
        let (path, version) = next_versioned_pdf_path(output_dir, base_name, true)?;
        match tmp.persist_noclobber(&path) {
            Ok(_) => return Ok((path, version)),
            Err(e) if e.error.kind() == ErrorKind::AlreadyExists => {
                tmp = e.file;
            }
            Err(e) => return Err(format!("落盘 PDF 失败 ({}): {}", path.display(), e.error)),
        }
    }
    Err("PDF 自动版本名称持续冲突，请稍后再试（未覆盖任何已有文件）".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn increments_versioned_pdf_filenames() {
        let dir = tempfile::tempdir().unwrap();
        let (p1, v1) = next_versioned_pdf_path(dir.path(), "方案审阅", true).unwrap();
        assert_eq!(v1, 1);
        assert!(p1.ends_with("方案审阅_v1.pdf"));
        fs::write(&p1, b"pdf").unwrap();

        let (p2, v2) = next_versioned_pdf_path(dir.path(), "方案审阅", true).unwrap();
        assert_eq!(v2, 2);
        assert!(p2.ends_with("方案审阅_v2.pdf"));
        fs::write(&p2, b"pdf").unwrap();

        let (p3, v3) = next_versioned_pdf_path(dir.path(), "方案审阅", true).unwrap();
        assert_eq!(v3, 3);
        assert!(p3.ends_with("方案审阅_v3.pdf"));
    }

    #[test]
    fn competing_automatic_versions_never_replace_an_existing_output() {
        let dir = tempfile::tempdir().unwrap();
        let original = dir.path().join("审阅_v1.pdf");
        fs::write(&original, b"older").unwrap();
        let barrier = std::sync::Barrier::new(8);
        let exports = std::thread::scope(|scope| {
            (0..8)
                .map(|idx| {
                    let path = dir.path();
                    let barrier = &barrier;
                    scope.spawn(move || {
                        barrier.wait();
                        let bytes = format!("output-{idx}").into_bytes();
                        let (published, version) = publish_pdf(path, "审阅", true, &bytes).unwrap();
                        (published, version, bytes)
                    })
                })
                .collect::<Vec<_>>()
                .into_iter()
                .map(|h| h.join().unwrap())
                .collect::<Vec<_>>()
        });
        let mut versions = exports.iter().map(|(_, v, _)| *v).collect::<Vec<_>>();
        versions.sort_unstable();
        assert_eq!(versions, (2..=9).collect::<Vec<_>>());
        for (path, _, bytes) in exports {
            assert_eq!(fs::read(path).unwrap(), bytes);
        }
        assert_eq!(fs::read(original).unwrap(), b"older");
    }

    #[test]
    fn explicit_fixed_name_preserves_existing_replacement_contract() {
        let dir = tempfile::tempdir().unwrap();
        let (first, version) = publish_pdf(dir.path(), "固定", false, b"first").unwrap();
        let (second, next) = publish_pdf(dir.path(), "固定", false, b"second").unwrap();
        assert_eq!(first, second);
        assert_eq!((version, next), (1, 1));
        assert_eq!(fs::read(first).unwrap(), b"second");
    }

    #[test]
    fn excessive_version_fails_without_touching_existing_file() {
        let dir = tempfile::tempdir().unwrap();
        let previous = dir.path().join("审阅_v4294967295.pdf");
        fs::write(&previous, b"keep").unwrap();
        assert!(publish_pdf(dir.path(), "审阅", true, b"new").is_err());
        assert_eq!(fs::read(previous).unwrap(), b"keep");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }
}

//! Standalone conservative Windows recovery script. No dependency on FileLane at run time.

use super::Result;
use serde_json::{Value, json};
use std::{fmt::Write as _, io::Write, path::Path};

const LAUNCHER: &str = r#"@echo off
chcp 65001 >nul
setlocal DisableDelayedExpansion
set "FILELANE_RECOVERY_SCRIPT=%~f0"
set "FILELANE_RECOVERY_TARGET=%~1"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -Command "$s=[IO.File]::ReadAllText($env:FILELANE_RECOVERY_SCRIPT,[Text.Encoding]::UTF8);$m='#FILELANE-PS-'+'PAYLOAD#';$i=$s.IndexOf($m,[StringComparison]::Ordinal);if($i -lt 0){exit 2};& ([ScriptBlock]::Create($s.Substring($i+$m.Length)))"
set "RC=%ERRORLEVEL%"
if "%~1"=="--self-test" exit /b %RC%
echo.
pause
exit /b %RC%
#FILELANE-PS-PAYLOAD#
"#;

fn render_script(library_root: &Path) -> Result<String> {
    let path = library_root
        .to_str()
        .ok_or("项目库路径不是有效的 Unicode 字符串")?
        .replace('/', "\\");
    // Do not interpolate user paths into CMD or PowerShell source. Only hex digits are inserted.
    let mut hex = String::with_capacity(path.len() * 2);
    for byte in path.as_bytes() {
        write!(hex, "{byte:02x}")?;
    }
    let payload = include_str!("unlock_export.ps1").replace("__LIBRARY_HEX__", &hex);
    Ok(format!("{LAUNCHER}{payload}").replace("\r\n", "\n").replace('\n', "\r\n"))
}

pub(super) fn export_unlock_script(library_root: &Path, destination: &Path) -> Result<Value> {
    if !destination.is_absolute() || !destination.is_dir() {
        return Err("请选择有效的脚本导出目录".into());
    }
    let script = render_script(library_root)?;
    let out_path = destination.join("FileLane-一键解锁归档库.cmd");
    // Atomic replacement avoids writing through an existing destination file link.
    let mut output = tempfile::NamedTempFile::new_in(destination)?;
    output.write_all(script.as_bytes())?;
    output.as_file().sync_all()?;
    output.persist(&out_path)?;
    Ok(json!({
        "message": format!("已导出独立恢复脚本（只解除可核验的归档防删权限）：{}", out_path.display()),
        "path": out_path,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recovery_embeds_path_as_data_not_shell_source() {
        let path = r"D:\中文库 & 100% ! ^ ('资料')";
        let script = render_script(Path::new(path)).unwrap();
        assert!(!script.contains(path));
        let encoded: String = path.as_bytes().iter().map(|b| format!("{b:02x}")).collect();
        assert!(script.contains(&encoded));
        assert!(!script.contains("__LIBRARY_HEX__"));
        assert!(!script.contains("/remove:d"));
        assert!(script.contains("DisableDelayedExpansion"));
        assert!(script.contains("--self-test"));
    }
}

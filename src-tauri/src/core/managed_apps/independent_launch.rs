//! Ordinary application launches must not become children of our dev runner.
//! Windows Explorer, not FileLane, owns the launch:
//! https://learn.microsoft.com/windows/win32/shell/samples-execinexplorer
//! A detached console alone still inherits a Windows Job and a taskkill /T tree.

use std::path::Path;

#[cfg(any(windows, test))]
pub(super) fn quote_arg(arg: &str) -> String {
    // Windows CRT command-line quoting; this string is passed as ShellExecute
    // arguments, never interpreted by cmd.exe or PowerShell.
    if !arg.is_empty() && !arg.chars().any(|c| c.is_whitespace() || c == '"') {
        return arg.to_owned();
    }
    let mut result = String::from("\"");
    let mut backslashes = 0;
    for c in arg.chars() {
        if c == '\\' {
            backslashes += 1;
        } else if c == '"' {
            result.extend(std::iter::repeat_n('\\', backslashes * 2 + 1));
            result.push(c);
            backslashes = 0;
        } else {
            result.extend(std::iter::repeat_n('\\', backslashes));
            result.push(c);
            backslashes = 0;
        }
    }
    result.extend(std::iter::repeat_n('\\', backslashes * 2));
    result.push('"');
    result
}

#[cfg(windows)]
pub(super) fn launch(exe: &Path, args: &[String]) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    // Pass an actual resolved executable; never rely on shell URL/PATH lookup
    // or invoke a shell command constructed from user-program arguments.
    if !exe.is_absolute()
        || !exe.is_file()
        || exe.as_os_str().encode_wide().any(|c| c == 0)
        || args.iter().any(|arg| arg.contains('\0'))
    {
        return Err("独立启动需要存在的绝对可执行文件路径及有效参数".into());
    }
    let directory = exe.parent().ok_or("可执行文件缺少工作目录")?;
    let file = exe.as_os_str().encode_wide().collect::<Vec<_>>();
    let directory = directory.as_os_str().encode_wide().collect::<Vec<_>>();
    let parameters = args
        .iter()
        .map(|arg| quote_arg(arg))
        .collect::<Vec<_>>()
        .join(" ");

    // A fresh STA avoids changing another thread's (including Tokio/Tauri's)
    // COM apartment. The operation does not retain handles to the external app.
    std::thread::Builder::new()
        .name("filelane-explorer-launch".into())
        .spawn(move || windows_launch(&file, &directory, &parameters))
        .map_err(|e| format!("无法创建独立启动线程：{e}"))?
        .join()
        .map_err(|_| "独立启动线程发生错误".to_owned())?
        .map_err(|e| {
            format!("Windows 资源管理器独立启动失败：{e}；未改用会随宿主退出的进程启动方式")
        })
}

#[cfg(windows)]
fn windows_launch(file: &[u16], directory: &[u16], parameters: &str) -> windows::core::Result<()> {
    use windows::{
        Win32::{
            System::{
                Com::{
                    CLSCTX_LOCAL_SERVER, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
                    CoCreateInstance, CoInitializeEx, CoUninitialize, IDispatch, IServiceProvider,
                },
                Variant::VARIANT,
            },
            UI::Shell::{
                IShellBrowser, IShellDispatch2, IShellFolderViewDual, IShellWindows,
                SID_STopLevelBrowser, SVGIO_BACKGROUND, SWC_DESKTOP, SWFO_NEEDDISPATCH,
                ShellWindows,
            },
        },
        core::{BSTR, Interface},
    };
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe { CoUninitialize() }
        }
    }
    // Get the existing desktop's automation object, rather than an in-process
    // Shell.Application object, so ShellExecute really executes in Explorer.
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE).ok()?;
        let _apartment = Apartment;
        let windows: IShellWindows = CoCreateInstance(&ShellWindows, None, CLSCTX_LOCAL_SERVER)?;
        let location = VARIANT::from(0_i32); // CSIDL_DESKTOP
        let root = VARIANT::default();
        let mut hwnd = 0;
        let desktop =
            windows.FindWindowSW(&location, &root, SWC_DESKTOP, &mut hwnd, SWFO_NEEDDISPATCH)?;
        let service: IServiceProvider = desktop.cast()?;
        let browser: IShellBrowser = service.QueryService(&SID_STopLevelBrowser)?;
        let view = browser.QueryActiveShellView()?;
        let background: IDispatch = view.GetItemObject(SVGIO_BACKGROUND)?;
        let folder: IShellFolderViewDual = background.cast()?;
        let shell: IShellDispatch2 = folder.Application()?.cast()?;
        shell.ShellExecute(
            &BSTR::from_wide(file),
            &VARIANT::from(parameters),
            &VARIANT::from(BSTR::from_wide(directory)),
            &VARIANT::from("open"),
            &VARIANT::from(1_i32), // SW_SHOWNORMAL
        )
    }
}

#[cfg(not(windows))]
pub(super) fn launch(exe: &Path, args: &[String]) -> Result<(), String> {
    // On non-Windows retain the existing external-program semantics. FileLane's
    // Windows Job / Explorer separation is not claimed for other platforms.
    let mut command = std::process::Command::new(exe);
    command.args(args);
    if let Some(dir) = exe.parent() {
        command.current_dir(dir);
    }
    command.spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::quote_arg;

    #[test]
    fn windows_arguments_keep_spaces_quotes_empty_and_trailing_slashes() {
        assert_eq!(quote_arg("normal"), "normal");
        assert_eq!(quote_arg(""), "\"\"");
        assert_eq!(quote_arg("中文 文件"), "\"中文 文件\"");
        assert_eq!(quote_arg("C:\\with space\\"), "\"C:\\with space\\\\\"");
        assert_eq!(quote_arg("say\"hi"), "\"say\\\"hi\"");
        assert_eq!(quote_arg("abc\\\"d"), "\"abc\\\\\\\"d\"");
        assert_eq!(quote_arg("x&y"), "x&y");
    }
}

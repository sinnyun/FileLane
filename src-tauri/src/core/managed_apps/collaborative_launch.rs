//! Windows opt-in collaboration launch. The interactive shell is the documented
//! process-creation parent, so neither the development runner's process tree
//! nor its kill-on-close Job owns the editor. The original returned process
//! handle is retained for the optional normal-close request.
//! https://learn.microsoft.com/windows/win32/api/processthreadsapi/nf-processthreadsapi-updateprocthreadattribute

use super::independent_launch::quote_arg;
use std::{
    ffi::OsString,
    io,
    mem::{size_of, zeroed},
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::{Path, PathBuf},
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::HANDLE,
    System::{
        JobObjects::IsProcessInJob,
        RemoteDesktop::ProcessIdToSessionId,
        SystemInformation::GetWindowsDirectoryW,
        Threading::{
            CREATE_NEW_PROCESS_GROUP, CREATE_SUSPENDED, CreateProcessW, DETACHED_PROCESS,
            DeleteProcThreadAttributeList, EXTENDED_STARTUPINFO_PRESENT, GetCurrentProcessId,
            GetProcessId, InitializeProcThreadAttributeList, LPPROC_THREAD_ATTRIBUTE_LIST,
            OpenProcess, PROC_THREAD_ATTRIBUTE_PARENT_PROCESS, PROCESS_CREATE_PROCESS,
            PROCESS_INFORMATION, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
            ResumeThread, STARTUPINFOEXW, TerminateProcess, UpdateProcThreadAttribute,
        },
    },
    UI::WindowsAndMessaging::{GetShellWindow, GetWindowThreadProcessId},
};

fn win_error(stage: &str) -> String {
    format!("{stage}：{}", io::Error::last_os_error())
}

fn in_any_job(handle: HANDLE) -> Result<bool, String> {
    let mut inside = 0;
    if unsafe { IsProcessInJob(handle, null_mut(), &mut inside) } == 0 {
        Err(win_error("无法验证进程与 Windows Job 的关联"))
    } else {
        Ok(inside != 0)
    }
}

fn session_id(pid: u32) -> Result<u32, String> {
    let mut session = 0;
    if unsafe { ProcessIdToSessionId(pid, &mut session) } == 0 {
        return Err(win_error("无法验证进程所属会话"));
    }
    Ok(session)
}
fn shell_is_system_explorer(handle: HANDLE) -> Result<bool, String> {
    let mut image = vec![0u16; 32768];
    let mut length = image.len() as u32;
    if unsafe { QueryFullProcessImageNameW(handle, 0, image.as_mut_ptr(), &mut length) } == 0
        || length == 0
        || length as usize >= image.len()
    {
        return Err(win_error("无法读取已注册桌面 Shell 的可执行文件"));
    }
    let image = PathBuf::from(OsString::from_wide(&image[..length as usize]));
    let mut windows = vec![0u16; 32768];
    let length = unsafe { GetWindowsDirectoryW(windows.as_mut_ptr(), windows.len() as u32) };
    if length == 0 || length as usize >= windows.len() {
        return Err(win_error("无法读取 Windows 系统目录"));
    }
    let explorer =
        PathBuf::from(OsString::from_wide(&windows[..length as usize])).join("explorer.exe");
    let image = image
        .canonicalize()
        .map_err(|e| format!("无法验证桌面 Shell 路径：{e}"))?;
    let explorer = explorer
        .canonicalize()
        .map_err(|e| format!("无法验证系统 Explorer 路径：{e}"))?;
    Ok(image.as_os_str().eq_ignore_ascii_case(explorer.as_os_str()))
}

fn shell_parent() -> Result<OwnedHandle, String> {
    let hwnd = unsafe { GetShellWindow() };
    let mut pid = 0;
    if hwnd.is_null()
        || unsafe { GetWindowThreadProcessId(hwnd, &mut pid) } == 0
        || pid == 0
        || pid == unsafe { GetCurrentProcessId() }
    {
        return Err("当前会话没有可验证的 Windows 桌面 Shell".into());
    }
    let raw = unsafe {
        OpenProcess(
            PROCESS_CREATE_PROCESS | PROCESS_QUERY_LIMITED_INFORMATION,
            0,
            pid,
        )
    };
    if raw.is_null() {
        return Err(win_error("无法访问桌面 Shell 的进程创建权限"));
    }
    let shell = unsafe { OwnedHandle::from_raw_handle(raw) };
    // The handle must still identify the registered desktop shell. We never
    // choose a process by image name or weaken access constraints.
    let mut confirmed = 0;
    if unsafe { GetProcessId(shell.as_raw_handle()) } != pid
        || unsafe { GetShellWindow() } != hwnd
        || unsafe { GetWindowThreadProcessId(hwnd, &mut confirmed) } == 0
        || confirmed != pid
    {
        return Err("桌面 Shell 已变化，无法确认独立启动".into());
    }
    if session_id(pid)? != session_id(unsafe { GetCurrentProcessId() })?
        || !shell_is_system_explorer(shell.as_raw_handle())?
    {
        return Err("当前桌面 Shell 不是同一会话中的 Windows 系统 Explorer".into());
    }
    if in_any_job(shell.as_raw_handle())? {
        return Err("桌面 Shell 本身处于 Windows Job，无法保证独立运行".into());
    }
    Ok(shell)
}

struct Attributes {
    // usize alignment is sufficient for the opaque Windows attribute list.
    storage: Vec<usize>,
    list: LPPROC_THREAD_ATTRIBUTE_LIST,
}
impl Attributes {
    fn new(parent: &HANDLE) -> Result<Self, String> {
        let mut bytes = 0;
        unsafe {
            InitializeProcThreadAttributeList(null_mut(), 1, 0, &mut bytes);
        }
        if bytes == 0 || bytes > 1024 * 1024 {
            return Err("Windows 进程属性列表尺寸异常".into());
        }
        let mut storage = vec![0usize; bytes.div_ceil(size_of::<usize>())];
        let list = storage.as_mut_ptr().cast();
        if unsafe { InitializeProcThreadAttributeList(list, 1, 0, &mut bytes) } == 0 {
            return Err(win_error("无法初始化独立进程属性"));
        }
        let attrs = Self { storage, list };
        if unsafe {
            UpdateProcThreadAttribute(
                attrs.list,
                0,
                PROC_THREAD_ATTRIBUTE_PARENT_PROCESS as usize,
                (parent as *const HANDLE).cast(),
                size_of::<HANDLE>(),
                null_mut(),
                null(),
            )
        } == 0
        {
            return Err(win_error("无法设置桌面 Shell 进程创建属性"));
        }
        Ok(attrs)
    }
}
impl Drop for Attributes {
    fn drop(&mut self) {
        unsafe {
            DeleteProcThreadAttributeList(self.list);
        }
        // storage remains valid until after DeleteProcThreadAttributeList.
        let _ = &self.storage;
    }
}

// Only used if creation validation failed before the initial thread was ever
// resumed. No editor code has executed and no document can be open in this
// new candidate. Never called for an already-running process or exit policy.
fn discard_unstarted(process: &OwnedHandle) {
    if unsafe { TerminateProcess(process.as_raw_handle(), 1) } == 0 {
        tracing::warn!("could not discard never-started process candidate");
    }
}

pub(super) fn launch_owned(exe: &Path, args: &[String]) -> Result<(OwnedHandle, u32), String> {
    if !exe.is_absolute()
        || !exe.is_file()
        || exe.as_os_str().encode_wide().any(|n| n == 0)
        || args.iter().any(|arg| arg.contains('\0'))
    {
        return Err("独立受管启动需要存在的绝对可执行文件路径及有效参数".into());
    }
    let directory = exe.parent().ok_or("可执行文件缺少工作目录")?;
    let exe_name = exe
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect::<Vec<_>>();
    let directory = directory
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect::<Vec<_>>();
    // Exact wide path for argv[0], followed by CRT-safe quoted user arguments.
    let mut command = vec![b'"' as u16];
    command.extend(exe.as_os_str().encode_wide());
    command.push(b'"' as u16);
    for arg in args {
        command.push(b' ' as u16);
        command.extend(quote_arg(arg).encode_utf16());
    }
    command.push(0);
    if command.len() > 32767 {
        return Err("独立进程命令参数过长".into());
    }
    let shell = shell_parent()?;
    let raw_shell = shell.as_raw_handle();
    let attrs = Attributes::new(&raw_shell)?;
    let mut startup: STARTUPINFOEXW = unsafe { zeroed() };
    startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
    startup.lpAttributeList = attrs.list;
    let mut info: PROCESS_INFORMATION = unsafe { zeroed() };
    let created = unsafe {
        CreateProcessW(
            exe_name.as_ptr(),
            command.as_mut_ptr(),
            null(),
            null(),
            0,
            EXTENDED_STARTUPINFO_PRESENT
                | CREATE_SUSPENDED
                | CREATE_NEW_PROCESS_GROUP
                | DETACHED_PROCESS,
            null(),
            directory.as_ptr(),
            &startup.StartupInfo,
            &mut info,
        )
    };
    if created == 0 {
        return Err(win_error("Windows 独立受管进程创建失败"));
    }
    // PROCESS_INFORMATION owns these exact handles from this creation.
    let process = unsafe { OwnedHandle::from_raw_handle(info.hProcess) };
    let thread = unsafe { OwnedHandle::from_raw_handle(info.hThread) };
    let verified = unsafe { GetProcessId(process.as_raw_handle()) } == info.dwProcessId
        && matches!((session_id(info.dwProcessId), session_id(unsafe {GetCurrentProcessId()})), (Ok(a), Ok(b)) if a==b);
    if !verified {
        discard_unstarted(&process);
        return Err("无法确认新启动工具的进程身份或会话".into());
    }
    match in_any_job(process.as_raw_handle()) {
        Ok(false) => {}
        Ok(true) => {
            discard_unstarted(&process);
            return Err(
                "新启动工具会继承 Windows Job，已取消未执行的启动；不会尝试危险的直启".into(),
            );
        }
        Err(e) => {
            discard_unstarted(&process);
            return Err(e);
        }
    }
    let resumed = unsafe { ResumeThread(thread.as_raw_handle()) };
    if resumed == u32::MAX {
        let error = win_error("无法启动已验证的独立工具");
        discard_unstarted(&process);
        return Err(error);
    }
    // After ResumeThread succeeds we never terminate this application, even
    // if retaining its handle later fails. The user and editor own its data.
    Ok((process, info.dwProcessId))
}

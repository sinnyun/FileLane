//! Start the trusted worker suspended, assign its private Windows job, then resume.
//! Restrict inherited handles to the three standard streams. Never fall back to an unbound worker.
use super::package::{R, err};
use std::{
    ffi::OsStr,
    fs::File,
    mem::{size_of, zeroed},
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::Path,
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::{DUPLICATE_SAME_ACCESS, DuplicateHandle, HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT},
    System::{JobObjects::*, Threading::*},
};
fn failure(s: &str) -> String {
    format!("{s}: {}", std::io::Error::last_os_error())
}
fn inherited(file: &File) -> R<OwnedHandle> {
    let process = unsafe { GetCurrentProcess() };
    let mut handle: HANDLE = null_mut();
    if unsafe {
        DuplicateHandle(
            process,
            file.as_raw_handle(),
            process,
            &mut handle,
            0,
            1,
            DUPLICATE_SAME_ACCESS,
        )
    } == 0
    {
        return Err(failure("无法建立 worker 私有标准流"));
    }
    Ok(unsafe { OwnedHandle::from_raw_handle(handle) })
}
fn wide(s: &OsStr) -> Vec<u16> {
    s.encode_wide().chain([0]).collect()
}
struct Attributes {
    list: LPPROC_THREAD_ATTRIBUTE_LIST,
    _storage: Vec<usize>,
}
impl Attributes {
    fn new(handles: &[HANDLE; 3]) -> R<Self> {
        let mut bytes = 0usize;
        unsafe { InitializeProcThreadAttributeList(null_mut(), 1, 0, &mut bytes) };
        if bytes == 0 {
            return Err(failure("无法分配进程属性"));
        }
        let mut storage = vec![0usize; bytes.div_ceil(size_of::<usize>())];
        let list = storage.as_mut_ptr().cast();
        if unsafe { InitializeProcThreadAttributeList(list, 1, 0, &mut bytes) } == 0 {
            return Err(failure("无法初始化进程属性"));
        }
        let owner = Self {
            list,
            _storage: storage,
        };
        if unsafe {
            UpdateProcThreadAttribute(
                list,
                0,
                PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
                handles.as_ptr().cast(),
                size_of::<[HANDLE; 3]>(),
                null_mut(),
                null_mut(),
            )
        } == 0
        {
            return Err(failure("无法限制继承句柄"));
        }
        Ok(owner)
    }
}
impl Drop for Attributes {
    fn drop(&mut self) {
        unsafe { DeleteProcThreadAttributeList(self.list) }
    }
}
pub struct Child {
    process: OwnedHandle,
    _job: OwnedHandle,
}
impl Child {
    pub fn launch(
        exe: &Path,
        work: &Path,
        stdin: &Path,
        stdout: &Path,
        low_priority: bool,
        memory_limit: Option<usize>,
    ) -> R<Self> {
        super::worker::allowed()?;
        let h = unsafe { CreateJobObjectW(null(), null()) };
        if h.is_null() {
            return Err(failure("无法创建扩展 Job"));
        }
        let job = unsafe { OwnedHandle::from_raw_handle(h) };
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { zeroed() };
        limits.BasicLimitInformation.LimitFlags =
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
        limits.BasicLimitInformation.ActiveProcessLimit = 1;
        if let Some(max) = memory_limit {
            limits.BasicLimitInformation.LimitFlags |= JOB_OBJECT_LIMIT_PROCESS_MEMORY;
            limits.ProcessMemoryLimit = max;
        }
        if unsafe {
            SetInformationJobObject(
                h,
                JobObjectExtendedLimitInformation,
                (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
        } == 0
        {
            return Err(failure("无法限制扩展 Job"));
        }
        let a = inherited(&File::open(stdin).map_err(err)?)?;
        let b = inherited(&File::create_new(stdout).map_err(err)?)?;
        let c = inherited(&File::options().write(true).open("NUL").map_err(err)?)?;
        let handles = [a.as_raw_handle(), b.as_raw_handle(), c.as_raw_handle()];
        let attrs = Attributes::new(&handles)?;
        let mut startup: STARTUPINFOEXW = unsafe { zeroed() };
        startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
        startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        startup.StartupInfo.hStdInput = handles[0];
        startup.StartupInfo.hStdOutput = handles[1];
        startup.StartupInfo.hStdError = handles[2];
        startup.lpAttributeList = attrs.list;
        let mut info: PROCESS_INFORMATION = unsafe { zeroed() };
        let app = wide(exe.as_os_str());
        let directory = wide(work.as_os_str());
        let mut command = vec![b'"' as u16];
        command.extend(exe.as_os_str().encode_wide());
        command.extend([b'"' as u16, 0]);
        let mut env = Vec::<u16>::new();
        if let Some(root) = std::env::var_os("SystemRoot") {
            env.extend("SystemRoot=".encode_utf16());
            env.extend(root.encode_wide());
            env.push(0)
        }
        env.extend("TEMP=".encode_utf16());
        env.extend(work.as_os_str().encode_wide());
        env.push(0);
        env.extend("TMP=".encode_utf16());
        env.extend(work.as_os_str().encode_wide());
        env.extend([0, 0]);
        if unsafe {
            CreateProcessW(
                app.as_ptr(),
                command.as_mut_ptr(),
                null(),
                null(),
                1,
                CREATE_NO_WINDOW
                    | if low_priority {
                        BELOW_NORMAL_PRIORITY_CLASS
                    } else {
                        0
                    }
                    | CREATE_SUSPENDED
                    | CREATE_UNICODE_ENVIRONMENT
                    | EXTENDED_STARTUPINFO_PRESENT,
                env.as_ptr().cast(),
                directory.as_ptr(),
                &startup.StartupInfo,
                &mut info,
            )
        } == 0
        {
            return Err(failure("无法创建扩展 worker"));
        }
        let process = unsafe { OwnedHandle::from_raw_handle(info.hProcess) };
        let thread = unsafe { OwnedHandle::from_raw_handle(info.hThread) };
        // Nothing from the installed package can execute before admission to the job.
        if unsafe { AssignProcessToJobObject(h, process.as_raw_handle()) } == 0 {
            let e = failure("无法将未运行的 worker 绑定到私有 Job");
            unsafe {
                TerminateProcess(process.as_raw_handle(), 1);
                WaitForSingleObject(process.as_raw_handle(), 5000);
            }
            return Err(e);
        }
        if unsafe { ResumeThread(thread.as_raw_handle()) } == u32::MAX {
            let e = failure("无法恢复 worker");
            unsafe {
                TerminateProcess(process.as_raw_handle(), 1);
                WaitForSingleObject(process.as_raw_handle(), 5000);
            }
            return Err(e);
        }
        Ok(Self { process, _job: job })
    }
    pub fn status(&self) -> R<Option<bool>> {
        match unsafe { WaitForSingleObject(self.process.as_raw_handle(), 0) } {
            WAIT_TIMEOUT => Ok(None),
            WAIT_OBJECT_0 => {
                let mut code = 0u32;
                if unsafe { GetExitCodeProcess(self.process.as_raw_handle(), &mut code) } == 0 {
                    Err(failure("无法获取 worker 退出码"))
                } else {
                    Ok(Some(code == 0))
                }
            }
            _ => Err(failure("worker 等待异常")),
        }
    }
    pub fn kill(&self) {
        unsafe {
            TerminateProcess(self.process.as_raw_handle(), 1);
            WaitForSingleObject(self.process.as_raw_handle(), 5000);
        }
    }
}

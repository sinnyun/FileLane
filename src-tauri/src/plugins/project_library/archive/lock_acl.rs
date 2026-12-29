//! Inspect and change only the exact, non-inheritable FileLane ACE on this handle.
//! Existing ACL entries keep their bytes and order; no write permission is granted.
use super::Result;
use std::{
    ffi::c_void,
    fs::{File, OpenOptions},
    io, mem,
    os::windows::{fs::OpenOptionsExt, io::AsRawHandle},
    path::Path,
    ptr::{from_mut, null_mut},
};
use windows_sys::Win32::{
    Foundation::{ERROR_SUCCESS, GENERIC_ALL, GENERIC_WRITE, LocalFree},
    Security::{
        Authorization::{GetSecurityInfo, SE_FILE_OBJECT},
        *,
    },
    Storage::FileSystem::*,
    System::SystemServices::*,
};

pub(super) const DIR_MASK: u32 = FILE_DELETE_CHILD;
pub(super) const FILE_MASK: u32 =
    DELETE | FILE_WRITE_DATA | FILE_APPEND_DATA | FILE_WRITE_EA | FILE_WRITE_ATTRIBUTES;
fn check(ok: i32) -> io::Result<()> {
    if ok != 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}
struct Descriptor(*mut c_void);
impl Drop for Descriptor {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                LocalFree(self.0);
            }
        }
    }
}

struct Policy {
    // File, descriptor and ACE storage stay alive through SetKernelObjectSecurity.
    file: File,
    _ancestors: Vec<File>,
    acl: *mut ACL,
    sd: Descriptor,
    world: [u32; 17],
    entries: Vec<(*const c_void, u32)>,
    own: Option<usize>,
}

fn check_object(file: &File, directory: bool) -> Result<()> {
    let mut tag = FILE_ATTRIBUTE_TAG_INFO::default();
    check(unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FileAttributeTagInfo,
            from_mut(&mut tag).cast(),
            mem::size_of_val(&tag) as u32,
        )
    })?;
    if (tag.FileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0) != directory
        || (tag.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
            && tag.ReparseTag & !IO_REPARSE_TAG_CLOUD_MASK != IO_REPARSE_TAG_CLOUD)
    {
        return Err("不是预期的归档对象或是未经确认的重解析点".into());
    }
    Ok(())
}
fn verify_final_name(file: &File, expected: &Path) -> Result<()> {
    use std::os::windows::ffi::OsStringExt;
    let flags = FILE_NAME_NORMALIZED | VOLUME_NAME_DOS;
    let size = unsafe { GetFinalPathNameByHandleW(file.as_raw_handle(), null_mut(), 0, flags) };
    if size == 0 {
        return Err(io::Error::last_os_error().into());
    }
    let mut buf = vec![0u16; size as usize + 1];
    let len = unsafe {
        GetFinalPathNameByHandleW(
            file.as_raw_handle(),
            buf.as_mut_ptr(),
            buf.len() as u32,
            flags,
        )
    };
    if len == 0 || len as usize >= buf.len() {
        return Err("无法确认当前文件的最终路径".into());
    }
    let final_name = std::ffi::OsString::from_wide(&buf[..len as usize]);
    let normal = |s: &std::ffi::OsStr| -> Result<String> {
        let path = s.to_str().ok_or("路径编码无法核验")?.replace('/', "\\");
        if let Some(unc) = path.strip_prefix(r"\\?\UNC\") {
            return Ok(format!(r"\\{unc}"));
        }
        Ok(path.strip_prefix(r"\\?\").unwrap_or(&path).to_owned())
    };
    let actual = normal(&final_name)?;
    if !actual.eq_ignore_ascii_case(&normal(expected.as_os_str())?) {
        // Windows TEMP commonly contains ADMINI~1. Expand only the *name* of the requested
        // path while the complete non-redirecting ancestor chain and leaf are pinned.
        // Never accept a different resolved target merely because it exists.
        let input = super::to_wide_null(expected.as_os_str());
        let required = unsafe { GetLongPathNameW(input.as_ptr(), null_mut(), 0) };
        if required == 0 {
            return Err(format!(
                "无法匹配权限目标的实际长路径：{}",
                io::Error::last_os_error()
            )
            .into());
        }
        let mut out = vec![0u16; required as usize + 1];
        let len = unsafe { GetLongPathNameW(input.as_ptr(), out.as_mut_ptr(), out.len() as u32) };
        if len == 0
            || len as usize >= out.len()
            || !actual.eq_ignore_ascii_case(&normal(&std::ffi::OsString::from_wide(
                &out[..len as usize],
            ))?)
        {
            return Err("打开的对象与已选择路径不符，已保留权限；请重新选择本机实际目录".into());
        }
    }
    Ok(())
}
impl Policy {
    fn open(path: &Path, directory: bool, write: bool) -> Result<Self> {
        // Hold non-redirecting ancestors from volume root downwards during writes. No
        // archive bytes are opened/read to resolve cloud placeholders.
        let mut ancestors = Vec::new();
        if write {
            if !path.is_absolute() {
                return Err("需要本地绝对路径".into());
            }
            let parts = path.ancestors().skip(1).collect::<Vec<_>>();
            for part in parts.into_iter().rev() {
                let h = OpenOptions::new()
                    .access_mode(0)
                    .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
                    .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
                    .open(part)?;
                check_object(&h, true)?;
                ancestors.push(h);
            }
        }
        let file = OpenOptions::new()
            .access_mode(READ_CONTROL | if write { WRITE_DAC } else { 0 })
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)?;
        check_object(&file, directory)?;
        if write {
            verify_final_name(&file, path)?;
        }
        if !directory {
            let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { mem::zeroed() };
            check(unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) })?;
            if info.nNumberOfLinks != 1 {
                return Err("归档分卷包含多个硬链接或无法确认链接数，已保持原权限".into());
            }
        }
        let mut sd = Descriptor(null_mut());
        let mut acl = null_mut();
        let rc = unsafe {
            GetSecurityInfo(
                file.as_raw_handle(),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION,
                null_mut(),
                null_mut(),
                &mut acl,
                null_mut(),
                &mut sd.0,
            )
        };
        if rc != ERROR_SUCCESS {
            return Err(io::Error::from_raw_os_error(rc as i32).into());
        }
        if acl.is_null() || unsafe { IsValidAcl(acl) } == 0 {
            return Err("无可安全编辑的 DACL，已保持原权限".into());
        }
        let mut world = [0u32; 17];
        let mut len = mem::size_of_val(&world) as u32;
        check(unsafe {
            CreateWellKnownSid(WinWorldSid, null_mut(), world.as_mut_ptr().cast(), &mut len)
        })?;
        let mask = if directory { DIR_MASK } else { FILE_MASK };
        let mut own = None;
        let mut entries = Vec::new();
        for i in 0..unsafe { (*acl).AceCount } {
            let mut p: *mut c_void = null_mut();
            check(unsafe { GetAce(acl, i.into(), &mut p) })?;
            if p.is_null() {
                return Err("无法读取 ACL 条目".into());
            }
            let header = unsafe { &*p.cast::<ACE_HEADER>() };
            match u32::from(header.AceType) {
                ACCESS_DENIED_ACE_TYPE => {
                    let ace = unsafe { &*p.cast::<ACCESS_DENIED_ACE>() };
                    if unsafe {
                        EqualSid(
                            std::ptr::addr_of!(ace.SidStart).cast_mut().cast(),
                            world.as_mut_ptr().cast(),
                        )
                    } != 0
                    {
                        if ace.Header.AceFlags == 0 && ace.Mask == mask && own.is_none() {
                            own = Some(usize::from(i));
                        } else if ace.Mask & (mask | GENERIC_ALL | GENERIC_WRITE) != 0 {
                            return Err("已有重叠、继承或重复的 Everyone 拒绝权限，不能确认为 FileLane 的独立锁，已保留".into());
                        }
                    }
                }
                ACCESS_DENIED_OBJECT_ACE_TYPE
                | ACCESS_DENIED_CALLBACK_ACE_TYPE
                | ACCESS_DENIED_CALLBACK_OBJECT_ACE_TYPE => {
                    return Err("含对象或条件拒绝权限，无法安全核验，已保留".into());
                }
                _ => {}
            }
            entries.push((p.cast_const(), u32::from(header.AceSize)));
        }
        Ok(Self {
            file,
            _ancestors: ancestors,
            acl,
            sd,
            world,
            entries,
            own,
        })
    }

    fn apply(mut self, directory: bool, lock: bool) -> Result<()> {
        if self.own.is_some() == lock {
            return Ok(());
        }
        let revision = u32::from(unsafe { (*self.acl).AclRevision });
        let need = mem::size_of::<ACL>()
            + self.entries.iter().map(|(_, n)| *n as usize).sum::<usize>()
            + if lock { 32 } else { 0 };
        if need > u16::MAX as usize {
            return Err("ACL 太大，无法安全追加权限".into());
        }
        let mut storage = vec![0u32; need.div_ceil(4)];
        let out = storage.as_mut_ptr().cast::<ACL>();
        check(unsafe { InitializeAcl(out, (storage.len() * 4) as u32, revision) })?;
        if lock {
            check(unsafe {
                AddAccessDeniedAceEx(
                    out,
                    revision,
                    0,
                    if directory { DIR_MASK } else { FILE_MASK },
                    self.world.as_mut_ptr().cast(),
                )
            })?;
        }
        for (i, (p, n)) in self.entries.iter().enumerate() {
            if !lock && self.own == Some(i) {
                continue;
            }
            check(unsafe { AddAce(out, revision, u32::MAX, *p, *n) })?;
        }
        let mut sd: SECURITY_DESCRIPTOR = unsafe { mem::zeroed() };
        let new = from_mut(&mut sd).cast();
        check(unsafe { InitializeSecurityDescriptor(new, SECURITY_DESCRIPTOR_REVISION) })?;
        let mut control = 0;
        let mut rev = 0;
        check(unsafe { GetSecurityDescriptorControl(self.sd.0, &mut control, &mut rev) })?;
        check(unsafe {
            SetSecurityDescriptorDacl(new, 1, out, i32::from(control & SE_DACL_DEFAULTED != 0))
        })?;
        let bits = SE_DACL_AUTO_INHERITED | SE_DACL_AUTO_INHERIT_REQ | SE_DACL_PROTECTED;
        check(unsafe { SetSecurityDescriptorControl(new, bits, control & bits) })?;
        // Apply only this file/directory DACL, not a tree rewrite, and never touch owner/SACL.
        check(unsafe {
            SetKernelObjectSecurity(self.file.as_raw_handle(), DACL_SECURITY_INFORMATION, new)
        })?;
        Ok(())
    }
}
pub(super) fn inspect(path: &Path, directory: bool) -> Result<bool> {
    Policy::open(path, directory, false)
        .map(|policy| policy.own.is_some())
        .map_err(|e| format!("不能核验 NTFS 权限（{}）：{e}", path.display()).into())
}
pub(super) fn change(path: &Path, directory: bool, lock: bool) -> Result<()> {
    if inspect(path, directory)? == lock {
        return Ok(());
    }
    Policy::open(path, directory, true)
        .and_then(|p| p.apply(directory, lock))
        .map_err(|e| {
            format!(
                "不能修改 NTFS 权限（{}）：{e}。请检查同步盘是否可写或需要授权。",
                path.display()
            )
            .into()
        })
}

//! Local, user-trusted extension packages. No network/installer scripts.
use crate::core::fs_walk::check_library_ancestors;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs,
    io::{self, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};
pub type R<T> = Result<T, String>;
pub fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Manifest {
    pub schema_version: u32,
    pub id: String,
    pub name: String,
    pub version: String,
    #[serde(default)]
    pub description: Option<String>,
    pub worker: Worker,
    pub capabilities: Vec<Capability>,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Worker {
    pub entry: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub protocol_version: Option<u32>,
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Thumbnail,
    Preview,
    Tool,
    Inspector,
    Background,
    TemplateScan,
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PreviewMode {
    Mesh,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Capability {
    pub kind: Kind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(
        rename = "previewMode",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub preview_mode: Option<PreviewMode>,
    #[serde(default)]
    pub extensions: Vec<String>,
}

impl Kind {
    pub fn key(self) -> &'static str {
        match self {
            Self::Thumbnail => "thumbnail",
            Self::Preview => "preview",
            Self::Tool => "tool",
            Self::Inspector => "inspector",
            Self::Background => "background",
            Self::TemplateScan => "template_scan",
        }
    }
}
impl Capability {
    pub fn key(&self) -> &str {
        self.id.as_deref().unwrap_or(self.kind.key())
    }
    pub fn accepts(&self, ext: &str) -> bool {
        self.extensions.is_empty() || self.extensions.iter().any(|e| e == ext)
    }
}

pub fn version(v: &str) -> Option<[u32; 3]> {
    let ns = v
        .split('.')
        .map(|s| {
            if !s.is_empty()
                && s.bytes().all(|b| b.is_ascii_digit())
                && (s == "0" || !s.starts_with('0'))
            {
                s.parse().ok()
            } else {
                None
            }
        })
        .collect::<Option<Vec<u32>>>()?;
    ns.try_into().ok()
}
pub(super) fn valid_id(id: &str) -> bool {
    id.len() <= 128
        && id.split('.').count() >= 2
        && id.split('.').all(|s| {
            !s.is_empty()
                && s.starts_with(|c: char| c.is_ascii_lowercase())
                && s.bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
}
fn part(s: &str) -> bool {
    let name = s
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    !s.is_empty()
        && s != "."
        && s != ".."
        && !s.ends_with([' ', '.'])
        && !s
            .chars()
            .any(|c| c.is_control() || "<>:\"/\\|?*".contains(c))
        && !matches!(
            name.as_str(),
            "CON" | "NUL" | "PRN" | "AUX" | "CONIN$" | "CONOUT$"
        )
        && !["COM", "LPT"].iter().any(|p| {
            name.strip_prefix(p)
                .is_some_and(|n| n.len() == 1 && n.as_bytes()[0].is_ascii_digit())
        })
}
fn path_safe(s: &str) -> bool {
    s.len() <= 512 && s.split('/').all(part)
}
impl Manifest {
    pub fn validate(&self) -> R<()> {
        if self.schema_version != 1
            || !valid_id(&self.id)
            || version(&self.version).is_none()
            || self.name.trim().is_empty()
            || self.name.len() > 256
            || self.description.as_ref().is_some_and(|s| s.len() > 8192)
            || !matches!(self.worker.protocol_version, None | Some(1 | 2 | 3 | 4 | 5))
            || self.capabilities.is_empty()
            || self.capabilities.len() > 32
        {
            return Err("扩展清单无效、版本不受支持或大小超限".into());
        }
        if !path_safe(&self.worker.entry)
            || !self.worker.entry.to_ascii_lowercase().ends_with(".exe")
        {
            return Err("worker 必须是包内相对路径的 Windows EXE".into());
        }
        // Protocol 5 is deliberately a dedicated structured template scanner.
        // It must not be admitted through earlier media or report operations,
        // and an old protocol must never claim structured scan capability.
        if self.worker.protocol_version == Some(5) {
            if self.capabilities.len() != 1 || self.capabilities[0].kind != Kind::TemplateScan {
                return Err("协议5仅支持一个专用模板扫描能力".into());
            }
        } else if self.capabilities.iter().any(|c| c.kind == Kind::TemplateScan) {
            return Err("模板扫描能力需要协议5".into());
        }
        let mut keys = HashSet::new();
        for c in &self.capabilities {
            if c.kind == Kind::TemplateScan
                && (c.id.is_none() || c.extensions.as_slice() != ["tdraw"])
            {
                return Err("模板扫描必须声明能力ID及唯一.tdraw格式".into());
            }
            if c.key().is_empty()
                || c.key().len() > 80
                || !c
                    .key()
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
                || !keys.insert((c.kind.key(), c.key()))
                || c.label.as_ref().is_some_and(|s| {
                    s.trim().is_empty() || s.len() > 160 || s.chars().any(char::is_control)
                })
            {
                return Err("扩展能力 ID 不合法、重复或名称超限".into());
            }
            if c.preview_mode.is_some()
                && (c.kind != Kind::Preview || !matches!(self.worker.protocol_version, Some(3 | 4)))
            {
                return Err("Mesh 预览需要协议3或4及 preview 能力".into());
            }
            let media = matches!(c.kind, Kind::Thumbnail | Kind::Preview);
            if (media && c.extensions.is_empty())
                || c.extensions.len() > 128
                || c.extensions.iter().any(|e| {
                    e.is_empty()
                        || e.len() > 24
                        || !e
                            .bytes()
                            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
                })
            {
                return Err("能力的文件扩展名必须为小写，不含前导点".into());
            }
        }
        Ok(())
    }
    pub fn supports_reports(&self) -> bool {
        matches!(self.worker.protocol_version, Some(2 | 3 | 4))
    }
    pub fn enabled_kind(&self, k: Kind) -> bool {
        match k {
            Kind::TemplateScan => self.worker.protocol_version == Some(5),
            Kind::Thumbnail | Kind::Preview => self.worker.protocol_version != Some(5),
            Kind::Tool | Kind::Inspector | Kind::Background => self.supports_reports(),
        }
    }
    pub fn supports_mesh(&self, ext: &str) -> bool {
        matches!(self.worker.protocol_version, Some(3 | 4))
            && self.capabilities.iter().any(|c| {
                c.kind == Kind::Preview
                    && c.preview_mode == Some(PreviewMode::Mesh)
                    && c.accepts(ext)
            })
    }
    pub fn supports(&self, k: Kind, ext: &str) -> bool {
        self.capabilities
            .iter()
            .any(|c| c.kind == k && c.extensions.iter().any(|e| e == ext))
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Installed {
    pub manifest: Manifest,
    pub digest: String,
    pub enabled: bool,
}
pub(super) const MAX_PACKAGE: u64 = 256 << 20;
const MAX_ENTRY: u64 = 128 << 20;
const MAX_HEADER: u64 = 64 << 10;
fn read_json<T: serde::de::DeserializeOwned>(p: &Path, max: u64) -> R<T> {
    check_library_ancestors(p).map_err(err)?;
    let mut buf = vec![];
    fs::File::open(p)
        .map_err(err)?
        .take(max + 1)
        .read_to_end(&mut buf)
        .map_err(err)?;
    if buf.len() as u64 > max {
        return Err("JSON 文件过大".into());
    }
    serde_json::from_slice(&buf).map_err(err)
}
pub fn version_dir(root: &Path, row: &Installed) -> PathBuf {
    root.join("packages")
        .join(&row.manifest.id)
        .join(format!("{}-{}", row.manifest.version, row.digest))
}
/// Fingerprint all validated, relative names and file bytes. Keeps installed payload bound to approval.
pub fn digest_dir(root: &Path) -> R<String> {
    let mut files = vec![];
    fn visit(root: &Path, dir: &Path, files: &mut Vec<PathBuf>, depth: usize) -> R<()> {
        if depth > 16 || files.len() > 2048 {
            return Err("扩展目录超限".into());
        }
        check_library_ancestors(dir).map_err(err)?;
        for e in fs::read_dir(dir).map_err(err)? {
            let e = e.map_err(err)?;
            let p = e.path();
            check_library_ancestors(&p).map_err(err)?;
            let ty = e.file_type().map_err(err)?;
            if ty.is_dir() {
                visit(root, &p, files, depth + 1)?
            } else if ty.is_file() {
                files.push(p.strip_prefix(root).map_err(err)?.to_path_buf())
            } else {
                return Err("扩展目录包含不允许的链接或特殊文件".into());
            }
        }
        Ok(())
    }
    visit(root, root, &mut files, 0)?;
    files.sort();
    let mut h = Sha256::new();
    let mut total = 0u64;
    for f in files {
        let name = f.to_string_lossy().replace('\\', "/");
        if !path_safe(&name) {
            return Err("扩展文件名无效".into());
        }
        let mut file = fs::File::open(root.join(&f)).map_err(err)?;
        let size = file.metadata().map_err(err)?.len();
        total = total
            .checked_add(size)
            .filter(|v| *v <= MAX_PACKAGE)
            .ok_or("扩展包过大")?;
        h.update((name.len() as u64).to_le_bytes());
        h.update(name.as_bytes());
        h.update(size.to_le_bytes());
        if io::copy(&mut (&mut file).take(size + 1), &mut h).map_err(err)? != size {
            return Err("扩展文件在验证中变化".into());
        }
    }
    Ok(format!("{:x}", h.finalize()))
}
pub fn verify(root: &Path, row: &Installed) -> R<PathBuf> {
    let dir = version_dir(root, row);
    let manifest: Manifest = read_json(&dir.join("manifest.json"), MAX_HEADER)?;
    if manifest != row.manifest || digest_dir(&dir)? != row.digest {
        return Err("扩展文件已更改，请重新安装并启用".into());
    }
    let exe = dir.join(&row.manifest.worker.entry);
    check_library_ancestors(&exe).map_err(err)?;
    if !exe.is_file() {
        return Err("扩展 worker 不存在".into());
    }
    check_executable(&exe)?;
    Ok(exe)
}
fn check_executable(path: &Path) -> R<()> {
    let mut f = fs::File::open(path).map_err(err)?;
    let mut dos = [0u8; 64];
    f.read_exact(&mut dos).map_err(err)?;
    let offset = u32::from_le_bytes(dos[60..64].try_into().unwrap()) as u64;
    if &dos[..2] != b"MZ"
        || offset < 64
        || offset > f.metadata().map_err(err)?.len().saturating_sub(26)
    {
        return Err("worker 不是有效 Windows PE 可执行文件".into());
    }
    f.seek(SeekFrom::Start(offset)).map_err(err)?;
    let mut pe = [0u8; 26];
    f.read_exact(&mut pe).map_err(err)?;
    let machine = u16::from_le_bytes([pe[4], pe[5]]);
    let characteristics = u16::from_le_bytes([pe[22], pe[23]]);
    let magic = u16::from_le_bytes([pe[24], pe[25]]);
    if &pe[..4] != b"PE\0\0"
        || characteristics & 0x2000 != 0
        || characteristics & 2 == 0
        || !matches!(magic, 0x10b | 0x20b)
    {
        return Err("worker 必须是可启动的 PE EXE 而非 DLL".into());
    }
    #[cfg(target_arch = "x86_64")]
    if !matches!(machine, 0x014c | 0x8664) {
        return Err("当前 Windows 版本不支持该 worker 的 CPU 架构".into());
    }
    #[cfg(target_arch = "aarch64")]
    if !matches!(machine, 0x014c | 0x8664 | 0xaa64) {
        return Err("当前 Windows 版本不支持该 worker 的 CPU 架构".into());
    }
    Ok(())
}
pub fn import(
    root: &Path,
    path: &Path,
    allow: impl FnOnce(&Installed) -> R<()>,
) -> R<(Installed, bool)> {
    if !path.is_absolute()
        || !path
            .extension()
            .and_then(|s| s.to_str())
            .is_some_and(|s| s.eq_ignore_ascii_case("zip"))
    {
        return Err("请选择本地 ZIP 扩展包".into());
    }
    check_library_ancestors(path).map_err(err)?;
    let source = fs::File::open(path).map_err(err)?;
    import_checked(root, source, None, allow)
}
/// Use the same open, private download handle whose exact ZIP bytes were verified.
#[cfg(test)]
pub(super) fn import_file(
    root: &Path,
    source: fs::File,
    identity: Option<(&str, &str)>,
) -> R<Installed> {
    import_checked(root, source, identity, |_| Ok(())).map(|(row, _)| row)
}
pub(super) fn import_checked(
    root: &Path,
    source: fs::File,
    identity: Option<(&str, &str)>,
    allow: impl FnOnce(&Installed) -> R<()>,
) -> R<(Installed, bool)> {
    if source.metadata().map_err(err)?.len() > MAX_PACKAGE {
        return Err("扩展包大于256MiB".into());
    }
    let mut zip = zip::ZipArchive::new(source).map_err(err)?;
    if zip.len() > 2048 {
        return Err("扩展包条目超限".into());
    }
    let stage = tempfile::Builder::new()
        .prefix("install-")
        .tempdir_in(root)
        .map_err(err)?;
    let (mut bytes, mut names) = (0u64, HashSet::new());
    for i in 0..zip.len() {
        let mut z = zip.by_index(i).map_err(err)?;
        let name = z.name().map_err(err)?.into_owned();
        let rel = name.trim_end_matches('/');
        if !path_safe(rel)
            || rel.split('/').count() > 16
            || !names.insert(rel.to_ascii_lowercase())
            || z.unix_mode()
                .is_some_and(|m| matches!(m & 0o170000, 0o120000 | 0o010000 | 0o020000 | 0o060000))
        {
            return Err("扩展 ZIP 含不安全、重复或链接路径".into());
        }
        let n = z.size();
        if n > MAX_ENTRY || (rel == "manifest.json" && n > MAX_HEADER) {
            return Err("扩展文件大小超限".into());
        }
        bytes = bytes
            .checked_add(n)
            .filter(|v| *v <= MAX_PACKAGE)
            .ok_or("扩展解包总量超限")?;
        let p = stage.path().join(z.enclosed_name().ok_or("ZIP 路径非法")?);
        if z.is_dir() {
            fs::create_dir_all(&p).map_err(err)?;
            continue;
        }
        fs::create_dir_all(p.parent().ok_or("路径非法")?).map_err(err)?;
        if io::copy(
            &mut (&mut z).take(n + 1),
            &mut fs::File::create_new(p).map_err(err)?,
        )
        .map_err(err)?
            != n
        {
            return Err("扩展 ZIP 成员长度不符".into());
        }
    }
    let manifest: Manifest = read_json(&stage.path().join("manifest.json"), MAX_HEADER)?;
    manifest.validate()?;
    if identity.is_some_and(|(id, version)| manifest.id != id || manifest.version != version) {
        return Err("扩展包内身份或版本与官方目录不符；未安装".into());
    }
    check_executable(&stage.path().join(&manifest.worker.entry))?;
    let row = Installed {
        manifest,
        digest: digest_dir(stage.path())?,
        enabled: false,
    };
    allow(&row)?; // Before publishing a staged version, even if its destination already exists.
    let dest = version_dir(root, &row);
    let parent = dest.parent().ok_or("扩展位置非法")?;
    crate::core::fs_walk::existing_library_path(parent).map_err(err)?;
    fs::create_dir_all(parent).map_err(err)?;
    check_library_ancestors(parent).map_err(err)?;
    if dest.exists() {
        verify(root, &row)?;
        return Ok((row, false));
    }
    fs::rename(stage.path(), &dest).map_err(err)?;
    Ok((row, true))
}
pub fn remove_version(root: &Path, row: &Installed) -> R<()> {
    let dir = version_dir(root, row);
    // All components derive from a validated manifest and known digest; never remove an external link.
    if dir.exists() {
        check_library_ancestors(&dir).map_err(err)?;
        if digest_dir(&dir)? != row.digest {
            return Err("安装目录已变更，已保留其内容".into());
        }
        fs::remove_dir_all(dir).map_err(err)?
    }
    Ok(())
}

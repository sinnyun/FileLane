//! Only GitHub release assets listed by the official API may enter this pipeline.
//! Downloading never executes an asset. A separate action verifies it again.
use super::*;
use github_release::safe_leaf;
use sha2::{Digest, Sha256};
use std::io::{Read, Write};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadedPackage {
    pub name: String,
    pub tag: String,
    pub size: u64,
    pub kind: AppInstallKind,
    pub path: String,
    pub digest: Option<String>,
    pub id: u64,
    pub sha256: String,
    pub repository: String,
}

fn no_link(p: &Path) -> Result<(), String> {
    let meta = p
        .symlink_metadata()
        .map_err(|e| format!("无法检查 {}：{e}", p.display()))?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Err("托管路径包含重解析点，未执行操作".into());
        }
    }
    if meta.file_type().is_symlink() {
        return Err("托管路径不允许符号链接".into());
    }
    Ok(())
}
fn child_dir(root: &Path, parts: &[&str], create: bool) -> Result<PathBuf, String> {
    if !root.is_absolute() || parts.iter().any(|v| !safe_leaf(v)) {
        return Err("无效的应用存储位置或文件名".into());
    }
    if create {
        fs::create_dir_all(root).map_err(|e| e.to_string())?
    }
    no_link(root)?;
    let mut p = root.to_owned();
    for part in parts {
        p.push(part);
        if create {
            match fs::create_dir(&p) {
                Ok(()) => (),
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => (),
                Err(e) => return Err(e.to_string()),
            }
        }
        no_link(&p)?;
        if !p.is_dir() {
            return Err("存储位置不是文件夹".into());
        }
    }
    Ok(p)
}
fn cache_file(
    root: &Path,
    spec: &ManagedAppSpec,
    p: &DownloadedPackage,
) -> Result<PathBuf, String> {
    if !matches!(&spec.source,AppDownloadSource::GithubRelease{owner,repo,..} if p.repository.eq_ignore_ascii_case(&format!("{owner}/{repo}")))
    {
        return Err("下载包不属于当前关联仓库".into());
    }
    if !safe_leaf(&p.name) {
        return Err("无效的发布包文件名".into());
    }
    let path = child_dir(root, &["_installers", &spec.id, &p.id.to_string()], false)?.join(&p.name);
    no_link(&path)?;
    if Path::new(&p.path) != path
        || !path.is_file()
        || fs::metadata(&path).map_err(|e| e.to_string())?.len() != p.size
    {
        return Err("下载包已移动或大小改变；请重新下载".into());
    }
    Ok(path)
}
pub(super) fn cached_path(spec: &ManagedAppSpec, p: &DownloadedPackage) -> Result<PathBuf, String> {
    cache_file(&managed_tools::read_apps_storage_dir()?, spec, p)
}
fn hash(path: &Path) -> Result<String, String> {
    let mut f = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut h = Sha256::new();
    let mut b = [0u8; 65536];
    loop {
        let n = f.read(&mut b).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        h.update(&b[..n]);
    }
    Ok(format!("{:x}", h.finalize()))
}
fn classify(spec: &ManagedAppSpec, n: &str) -> AppInstallKind {
    let n = n.to_ascii_lowercase();
    if n.ends_with(".zip") {
        AppInstallKind::PortableZip
    } else if n.ends_with(".msi") {
        AppInstallKind::InstallerMsi
    } else if spec.install_kind == AppInstallKind::PortableExe || n.contains("portable") {
        AppInstallKind::PortableExe
    } else {
        AppInstallKind::InstallerExe
    }
}
fn verify(
    path: &Path,
    kind: AppInstallKind,
    size: u64,
    digest: Option<&str>,
) -> Result<String, String> {
    if fs::metadata(path).map_err(|e| e.to_string())?.len() != size {
        return Err("下载不完整：实际长度与发布清单不一致".into());
    }
    let valid = match kind {
        AppInstallKind::InstallerMsi => managed_tools::is_valid_msi_file(path, MIN_MSI_BYTES),
        AppInstallKind::PortableZip => {
            zip::ZipArchive::new(fs::File::open(path).map_err(|e| e.to_string())?).is_ok()
        }
        AppInstallKind::PortableExe | AppInstallKind::InstallerExe => {
            use std::io::{Seek, SeekFrom};
            let mut f = fs::File::open(path).map_err(|e| e.to_string())?;
            let mut h = [0u8; 64];
            let mut sig = [0u8; 4];
            f.read_exact(&mut h).is_ok()
                && &h[..2] == b"MZ"
                && f.seek(SeekFrom::Start(
                    u32::from_le_bytes(h[60..64].try_into().unwrap()) as u64,
                ))
                .is_ok()
                && f.read_exact(&mut sig).is_ok()
                && &sig == b"PE\0\0"
        }
        _ => false,
    };
    if !valid {
        return Err("发布包格式与扩展名不符（可能收到网页而非安装文件）".into());
    }
    let actual = hash(path)?;
    if let Some(d) = digest
        && !d.eq_ignore_ascii_case(&format!("sha256:{actual}"))
    {
        return Err("GitHub 发布包摘要不匹配或不是支持的 SHA-256；已停止".into());
    }
    Ok(actual)
}
pub(super) fn clear_package(spec: &ManagedAppSpec, package: &DownloadedPackage) -> Result<(), String> {
    let path = cached_path(spec, package)?;
    verify(&path, package.kind, package.size, Some(&format!("sha256:{}", package.sha256)))?;
    fs::remove_file(path).map_err(|e| format!("清理安装包失败：{e}"))
}

fn mark_download(path: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        let mut ads = path.as_os_str().to_os_string();
        ads.push(":Zone.Identifier");
        fs::write(ads, b"[ZoneTransfer]\r\nZoneId=3\r\n")
            .map_err(|e| format!("无法保存 Windows 下载来源标记；请使用 NTFS 托管目录：{e}"))?;
    }
    #[cfg(not(windows))]
    let _ = path;
    Ok(())
}
async fn stream_verified(
    client: &reqwest::Client,
    url: &str,
    out: &mut fs::File,
    expected: u64,
    mut progress: impl FnMut(u64, u64),
) -> Result<u64, String> {
    let mut resp = client
        .get(url)
        .header("Accept", "application/octet-stream")
        .send()
        .await
        .map_err(|e| format!("下载连接失败：{e}"))?;
    if !resp.status().is_success() {
        return Err(format!("下载失败：HTTP {}", resp.status()));
    }
    if expected > 0 && resp.content_length().is_some_and(|s| s != expected) {
        return Err("服务器返回大小与 GitHub 发布清单不一致".into());
    }
    let expected = if expected > 0 {
        expected
    } else {
        resp.content_length().unwrap_or(0)
    };
    let mut received = 0;
    let mut last = std::time::Instant::now();
    while let Some(bytes) = resp.chunk().await.map_err(|e| format!("下载中断：{e}"))? {
        received += bytes.len() as u64;
        if (expected > 0 && received > expected) || received > 8 * 1024 * 1024 * 1024 {
            return Err("响应大于 GitHub 发布清单".into());
        }
        out.write_all(&bytes)
            .map_err(|e| format!("无法写入下载文件：{e}"))?;
        if last.elapsed() >= Duration::from_millis(180) || received == expected {
            progress(received, expected);
            last = std::time::Instant::now();
        }
    }
    if received == 0 || (expected > 0 && received != expected) {
        return Err("下载中断：未收到完整发布包".into());
    }
    out.sync_all().map_err(|e| e.to_string())?;
    Ok(received)
}
async fn download(
    events: &EventBus,
    spec: &ManagedAppSpec,
    tag: &str,
    id: u64,
    mirror: &str,
) -> Result<DownloadedPackage, String> {
    let AppDownloadSource::GithubRelease { owner, repo, .. } = &spec.source else {
        return Err("非 GitHub 来源".into());
    };
    let r = github_release::fetch(owner, repo, false, Some(tag)).await?;
    if r.tag_name != tag {
        return Err("版本标签与所选发布不一致，请重新选择".into());
    }
    let choice = github_release::selection(spec, &r)
        .assets
        .into_iter()
        .find(|a| a.id == id)
        .ok_or("发布包已变更或不兼容；请重新选择")?;
    let dir = child_dir(
        &managed_tools::read_apps_storage_dir()?,
        &["_installers", &spec.id, &id.to_string()],
        true,
    )?;
    let path = dir.join(&choice.name);
    let kind = classify(spec, &choice.name);
    let complete = |sha256: String, size: u64| DownloadedPackage {
        repository: format!("{owner}/{repo}"),
        name: choice.name.clone(),
        size,
        tag: r.tag_name.clone(),
        id,
        kind,
        digest: choice.digest.clone(),
        path: path.to_string_lossy().into_owned(),
        sha256,
    };
    if path.try_exists().map_err(|e| e.to_string())? {
        no_link(&path)?;
        let known = read_overrides_from(&managed_tools::read_tools_config())
            .get(&spec.id)
            .and_then(|o| o.downloaded.clone());
        let check = choice
            .digest
            .clone()
            .or_else(|| {
                known
                    .filter(|o| o.id == id && Path::new(&o.path) == path)
                    .map(|o| format!("sha256:{}", o.sha256))
            })
            .ok_or("同名文件已存在，但没有可信的校验记录；未覆盖，请改用空存储目录")?;
        let size = if choice.size > 0 {
            choice.size
        } else {
            fs::metadata(&path).map_err(|e| e.to_string())?.len()
        };
        return verify(&path, kind, size, Some(&check)).map(|h| complete(h, size));
    }
    let mut tmp = tempfile::NamedTempFile::new_in(&dir).map_err(|e| e.to_string())?;
    let official = |h: &str| {
        matches!(
            h,
            "api.github.com"
                | "github.com"
                | "release-assets.githubusercontent.com"
                | "objects.githubusercontent.com"
                | "github-releases.githubusercontent.com"
        )
    };
    let client = reqwest::Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::custom(move |a| {
            if a.previous().len() > 8 || !a.url().host_str().is_some_and(official) {
                a.error("非官方或过多重定向")
            } else {
                a.follow()
            }
        }))
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(90))
        .user_agent(managed_tools::TOOLS_USER_AGENT)
        .build()
        .map_err(|e| e.to_string())?;
    let mut urls = Vec::new();
    if let Some(api_id) = r
        .packages
        .iter()
        .find(|p| p.id == id)
        .and_then(|p| p.api_id)
    {
        urls.push(github_release::asset_url(owner, repo, api_id)?);
    }
    let browser = github_release::browser_url(owner, repo, tag, &choice.name)?;
    urls.push(browser.clone());
    // An optional explicit mirror is only used after GitHub itself fails, and
    // only when official metadata supplies the content digest.
    let mirror_url = (!mirror.is_empty() && choice.digest.is_some())
        .then(|| managed_tools::apply_mirror_prefix(&browser, mirror));
    if let Some(u) = &mirror_url {
        urls.push(u.clone());
    }
    let mut size = choice.size;
    let mut last_error = None;
    for u in urls {
        use std::io::{Seek, SeekFrom};
        tmp.as_file_mut().set_len(0).map_err(|e| e.to_string())?;
        tmp.as_file_mut()
            .seek(SeekFrom::Start(0))
            .map_err(|e| e.to_string())?;
        let mirror_client;
        let c = if mirror_url.as_deref() == Some(&u) {
            mirror_client = reqwest::Client::builder()
                .https_only(true)
                .user_agent(managed_tools::TOOLS_USER_AGENT)
                .connect_timeout(Duration::from_secs(20))
                .read_timeout(Duration::from_secs(90))
                .build()
                .map_err(|e| e.to_string())?;
            &mirror_client
        } else {
            &client
        };
        match stream_verified(c, &u, tmp.as_file_mut(), choice.size, |n, total| {
            emit_progress(
                events,
                &spec.id,
                if total > 0 {
                    format!(
                        "正在下载 {}：{}%（{n} / {total} 字节）",
                        choice.name,
                        n.saturating_mul(100) / total
                    )
                } else {
                    format!("正在下载 {}：{n} 字节", choice.name)
                },
            )
        })
        .await
        {
            Ok(actual) => {
                size = actual;
                last_error = None;
                break;
            }
            Err(e) => last_error = Some(e),
        }
    }
    if let Some(e) = last_error {
        return Err(e);
    }
    let sha = verify(tmp.path(), kind, size, choice.digest.as_deref())?;
    mark_download(tmp.path())?;
    tmp.persist_noclobber(&path)
        .map_err(|e| format!("不能保存发布包（不覆盖已有文件）：{e}"))?;
    Ok(complete(sha, size))
}

fn safe_extract(archive: &Path, dest: &Path) -> Result<(), String> {
    let mut zip = zip::ZipArchive::new(fs::File::open(archive).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    let mut total = 0u64;
    if zip.len() > 100_000 {
        return Err("压缩包文件过多".into());
    }
    for i in 0..zip.len() {
        let mut item = zip.by_index(i).map_err(|e| e.to_string())?;
        let name = item
            .name()
            .map_err(|e| e.to_string())?
            .into_owned()
            .replace('\\', "/");
        let parts: Vec<_> = name.trim_end_matches('/').split('/').collect();
        if parts.iter().any(|s| !safe_leaf(s)) || item.is_symlink() || item.encrypted() {
            return Err("ZIP 含有不支持的链接、加密文件或路径".into());
        }
        if item.is_dir() {
            child_dir(dest, &parts, true)?;
            continue;
        }
        let dir = child_dir(dest, &parts[..parts.len() - 1], true)?;
        let path = dir.join(parts.last().unwrap());
        let size = item.size();
        total = total.checked_add(size).ok_or("压缩包过大")?;
        if total > 8 * 1024 * 1024 * 1024 {
            return Err("便携包解压后超过 8 GiB 限额".into());
        }
        let mut out = fs::File::create_new(&path).map_err(|e| e.to_string())?;
        if std::io::copy(&mut (&mut item).take(size + 1), &mut out).map_err(|e| e.to_string())?
            != size
        {
            return Err("ZIP 条目大小不一致".into());
        }
        drop(out);
        if path
            .extension()
            .is_some_and(|s| s.eq_ignore_ascii_case("exe"))
        {
            mark_download(&path)?
        }
    }
    Ok(())
}
fn portable_root(spec: &ManagedAppSpec, create: bool) -> Result<PathBuf, String> {
    child_dir(
        &managed_tools::read_apps_storage_dir()?,
        &["_portable", &spec.id],
        create,
    )
}
fn owned_dir(spec: &ManagedAppSpec, ov: &AppInstallOverride) -> Result<PathBuf, String> {
    let p = Path::new(ov.portable_entry.as_deref().ok_or("没有托管便携包记录")?);
    let root = portable_root(spec, false)?;
    let rel = p.strip_prefix(&root).map_err(|_| "便携包不在托管目录")?;
    let mut iter = rel.iter();
    let package = iter.next().and_then(|s| s.to_str()).ok_or("无效便携目录")?;
    if !package.starts_with("release-") || !safe_leaf(package) || iter.clone().next().is_none() {
        return Err("无效便携包记录".into());
    }
    let dir = child_dir(&root, &[package], false)?;
    let marker = dir.join(".filelane-owner");
    no_link(&marker)?;
    if fs::read_to_string(marker).ok().as_deref() != Some(&spec.id) {
        return Err("便携目录归属未知，未操作".into());
    }
    let mut file = dir.clone();
    for part in iter {
        let p = part.to_str().filter(|s| safe_leaf(s)).ok_or("非法路径")?;
        file.push(p);
        no_link(&file)?;
    }
    Ok(dir)
}
pub(super) fn portable_entry(
    spec: &ManagedAppSpec,
    ov: Option<&AppInstallOverride>,
) -> Option<PathBuf> {
    let ov = ov?;
    owned_dir(spec, ov).ok()?;
    let p = PathBuf::from(ov.portable_entry.as_ref()?);
    is_valid_binary(&p).then_some(p)
}
pub(super) fn remove_owned_portable(
    spec: &ManagedAppSpec,
    ov: &AppInstallOverride,
) -> Result<(), String> {
    let dir = owned_dir(spec, ov)?;
    fs::remove_dir_all(dir).map_err(|e| e.to_string())?;
    if spec.integration_kind == AppIntegrationKind::TraceDraw {
        managed_tools::update_tools_config(|m| {
            if m.get(CONFIG_KEY_CUSTOM_TRACEDRAW).and_then(Value::as_str)
                == ov.portable_entry.as_deref()
            {
                m.remove(CONFIG_KEY_CUSTOM_TRACEDRAW);
            }
        })
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}
fn install(spec: &ManagedAppSpec, d: &DownloadedPackage) -> Result<String, String> {
    let path = cached_path(spec, d)?;
    verify(&path, d.kind, d.size, Some(&format!("sha256:{}", d.sha256)))?;
    if matches!(
        d.kind,
        AppInstallKind::InstallerMsi | AppInstallKind::InstallerExe
    ) {
        // Shell 'open' uses the registered Windows installer and its normal consent prompts.
        #[cfg(windows)]
        {
            use std::os::windows::ffi::OsStrExt;
            let wide: Vec<_> = path.as_os_str().encode_wide().chain(Some(0)).collect();
            let rc = unsafe {
                windows_sys::Win32::UI::Shell::ShellExecuteW(
                    std::ptr::null_mut(),
                    std::ptr::null(),
                    wide.as_ptr(),
                    std::ptr::null(),
                    std::ptr::null(),
                    1,
                )
            };
            if rc as isize <= 32 {
                return Err(format!("Windows 未打开安装向导（{}）", rc as isize));
            }
        }
        #[cfg(not(windows))]
        return Err("此安装包只支持 Windows".into());
        #[cfg(windows)]
        return Ok(
            "已打开 Windows 安装向导；这不表示安装已完成。完成后刷新检测，或关联实际安装的主程序。"
                .into(),
        );
    }
    let root = portable_root(spec, true)?;
    let stage = tempfile::Builder::new()
        .prefix("release-")
        .tempdir_in(&root)
        .map_err(|e| e.to_string())?;
    let exe = match d.kind {
        AppInstallKind::PortableZip => {
            safe_extract(&path, stage.path())?;
            let candidate = find_best_exe_in_dir(stage.path(), spec.executable_name.as_deref(), 0)
                .ok_or("便携包中未找到 Windows 主程序；下载文件仍保留")?;
            if spec.integration_kind == AppIntegrationKind::TraceDraw
                && !candidate
                    .file_name()
                    .is_some_and(|s| s.eq_ignore_ascii_case("tracedraw.exe"))
            {
                return Err("该 ZIP 未包含 tracedraw.exe".into());
            }
            candidate
        }
        AppInstallKind::PortableExe => {
            let p = stage.path().join(&d.name);
            fs::copy(&path, &p).map_err(|e| e.to_string())?;
            mark_download(&p)?;
            p
        }
        _ => return Err("该包不支持便携安装".into()),
    };
    let marker = stage.path().join(".filelane-owner");
    fs::File::create_new(&marker)
        .and_then(|mut f| f.write_all(spec.id.as_bytes()))
        .map_err(|e| e.to_string())?;
    let p = exe.to_string_lossy().to_string();
    let prev = read_overrides_from(&managed_tools::read_tools_config())
        .get(&spec.id)
        .and_then(|o| o.portable_entry.clone());
    update_override(&spec.id, |o| {
        o.portable_entry = Some(p.clone());
        o.installed_asset = Some(d.name.clone());
        o.installed_version = Some(normalize_version(&d.tag));
        o.installed_at = Some(now_unix_secs());
    })?;
    let _installed_dir = stage.keep();
    if spec.integration_kind == AppIntegrationKind::TraceDraw {
        managed_tools::update_tools_config(|m| {
            let setting = m.get(CONFIG_KEY_CUSTOM_TRACEDRAW).and_then(Value::as_str);
            if setting.is_none() || setting == prev.as_deref() {
                m.insert(CONFIG_KEY_CUSTOM_TRACEDRAW.into(), json!(p));
            }
        })
        .map_err(|e| e.to_string())?;
    }
    Ok(format!(
        "便携版已安装至 {}（未启动，未覆盖旧版）",
        exe.display()
    ))
}

pub(super) async fn handle(events: &EventBus, req: ManagedAppsRequest) -> Result<Value, String> {
    let id = req.app_id.as_deref().ok_or("缺少 appId")?;
    let config = managed_tools::read_tools_config();
    let spec = find_spec(&config, id)?;
    let AppDownloadSource::GithubRelease {
        owner,
        repo,
        release_tag,
        include_prerelease,
        ..
    } = &spec.source
    else {
        return Err("该来源不是 GitHub Release".into());
    };
    if req.action == "listReleaseAssets" {
        let r = github_release::fetch(
            owner,
            repo,
            *include_prerelease,
            req.release_tag
                .as_deref()
                .or(release_tag.as_deref())
                .filter(|t| !t.trim().is_empty()),
        )
        .await?;
        let selection = github_release::selection(&spec, &r);
        let map = HashMap::from([(id.to_owned(), Ok(r))]);
        let mut snap = tokio::task::spawn_blocking(move || build_snapshot(&map, None))
            .await
            .map_err(|e| e.to_string())?;
        snap.release_selection = Some(selection);
        return serde_json::to_value(snap).map_err(|e| e.to_string());
    }
    let _guard = APP_OP_LOCK
        .try_lock()
        .map_err(|_| "已有安装或下载任务，请稍候")?;
    let msg = match req.action.as_str() {
        "downloadReleaseAsset" => {
            let d = download(
                events,
                &spec,
                req.release_tag.as_deref().ok_or("须先选择版本")?,
                req.asset_id.ok_or("须选择实际的发布包")?,
                req.mirror_prefix.as_deref().unwrap_or(""),
            )
            .await?;
            update_override(id, |o| o.downloaded = Some(d.clone()))?;
            format!("已下载 {}，尚未运行；请确认后安装。", d.name)
        }
        "installDownloaded" | "revealDownload" => {
            let d = read_overrides_from(&config)
                .get(id)
                .and_then(|o| o.downloaded.clone())
                .ok_or("请先下载当前仓库的发布包")?;
            if req.action == "revealDownload" {
                transfer::reveal_path(&cached_path(&spec, &d)?)?;
                "已定位下载文件".into()
            } else {
                tokio::task::spawn_blocking(move || install(&spec, &d))
                    .await
                    .map_err(|e| e.to_string())??
            }
        }
        _ => return Err("不支持的软件管理操作".into()),
    };
    let snap = tokio::task::spawn_blocking(move || build_snapshot(&HashMap::new(), Some(msg)))
        .await
        .map_err(|e| e.to_string())?;
    serde_json::to_value(snap).map_err(|e| e.to_string())
}

pub(super) fn open_installed_apps() -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        let target: Vec<_> = std::ffi::OsStr::new("ms-settings:appsfeatures")
            .encode_wide()
            .chain(Some(0))
            .collect();
        let result = unsafe {
            windows_sys::Win32::UI::Shell::ShellExecuteW(
                std::ptr::null_mut(),
                std::ptr::null(),
                target.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1,
            )
        };
        if result as isize <= 32 {
            return Err("Windows 未能打开已安装应用设置".into());
        }
        Ok(())
    }
    #[cfg(not(windows))]
    Err("仅支持 Windows".into())
}

#[cfg(test)]
#[path = "github_package_tests.rs"]
mod tests;

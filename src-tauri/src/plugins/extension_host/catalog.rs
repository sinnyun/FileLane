//! The one built-in distribution channel. No remote code or URL comes from IPC.
//! Network and hashing run outside the host lifecycle mutex. Only successful,
//! validated catalogs replace the last good snapshot; checking never installs.
use super::package::{self, R, err};
use reqwest::{Client, Response, Url, redirect::Policy};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs,
    io::{Read, Write},
    path::Path,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::{
    io::{AsyncSeekExt, AsyncWriteExt},
    sync::{Mutex, Semaphore},
};

const REPO: &str = "https://github.com/sinnyun/FileLane-Extensions";
const RAW: &str = "https://raw.githubusercontent.com/sinnyun/FileLane-Extensions/main/catalog.json";
const MAX_CATALOG: u64 = 1 << 20;
const TTL_MS: u64 = 10 * 60_000;
const CACHE: &str = "github-catalog-v1.json";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Entry {
    pub id: String,
    pub name: String,
    pub version: String,
    pub platform: String,
    pub sha256: String,
    pub size_bytes: u64,
    pub tag: String,
    pub asset: String,
    url: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Index {
    schema_version: u32,
    extensions: Vec<Entry>,
}

fn check_index(index: &Index) -> R<()> {
    if index.schema_version != 1 || index.extensions.len() > 1024 {
        return Err("官方扩展目录版本不支持或条目过多".into());
    }
    let mut ids = HashSet::new();
    for e in &index.extensions {
        let slug = e
            .tag
            .strip_suffix(&format!("-v{}", e.version))
            .unwrap_or("");
        if !package::valid_id(&e.id)
            || !ids.insert(&e.id)
            || package::version(&e.version).is_none()
            || e.name.trim().is_empty()
            || e.name.len() > 256
            || e.name.chars().any(char::is_control)
            || e.platform != "windows-x86_64"
            || !(1..=package::MAX_PACKAGE).contains(&e.size_bytes)
            || e.sha256.len() != 64
            || !e
                .sha256
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            || slug.is_empty()
            || slug.len() > 128
            || !slug
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
            || e.asset != format!("{}-{}-{}.zip", e.id, e.version, e.platform)
            || e.url != format!("{REPO}/releases/download/{}/{}", e.tag, e.asset)
        {
            return Err("官方扩展目录中的标识、版本、下载位置或校验信息无效".into());
        }
    }
    Ok(())
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Cached {
    checked_at: u64,
    index: Index,
}

fn millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
impl Cached {
    fn load(root: &Path) -> Option<Self> {
        let path = root.join(CACHE);
        crate::core::fs_walk::check_library_ancestors(&path).ok()?;
        let mut bytes = vec![];
        fs::File::open(path)
            .ok()?
            .take(MAX_CATALOG * 2 + 1)
            .read_to_end(&mut bytes)
            .ok()?;
        if bytes.len() as u64 > MAX_CATALOG * 2 {
            return None;
        }
        let item: Self = serde_json::from_slice(&bytes).ok()?;
        check_index(&item.index).ok()?;
        (item.checked_at > 0 && item.checked_at <= millis()).then_some(item)
    }
    fn save(&self, root: &Path) -> R<()> {
        crate::core::fs_walk::check_library_ancestors(root).map_err(err)?;
        let mut f = tempfile::NamedTempFile::new_in(root).map_err(err)?;
        serde_json::to_writer(&mut f, self).map_err(err)?;
        f.flush().map_err(err)?;
        f.as_file().sync_all().map_err(err)?;
        f.persist(root.join(CACHE)).map_err(err)?;
        Ok(())
    }
    fn view(&self, warning: Option<String>) -> View {
        View {
            repository_url: REPO,
            checked_at: self.checked_at,
            stale: warning.is_some(),
            warning,
            extensions: self.index.extensions.clone(),
        }
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Query {
    #[serde(default)]
    pub force: bool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Selection {
    pub id: String,
    pub version: String,
    pub sha256: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct View {
    repository_url: &'static str,
    checked_at: u64,
    stale: bool,
    warning: Option<String>,
    extensions: Vec<Entry>,
}

fn cdn(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && matches!(
            url.host_str(),
            Some(
                "release-assets.githubusercontent.com"
                    | "objects.githubusercontent.com"
                    | "github-releases.githubusercontent.com"
            )
        )
}
fn client(assets: bool) -> R<Client> {
    Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(7))
        .read_timeout(Duration::from_secs(if assets { 25 } else { 8 }))
        .timeout(Duration::from_secs(if assets { 150 } else { 12 }))
        .redirect(Policy::custom(move |p| {
            if assets && p.previous().len() <= 3 && cdn(p.url()) {
                p.follow()
            } else {
                p.error("官方扩展地址重定向无效")
            }
        }))
        .user_agent("FileLane-extension-catalog/1")
        .build()
        .map_err(err)
}
fn net_error(e: reqwest::Error) -> String {
    format!("无法读取 GitHub 扩展仓库：{}", e.without_url())
}
fn bounded(response: Response, limit: u64) -> R<Response> {
    if response.status() != reqwest::StatusCode::OK {
        return Err(format!(
            "GitHub 扩展请求返回 {}",
            response.status().as_u16()
        ));
    }
    if response.content_length().is_some_and(|n| n > limit) {
        return Err("GitHub 返回的数据长度超限".into());
    }
    Ok(response)
}
async fn fetch_index(response: Response) -> R<Index> {
    let mut response = bounded(response, MAX_CATALOG)?;
    let mut data = vec![];
    while let Some(chunk) = response.chunk().await.map_err(net_error)? {
        if data.len() + chunk.len() > MAX_CATALOG as usize {
            return Err("官方目录过大".into());
        }
        data.extend_from_slice(&chunk);
    }
    let index: Index =
        serde_json::from_slice(&data).map_err(|_| "官方扩展目录 JSON 不完整或格式不兼容")?;
    check_index(&index)?;
    Ok(index)
}
async fn new_index() -> R<Index> {
    let r = client(false)?
        .get(RAW)
        .header(reqwest::header::CACHE_CONTROL, "no-cache")
        .send()
        .await
        .map_err(net_error)?;
    fetch_index(r).await
}

#[derive(Default)]
struct Memory {
    cache: Option<Cached>,
    last_failure: Option<String>,
    loaded: bool,
}
pub(super) struct Store {
    memory: Mutex<Memory>,
    pub downloads: Semaphore,
}
impl Store {
    pub fn new() -> Self {
        Self {
            memory: Mutex::new(Memory::default()),
            downloads: Semaphore::new(1),
        }
    }
    pub async fn query(&self, root: &Path, force: bool) -> R<View> {
        self.resolve(root, force, new_index).await
    }
    async fn resolve<F: Future<Output = R<Index>>>(
        &self,
        root: &Path,
        force: bool,
        fetch: impl FnOnce() -> F,
    ) -> R<View> {
        let mut h = self.memory.lock().await;
        if !h.loaded {
            h.cache = Cached::load(root);
            h.loaded = true;
        }
        if !force
            && h.last_failure.is_none()
            && let Some(c) = &h.cache
            && millis()
                .checked_sub(c.checked_at)
                .is_some_and(|age| age < TTL_MS)
        {
            return Ok(c.view(None));
        }
        let result = fetch().await.and_then(|index| {
            check_index(&index)?;
            if let Some(old) = &h.cache {
                for e in &index.extensions {
                    if let Some(previous) = old.index.extensions.iter().find(|p| p.id == e.id)
                        && (package::version(&e.version) < package::version(&previous.version)
                            || (e.version == previous.version && e.sha256 != previous.sha256))
                    {
                        return Err("官方目录出现版本回退或同版本校验值改变，已保留上次目录".into());
                    }
                }
            }
            let c = Cached {
                checked_at: millis(),
                index,
            };
            c.save(root)?;
            Ok(c)
        });
        match result {
            Ok(c) => {
                let view = c.view(None);
                h.cache = Some(c);
                h.last_failure = None;
                Ok(view)
            }
            Err(e) => {
                h.last_failure = Some(e.clone());
                h.cache.as_ref().map(|c| c.view(Some(e.clone()))).ok_or(e)
            }
        }
    }
    pub async fn current_selection(&self, root: &Path, req: &Selection) -> R<Entry> {
        let view = self.query(root, true).await?;
        if view.stale {
            return Err("未能核对最新官方目录；未更改已安装扩展".into());
        }
        view.extensions
            .into_iter()
            .find(|e| e.id == req.id && e.version == req.version && e.sha256 == req.sha256)
            .ok_or_else(|| "所选扩展已从官方目录更新或移除；请刷新后再安装".into())
    }
}
pub(super) async fn download(root: &Path, e: &Entry) -> R<fs::File> {
    let r = client(true)?.get(&e.url).send().await.map_err(net_error)?;
    verified_file(root, e, r).await
}
async fn verified_file(root: &Path, e: &Entry, r: Response) -> R<fs::File> {
    let mut r = bounded(r, e.size_bytes)?;
    if r.content_length().is_some_and(|n| n != e.size_bytes) {
        return Err("下载包长度与目录不符".into());
    }
    crate::core::fs_walk::check_library_ancestors(root).map_err(err)?;
    // Unnamed private file cleaned up even if IPC is cancelled. Same open handle for unzip.
    let mut f = tokio::fs::File::from_std(tempfile::tempfile_in(root).map_err(err)?);
    let mut size = 0u64;
    let mut sha = Sha256::new();
    while let Some(chunk) = r.chunk().await.map_err(net_error)? {
        size += chunk.len() as u64;
        if size > e.size_bytes {
            return Err("下载包超出官方目录声明的大小".into());
        }
        sha.update(&chunk);
        f.write_all(&chunk).await.map_err(err)?;
    }
    if size != e.size_bytes || format!("{:x}", sha.finalize()) != e.sha256 {
        return Err("下载包损坏或已更改，未通过大小和 SHA-256 核验；未安装".into());
    }
    f.flush().await.map_err(err)?;
    f.rewind().await.map_err(err)?;
    Ok(f.into_std().await)
}

#[cfg(test)]
#[path = "catalog_tests.rs"]
mod tests;

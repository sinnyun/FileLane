use super::*;
use percent_encoding::percent_decode_str;

#[derive(Clone, Debug)]
pub(super) struct ReleaseAsset {
    pub id: u64,
    pub name: String,
    pub size: u64,
    pub digest: Option<String>,
    pub api_id: Option<u64>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseSelection {
    pub app_id: String,
    pub tag: String,
    pub assets: Vec<AssetChoice>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct AssetChoice {
    pub id: u64,
    pub name: String,
    pub size: u64,
    pub digest: Option<String>,
    pub recommended: bool,
}

pub(super) fn import_id(
    owner: &str,
    repo: &str,
    entries: &[ManagedAppSpec],
) -> Result<String, String> {
    if let Some(prev)=entries.iter().find(|s| matches!(&s.source,AppDownloadSource::GithubRelease{owner:o,repo:r,..} if o.eq_ignore_ascii_case(owner)&&r.eq_ignore_ascii_case(repo))) {
        return Err(format!("该仓库已在软件列表：{}；请在现有条目选择发布包",prev.name))
    }
    let base = slugify_id(&format!("{owner}-{repo}"));
    Ok((0..)
        .map(|i| {
            if i == 0 {
                base.clone()
            } else {
                format!("{base}-{i}")
            }
        })
        .find(|id| !entries.iter().any(|s| s.id == *id))
        .unwrap())
}

pub(super) fn tag_from_url(input: &str) -> Result<Option<String>, String> {
    let raw = input
        .split(['?', '#'])
        .next()
        .unwrap_or(input)
        .trim_end_matches('/');
    let tail = if let Some((_, tail)) = raw.split_once("/releases/tag/") {
        Some(tail)
    } else if let Some((_, tail)) = raw.split_once("/releases/download/") {
        tail.split_once('/').map(|a| a.0)
    } else {
        None
    };
    tail.map(|s| {
        percent_decode_str(s)
            .decode_utf8()
            .map_err(|_| "Release 标签编码无效".to_string())
            .and_then(|s| checked_tag(&s).map(str::to_owned))
    })
    .transpose()
}
fn checked_tag(tag: &str) -> Result<&str, String> {
    if tag.trim().is_empty()
        || tag.len() > 256
        || tag.chars().any(char::is_control)
        || tag.split('/').any(|s| matches!(s, "" | "." | ".."))
    {
        Err("Release 标签无效".into())
    } else {
        Ok(tag)
    }
}

pub(super) fn safe_leaf(s: &str) -> bool {
    if s.is_empty()
        || s.len() > 240
        || s.ends_with([' ', '.'])
        || s.chars()
            .any(|c| c.is_control() || r#"<>:"/\|?*"#.contains(c))
    {
        return false;
    }
    let base = s
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    !matches!(
        base.as_str(),
        "" | "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) && !["COM", "LPT"].iter().any(|p| {
        base.strip_prefix(p).is_some_and(|r| {
            matches!(
                r,
                "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
    })
}
pub(super) fn score(name: &str, patterns: &[String], arch: &str) -> Option<i32> {
    let n = name.to_lowercase();
    if !safe_leaf(name) || ![".zip", ".msi", ".exe"].iter().any(|s| n.ends_with(s)) {
        return None;
    }
    let tokens: Vec<_> = n.split(|c: char| !c.is_ascii_alphanumeric()).collect();
    let has = |values: &[&str]| values.iter().any(|w| tokens.contains(w));
    if has(&[
        "darwin", "osx", "mac", "macos", "linux", "ubuntu", "android", "ios", "freebsd", "symbols",
        "pdb", "debug", "source", "sources", "src", "checksum", "sdk",
    ]) {
        return None;
    }
    let arm64 = has(&["arm64", "aarch64", "woa64"]);
    let x64 = has(&["x64", "amd64", "win64"]) || n.contains("x86_64") || n.contains("x86-64");
    let x86 = !x64 && has(&["x86", "i386", "i686", "ia32", "win32"]);
    if (arm64 && arch != "aarch64") || (x64 && arch == "x86") || has(&["armv7", "armhf", "wasm32"])
    {
        return None;
    }
    let native = matches!(
        (arch, arm64, x64, x86),
        ("aarch64", true, _, _) | ("x86_64", _, true, _) | ("x86", _, _, true)
    );
    Some(
        if native {
            300
        } else if arm64 || x86 || x64 {
            30
        } else {
            50
        } + if n.contains("win") { 35 } else { 0 }
            + if n.ends_with(".zip") { 12 } else { 5 }
            + patterns
                .iter()
                .position(|p| wildcard_match(p, name))
                .map(|i| 1000 - (i.min(99) as i32))
                .unwrap_or(0),
    )
}
fn supports(spec: &ManagedAppSpec, a: &ReleaseAsset) -> bool {
    let n = a.name.to_lowercase();
    score(&n, &[], std::env::consts::ARCH).is_some()
        && match spec.integration_kind {
            AppIntegrationKind::TraceDraw => n.ends_with(".zip"),
            AppIntegrationKind::WinFsp => n.ends_with(".msi"),
            _ => true,
        }
}
pub(super) fn selection(spec: &ManagedAppSpec, r: &ReleaseInfo) -> ReleaseSelection {
    let patterns = match &spec.source {
        AppDownloadSource::GithubRelease { asset_patterns, .. } => asset_patterns.as_slice(),
        _ => &[],
    };
    let mut choices: Vec<_> = r.packages.iter().filter(|a| supports(spec, a)).collect();
    choices.sort_by(|a, b| {
        score(&b.name, patterns, std::env::consts::ARCH)
            .cmp(&score(&a.name, patterns, std::env::consts::ARCH))
            .then(a.name.cmp(&b.name))
    });
    ReleaseSelection {
        app_id: spec.id.clone(),
        tag: r.tag_name.clone(),
        assets: choices
            .into_iter()
            .enumerate()
            .map(|(i, a)| AssetChoice {
                id: a.id,
                name: a.name.clone(),
                size: a.size,
                digest: a.digest.clone(),
                recommended: i == 0,
            })
            .collect(),
    }
}
fn package(a: &Value) -> Option<ReleaseAsset> {
    let id = a["id"].as_u64()?;
    let name = a["name"].as_str()?;
    if id == 0 || a["state"].as_str() != Some("uploaded") || !safe_leaf(name) {
        return None;
    }
    Some(ReleaseAsset {
        id,
        api_id: Some(id),
        name: name.to_string(),
        size: a["size"].as_u64()?,
        digest: a["digest"].as_str().map(str::to_string),
    })
}
fn api(owner: &str, repo: &str) -> Result<reqwest::Url, String> {
    if parse_github_url(&format!("{owner}/{repo}")).as_ref()
        != Some(&(owner.to_owned(), repo.to_owned()))
    {
        return Err("GitHub 仓库名称无效".into());
    }
    reqwest::Url::parse(&format!(
        "https://api.github.com/repos/{owner}/{repo}/releases"
    ))
    .map_err(|e| e.to_string())
}
pub(super) fn asset_url(owner: &str, repo: &str, id: u64) -> Result<String, String> {
    Ok(format!("{}/assets/{id}", api(owner, repo)?))
}
pub(super) async fn fetch(
    owner: &str,
    repo: &str,
    pre: bool,
    tag: Option<&str>,
) -> Result<ReleaseInfo, String> {
    match fetch_api(owner, repo, pre, tag).await {
        Err(e) if e.starts_with("GitHub 已限制匿名") && (!pre || tag.is_some()) => {
            super::github_web::fetch(owner, repo, tag)
                .await
                .map_err(|w| format!("{e}；公开 Releases 页也未能解析：{w}"))
        }
        other => other,
    }
}
async fn fetch_api(
    owner: &str,
    repo: &str,
    pre: bool,
    tag: Option<&str>,
) -> Result<ReleaseInfo, String> {
    let base = api(owner, repo)?;
    let mut url = base.clone();
    if let Some(t) = tag {
        url.path_segments_mut()
            .unwrap()
            .push("tags")
            .push(checked_tag(t)?);
    } else if pre {
        url.query_pairs_mut().append_pair("per_page", "100");
    } else {
        url.path_segments_mut().unwrap().push("latest");
    }
    let client = reqwest::Client::builder()
        .https_only(true)
        .user_agent(managed_tools::TOOLS_USER_AGENT)
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;
    let read = |url: reqwest::Url| {
        let rq = client
            .get(url)
            .header("Accept", "application/vnd.github+json");
        async move {
            let res = rq
                .send()
                .await
                .map_err(|e| format!("无法连接 GitHub Releases：{e}"))?;
            let status = res.status().as_u16();
            if status == 404 {
                return Err("无正式发布，或此仓库/指定标签不存在、不是公开仓库。".to_string());
            }
            if status == 429
                || (status == 403
                    && res
                        .headers()
                        .get("x-ratelimit-remaining")
                        .is_some_and(|v| v == "0"))
            {
                return Err(format!("GitHub 已限制匿名请求频率（HTTP {status}）"));
            }
            if status == 403 {
                return Err(format!(
                    "GitHub 拒绝请求（HTTP {status}）：请检查访问权限或稍后重试；不是没有 Release。"
                ));
            }
            if !res.status().is_success() {
                return Err(format!("GitHub Releases 请求失败：HTTP {status}"));
            }
            res.json::<Value>()
                .await
                .map_err(|e| format!("GitHub Release 元数据格式无效：{e}"))
        }
    };
    let json = read(url).await?;
    let data = if json.is_array() {
        json.as_array()
            .and_then(|rows| rows.iter().find(|r| r["draft"].as_bool() == Some(false)))
            .ok_or("无正式发布，请检查仓库 Releases 页面。")?
    } else {
        &json
    };
    if data["draft"].as_bool() == Some(true) {
        return Err("不能下载未发布的草稿".into());
    }
    let release_id = data["id"].as_u64().ok_or("无效的 GitHub release ID")?;
    let tag_name = data["tag_name"]
        .as_str()
        .ok_or("无效的 GitHub release 标签")?
        .to_owned();
    let inline = data["assets"]
        .as_array()
        .ok_or("没有返回 GitHub assets 清单")?;
    let mut packages: Vec<_> = inline.iter().filter_map(package).collect();
    if inline.len() >= 30 {
        packages.clear();
        for page in 1..=100 {
            let u = reqwest::Url::parse(&format!(
                "{base}/{release_id}/assets?per_page=100&page={page}"
            ))
            .map_err(|e| e.to_string())?;
            let body = read(u).await?;
            let rows = body.as_array().ok_or("GitHub assets 分页无效")?;
            packages.extend(rows.iter().filter_map(package));
            if rows.len() < 100 {
                break;
            }
            if page == 100 {
                return Err("发布包列表过大，请从 GitHub 仓库查看".into());
            }
        }
    }
    for p in &mut packages {
        p.id = choice_id(&tag_name, &p.name)
    }
    let assets = packages
        .iter()
        .map(|a| Ok((a.name.clone(), asset_url(owner, repo, a.api_id.unwrap())?)))
        .collect::<Result<Vec<_>, String>>()?;
    Ok(ReleaseInfo {
        tag_name,
        html_url: data["html_url"].as_str().map(str::to_owned),
        assets,
        packages,
    })
}

pub(super) fn choice_id(tag: &str, name: &str) -> u64 {
    use sha2::{Digest, Sha256};
    let mut h = Sha256::new();
    h.update(tag.as_bytes());
    h.update([0u8]);
    h.update(name.as_bytes());
    let hash = h.finalize();
    let mut key = [0u8; 8];
    key[2..].copy_from_slice(&hash[..6]);
    u64::from_be_bytes(key)
}
pub(super) fn browser_url(
    owner: &str,
    repo: &str,
    tag: &str,
    name: &str,
) -> Result<String, String> {
    api(owner, repo)?;
    checked_tag(tag)?;
    if !safe_leaf(name) {
        return Err("无效的发布文件名".into());
    }
    let mut url = reqwest::Url::parse("https://github.com").unwrap();
    url.path_segments_mut()
        .unwrap()
        .extend([owner, repo, "releases", "download", tag, name]);
    Ok(url.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn wrong_os_or_arch_never_wins_pattern() {
        assert_eq!(
            score("Tool-linux-x64.zip", &["*.zip".into()], "x86_64"),
            None
        );
        assert_eq!(
            score("Tool-windows-arm64.zip", &["*.zip".into()], "x86_64"),
            None
        );
        assert!(
            score("Tool-windows-arm64.zip", &[], "aarch64")
                > score("Tool-windows-x64.zip", &[], "aarch64")
        );
        assert!(
            score("Tool-windows-x64.msi", &[], "x86_64")
                > score("Tool-windows-ia32.msi", &[], "x86_64")
        );
    }
    #[test]
    fn pinned_tags_and_repo_ids() {
        assert_eq!(
            tag_from_url("https://github.com/a/b/releases/tag/win%2F2.0?x")
                .unwrap()
                .as_deref(),
            Some("win/2.0")
        );
        assert_eq!(tag_from_url("a/b").unwrap(), None);
        assert!(tag_from_url("a/b/releases/tag/..").is_err());
        let base = import_id("alice", "app", &[]).unwrap();
        assert_ne!(base, import_id("bob", "app", &[]).unwrap());
        let mut entry = builtin_catalog().pop().unwrap();
        entry.id = base.clone();
        assert_ne!(base, import_id("alice", "app", &[entry]).unwrap());
    }
}

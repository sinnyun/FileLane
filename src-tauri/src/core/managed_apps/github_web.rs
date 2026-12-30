//! Official public release page fallback only for GitHub's anonymous rate limit.
//! Never consume links from issue descriptions or user-provided HTML.
use super::*;
use percent_encoding::percent_decode_str;

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::custom(|a| {
            if a.url().host_str() != Some("github.com") || a.previous().len() > 6 {
                a.error("发布页跳转到非 GitHub 地址")
            } else {
                a.follow()
            }
        }))
        .user_agent(managed_tools::TOOLS_USER_AGENT)
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())
}
fn web(owner: &str, repo: &str, parts: &[&str]) -> Result<reqwest::Url, String> {
    github_release::asset_url(owner, repo, 1)?;
    let mut u = reqwest::Url::parse("https://github.com").unwrap();
    u.path_segments_mut()
        .unwrap()
        .extend([owner, repo, "releases"])
        .extend(parts.iter().copied());
    Ok(u)
}
pub(super) async fn fetch(
    owner: &str,
    repo: &str,
    tag: Option<&str>,
) -> Result<ReleaseInfo, String> {
    let c = client()?;
    let tag = if let Some(s) = tag {
        s.to_string()
    } else {
        let r = c
            .get(web(owner, repo, &["latest"])?)
            .send()
            .await
            .map_err(|e| e.to_string())?
            .error_for_status()
            .map_err(|e| e.to_string())?;
        let u = r.url();
        let path = u.path();
        let prefix = format!("/{owner}/{repo}/releases/tag/");
        if !path
            .to_ascii_lowercase()
            .starts_with(&prefix.to_ascii_lowercase())
        {
            return Err("没有公开的正式 Release".into());
        }
        percent_decode_str(&path[prefix.len()..])
            .decode_utf8()
            .map_err(|_| "无效的版本标签")?
            .into_owned()
    };
    let mut r = c
        .get(web(owner, repo, &["expanded_assets", &tag])?)
        .send()
        .await
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| e.to_string())?;
    let mut buf = Vec::new();
    while let Some(part) = r.chunk().await.map_err(|e| e.to_string())? {
        if buf.len() + part.len() > 16 * 1024 * 1024 {
            return Err("公开发布页过大".into());
        }
        buf.extend_from_slice(&part);
    }
    let html = std::str::from_utf8(&buf).map_err(|_| "发布页不是 UTF-8 文本")?;
    let packages = parse(owner, repo, &tag, html)?;
    let assets = packages
        .iter()
        .map(|a| {
            Ok((
                a.name.clone(),
                github_release::browser_url(owner, repo, &tag, &a.name)?,
            ))
        })
        .collect::<Result<Vec<_>, String>>()?;
    Ok(ReleaseInfo {
        html_url: Some(web(owner, repo, &["tag", &tag])?.to_string()),
        tag_name: tag,
        packages,
        assets,
    })
}
fn parse(owner: &str, repo: &str, tag: &str, html: &str) -> Result<Vec<ReleaseAsset>, String> {
    let base = format!("/{owner}/{repo}/releases/download/");
    let mut out = Vec::new();
    // Expanded assets is a GitHub-rendered list (not the release body). Constrain
    // anchors to this owner, repository and exact tag, and take only a safe leaf.
    for row in html.split("<li").skip(1) {
        let row = row.split("</li>").next().unwrap_or("");
        let mut matches = row
            .split("href=\"")
            .skip(1)
            .filter_map(|r| r.split('"').next())
            .filter(|v| {
                v.to_ascii_lowercase()
                    .starts_with(&base.to_ascii_lowercase())
            });
        let Some(href) = matches.next() else { continue };
        if matches.next().is_some() {
            return Err("发布包条目含有歧义链接".into());
        }
        let (raw_tag, raw_name) = href[base.len()..]
            .rsplit_once('/')
            .ok_or("不合法的发布包链接")?;
        if percent_decode_str(raw_tag).decode_utf8().ok().as_deref() != Some(tag) {
            continue;
        }
        let name = percent_decode_str(raw_name)
            .decode_utf8()
            .map_err(|_| "无效文件名")?
            .replace("&amp;", "&");
        if !github_release::safe_leaf(&name) {
            continue;
        }
        let digest = row
            .split("value=\"sha256:")
            .nth(1)
            .and_then(|r| r.split('"').next())
            .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
            .map(|s| format!("sha256:{s}"));
        let id = github_release::choice_id(tag, &name);
        if out.iter().any(|a: &ReleaseAsset| a.id == id) {
            return Err("发布包列表含有重复标识".into());
        }
        out.push(ReleaseAsset {
            id,
            api_id: None,
            name,
            size: 0,
            digest,
        })
    }
    if out.is_empty() && !html.contains("/archive/refs/tags/") {
        return Err("无法识别公开发布附件列表；请稍后再试".into());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn accepts_only_this_release_and_binds_digest_per_row() {
        let hash = "a".repeat(64);
        let html = format!(
            r#"<ul><li><a href="/A/B/releases/download/v1/tool-x64.exe">A</a><clipboard-copy value="sha256:{hash}"></clipboard-copy></li><li><a href="/other/B/releases/download/v1/bad.exe"></a></li><li><a href="/A/B/releases/download/v2/wrong.exe"></a></li><li><a href="/A/B/releases/download/v1/readme.txt"></a></li></ul>"#
        );
        let rows = parse("a", "b", "v1", &html).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].name, "tool-x64.exe");
        assert_eq!(
            rows[0].digest.as_deref(),
            Some(format!("sha256:{hash}").as_str())
        );
        assert!(rows[1].digest.is_none());
        assert_eq!(rows[0].id, github_release::choice_id("v1", "tool-x64.exe"));
    }
}

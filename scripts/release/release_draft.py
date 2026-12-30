"""Authenticated GitHub REST operations addressed by immutable release/asset IDs."""
from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import time
from urllib.parse import quote

from release_common import ReleaseError, gh, json_gh


def object_id(row):
    ident = row.get("id")
    if type(ident) is not int or ident <= 0:
        raise ReleaseError("GitHub 未返回有效的数字 ID，停止发布")
    return ident


def checked(row, tag, ident, draft):
    if (object_id(row) != ident or row.get("tag_name") != tag
            or row.get("draft") is not draft or row.get("prerelease") is not False):
        raise ReleaseError(f"Release {ident} 身份、标签或草稿状态异常，停止发布")
    return row


def create(root, repo, tag, version, sha):
    # Consume the create response itself. An unpublished draft is not
    # guaranteed to appear in get-by-tag/list even for the creating token.
    row = json_gh(root, "api", "-X", "POST", f"repos/{repo}/releases",
                  "-f", "tag_name=" + tag, "-f", "target_commitish=" + sha,
                  "-f", f"name=FileLane {version}", "-F", "draft=true",
                  "-F", "generate_release_notes=true")
    return checked(row, tag, object_id(row), True)


def read(root, repo, ident, tag, expected=None):
    # Retry reads only. Never repeat create, upload or publish on a transport error.
    for attempt in range(6):
        reply = gh(root, "api", f"repos/{repo}/releases/{ident}",
                   "-H", "Cache-Control: no-cache", raw=True, allowed=(0, 1))
        if reply.returncode == 0:
            row = checked(json.loads(reply.stdout), tag, ident, True)
            if expected is None:
                return row
            assets = index_assets(row, set(expected))
            for name, asset in assets.items():
                if object_id(asset) != object_id(expected[name]):
                    raise ReleaseError(f"已上传资产 {name} 的 ID 改变，停止公开")
            if assets.keys() == expected.keys():
                return row
        elif "HTTP 404" not in reply.stderr:
            raise ReleaseError(f"读取 Release {ident} 失败：{reply.stderr.strip()}")
        if attempt < 5:
            time.sleep(2 ** min(attempt, 3))
    raise ReleaseError(f"Release {ident} 草稿或资产暂不可见；保留现状，不会重复创建或覆盖")


def index_assets(row, allowed):
    records = row.get("assets")
    if not isinstance(records, list):
        raise ReleaseError("GitHub 未返回可验证的资产列表")
    result = {}
    seen_ids = set()
    for a in records:
        name, ident = a.get("name"), object_id(a)
        if name not in allowed or name in result or ident in seen_ids:
            raise ReleaseError("同名草稿含未知或重复的资源，停止发布")
        if a.get("state") != "uploaded" or not isinstance(a.get("size"), int) or a["size"] < 1:
            raise ReleaseError(f"资源 {name} 未完整上传，拒绝覆盖")
        result[name] = a
        seen_ids.add(ident)
    return result


def upload(root, repo, ident, draft, path):
    endpoint = f"https://uploads.github.com/repos/{repo}/releases/{ident}/assets"
    if draft.get("upload_url") != endpoint + "{?name,label}":
        raise ReleaseError("GitHub 返回的上传地址与仓库/草稿不匹配")
    size = path.stat().st_size
    row = json_gh(root, "api", "-X", "POST", endpoint + "?name=" + quote(path.name, safe=""),
                  "-H", "Content-Type: application/octet-stream", "-H", f"Content-Length: {size}",
                  "--input", str(path))
    object_id(row)
    if (row.get("name"), row.get("size"), row.get("state")) != (path.name, size, "uploaded"):
        raise ReleaseError(f"GitHub 未确认 {path.name} 完整上传")
    return row


def download(root, repo, asset, destination):
    # Keep response bytes out of the text-mode gh() helper, particularly on
    # Windows. gh follows the asset redirect without forwarding authentication.
    ident = object_id(asset)
    with Path(destination).open("xb") as out:
        result = subprocess.run(["gh", "api", f"repos/{repo}/releases/assets/{ident}",
                                 "-H", "Accept: application/octet-stream"], cwd=root,
                                stdout=out, stderr=subprocess.PIPE,
                                env=dict(os.environ, GH_PROMPT_DISABLED="1", GH_PAGER="cat"))
    if result.returncode or Path(destination).stat().st_size != asset["size"]:
        detail = result.stderr.decode("utf-8", errors="replace").strip()
        raise ReleaseError(f"下载资产 {ident} 失败或大小不一致：{detail}")


def publish(root, repo, ident, tag):
    row = json_gh(root, "api", "-X", "PATCH", f"repos/{repo}/releases/{ident}",
                  "-F", "draft=false", "-f", "make_latest=true")
    return checked(row, tag, ident, False)

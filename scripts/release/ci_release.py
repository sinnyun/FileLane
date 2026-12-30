"""GitHub Actions release finalizer: verify and publish only the checked-out tag."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
import time

import release_draft as drafts

from release_common import (ReleaseError, asset_names, coherent_version, gh, git, release_info,
                            repo_name, remote_refs, tag_sha, verify_bundle)

ROOT = Path(__file__).resolve().parents[2]


def ci_identity(root, publish):
    version = coherent_version(root)
    tag = f"v{version}"
    sha = os.environ.get("GITHUB_SHA", "")
    if sha != git(root, "rev-parse", "HEAD"):
        raise ReleaseError("实际 checkout 与 GitHub 构建 SHA 不一致")
    repo = repo_name("https://github.com/" + os.environ.get("GITHUB_REPOSITORY", ""))
    ref = os.environ.get("GITHUB_REF", "")
    if (publish or ref.startswith("refs/tags/")) and ref != f"refs/tags/{tag}":
        raise ReleaseError("正式发布必须以与五处根版本一致的 vX.Y.Z 标签触发，不能由 main 发布或重用旧标签")
    if publish and tag_sha(remote_refs(root), tag) != sha:
        raise ReleaseError("远端已有标签与当前 checkout 不一致")
    print(f"{'Publish' if publish else 'Build only'} {tag} on {sha}")
    return repo, version, tag, sha


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").digest()


def final_release(root, repo, tag, expected, draft_assets=None, release_id=None):
    # A by-tag public read can lag behind a successful PATCH by release ID.
    for attempt in range(6):
        final = release_info(root, repo, tag)
        if final:
            if final.get("tag_name") != tag or (release_id and drafts.object_id(final) != release_id):
                raise ReleaseError("正式 Release 身份与已验证草稿不符")
            if final.get("draft") is False and not final.get("prerelease"):
                break
        if attempt < 5:
            time.sleep(3)
    else:
        raise ReleaseError("GitHub 尚未确认正式 Release；不会重复创建或公开")
    assets = final.get("assets", [])
    if {a["name"] for a in assets} != expected or any(a["state"] != "uploaded" or not a["size"] for a in assets):
        raise ReleaseError("正式 Release 资产不完整")
    if draft_assets is not None:
        identity = lambda records: {a["name"]: (a["id"], a["size"], a.get("digest")) for a in records}
        if identity(assets) != identity(draft_assets):
            raise ReleaseError("正式 Release 资产不再匹配已验收的草稿")
    # GitHub can update the latest pointer eventually; never declare success
    # before the public updater endpoint points to this exact version.
    for attempt in range(6):
        latest = gh(root, "api", f"repos/{repo}/releases/latest", raw=True, allowed=(0, 1))
        if latest.returncode == 0 and json.loads(latest.stdout).get("tag_name") == tag:
            return final
        if latest.returncode and "HTTP 404" not in latest.stderr:
            raise ReleaseError("无法核对正式 latest 版本")
        if attempt < 5:
            time.sleep(3)
    raise ReleaseError("GitHub Releases/latest 还未指向本次正式版本")


def staged_publish(root, repo, tag, version, sha, directory):
    expected = set(asset_names(version))
    existing = release_info(root, repo, tag)
    if existing and not existing.get("draft"):
        if existing.get("prerelease") or {a["name"] for a in existing.get("assets", [])} != expected:
            raise ReleaseError("同名发布已存在但资产不完整，不能覆盖")
        # An already-published release is immutable to this script; verify a
        # prior successful build rather than replace it with nonidentical bytes.
        with tempfile.TemporaryDirectory(prefix="filelane-already-published-") as temp:
            gh(root, "release", "download", tag, "--repo", repo, "--dir", temp)
            verify_bundle(root, Path(temp), version, repo)
        final = final_release(root, repo, tag, expected)
        print(f"{tag} already published and validated; no overwrite.")
        return final["html_url"]
    if existing is None:
        existing = drafts.create(root, repo, tag, version, sha)
    ident = drafts.object_id(existing)
    drafts.checked(existing, tag, ident, True)
    draft = drafts.read(root, repo, ident, tag)
    print(f"Verified draft {tag}: release ID {ident}", flush=True)
    assets = drafts.index_assets(draft, expected)
    # No clobber: reuse an existing staged asset only if its actual bytes match.
    with tempfile.TemporaryDirectory(prefix="filelane-draft-check-") as temp:
        for name, asset in assets.items():
            saved = Path(temp) / name
            drafts.download(root, repo, asset, saved)
            if digest(saved) != digest(directory / name):
                raise ReleaseError(f"同名未发布草稿内已有不同的 {name}，停止；不会覆盖")
    pending = sorted(expected - assets.keys())
    for idx, name in enumerate(pending, start=1):
        local_file = directory / name
        size_mb = local_file.stat().st_size / (1024 * 1024)
        print(f"上传草稿资产 [{idx}/{len(pending)}]：{name} ({size_mb:.2f} MiB)", flush=True)
        assets[name] = drafts.upload(root, repo, ident, draft, local_file)
    # read() pins the IDs returned by uploads and waits for the draft resource
    # to expose the complete asset set. Download each asset by that exact ID.
    draft = drafts.read(root, repo, ident, tag, assets)
    validated = drafts.index_assets(draft, expected)
    with tempfile.TemporaryDirectory(prefix="filelane-staged-check-") as temp:
        for idx, (name, asset) in enumerate(sorted(validated.items()), start=1):
            print(f"回读校验草稿资产 [{idx}/{len(validated)}]：{name}", flush=True)
            saved = Path(temp) / name
            drafts.download(root, repo, asset, saved)
            if digest(saved) != digest(directory / name):
                raise ReleaseError("远端草稿资源与本次签名产物不相同，停止正式发布")
        verify_bundle(root, Path(temp), version, repo)
    if tag_sha(remote_refs(root), tag) != sha:
        raise ReleaseError("正式发布前远端标签已经变化，停止")
    # Avoid promoting an older delayed build over a newer public version.
    latest = gh(root, "api", f"repos/{repo}/releases/latest", raw=True, allowed=(0, 1))
    if latest.returncode == 0:
        from release_common import version_tuple, VERSION
        current = json.loads(latest.stdout)["tag_name"]
        if current.startswith("v") and VERSION.fullmatch(current[1:]) and version_tuple(current[1:]) > version_tuple(version):
            raise ReleaseError(f"{current} 已是更新的正式版本，拒绝将旧构建 {tag} 设为 latest")
    elif "HTTP 404" not in latest.stderr:
        raise ReleaseError("无法确认当前正式版本，未公开草稿")
    before_publish = drafts.read(root, repo, ident, tag, validated)
    drafts.publish(root, repo, ident, tag)
    final = final_release(root, repo, tag, expected, before_publish["assets"], ident)
    print(f"Verified published GitHub Release: {final['html_url']}")
    return final["html_url"]


def prepare_stage(root, repo, tag, version, stage):
    bundle = root / "src-tauri/target/release/bundle/nsis"
    exe, sig, manifest = asset_names(version)
    if [p.name for p in bundle.glob("*-setup.exe")] != [exe]:
        raise ReleaseError("构建未生成唯一且版本匹配的 Windows x64 安装包")
    shutil.copy2(bundle / exe, stage / exe)
    shutil.copy2(bundle / sig, stage / sig)
    signature = (stage / sig).read_text(encoding="utf-8").strip()
    (stage / manifest).write_text(json.dumps({
        "version": version,
        "url": f"https://github.com/{repo}/releases/download/{tag}/{exe}",
        "signature": signature,
    }, indent=2), encoding="utf-8")
    verify_bundle(root, stage, version, repo)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("mode", choices=("validate", "publish"))
    p.add_argument("--publish", action="store_true")
    args = p.parse_args()
    try:
        repo, version, tag, sha = ci_identity(ROOT, args.publish or args.mode == "publish")
        if args.mode == "validate":
            return 0
        with tempfile.TemporaryDirectory(prefix="filelane-release-stage-") as temp:
            stage = Path(temp)
            prepare_stage(ROOT, repo, tag, version, stage)
            staged_publish(ROOT, repo, tag, version, sha, stage)
        return 0
    except (ReleaseError, OSError, ValueError) as exc:
        print(f"CI 正式发布失败：{exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())

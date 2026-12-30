"""Shared, testable release primitives. No Git writes or external calls on import."""
from __future__ import annotations

import base64
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

FILES = ("README.md", "package.json", "src-tauri/Cargo.toml", "src-tauri/Cargo.lock",
         "src-tauri/tauri.conf.json")
SEMVER = r"(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)"
VERSION = re.compile(rf"^{SEMVER}$")
PROJECT_REPO = "sinnyun/FileLane"


class ReleaseError(RuntimeError):
    pass


def version_tuple(version):
    if not VERSION.fullmatch(version):
        raise ReleaseError(f"版本必须是三段数字：{version!r}")
    return tuple(map(int, version.split(".")))


def next_patch(version):
    major, minor, patch = version_tuple(version)
    return f"{major}.{minor}.{patch + 1}"


def _version_span(name, text):
    if name == "README.md":
        pattern = rf"(?m)^当前版本：\x60(?P<v>{SEMVER})\x60"
    elif name in ("package.json", "src-tauri/tauri.conf.json"):
        # All current projects name their root version at indentation 2.
        pattern = rf'(?m)^  "version"\s*:\s*"(?P<v>{SEMVER})"'
    elif name == "src-tauri/Cargo.toml":
        pattern = rf'(?m)^\[package\]\s*\n(?:(?!^\[).*\n)*?^version\s*=\s*"(?P<v>{SEMVER})"'
    else:
        pattern = rf'(?m)^\[\[package\]\]\s*\nname\s*=\s*"filelane"\s*\nversion\s*=\s*"(?P<v>{SEMVER})"'
    hits = list(re.finditer(pattern, text))
    if len(hits) != 1:
        raise ReleaseError(f"{name}: 找不到唯一的 FileLane 根版本")
    return hits[0]


def version_files(root: Path):
    output = {}
    for name in FILES:
        text = (root / name).read_bytes().decode("utf-8")
        match = _version_span(name, text)
        output[name] = (text, match.span("v"), match["v"])
    versions = {name: value[2] for name, value in output.items()}
    if len(set(versions.values())) != 1:
        raise ReleaseError(f"版本不同步，不允许发布：{versions}")
    # Additional structured root JSON validation (not nested dependency versions).
    for name in ("package.json", "src-tauri/tauri.conf.json"):
        if json.loads(output[name][0]).get("version") != versions[name]:
            raise ReleaseError(f"{name}: 无法验证根版本")
    return output, next(iter(versions.values()))


def coherent_version(root: Path):
    return version_files(root)[1]


def replace_version(root: Path, target: str):
    version_tuple(target)
    files, old = version_files(root)
    if version_tuple(target) <= version_tuple(old):
        raise ReleaseError("新版本必须大于当前版本")
    # Compute and validate every edit before touching any file.
    edits = {name: f"{s[:a]}{target}{s[b:]}" for name, (s, (a, b), _) in files.items()}
    for name, contents in edits.items():
        p = root / name
        with tempfile.NamedTemporaryFile(prefix=p.name + ".", dir=p.parent, delete=False) as f:
            tmp = Path(f.name)
            f.write(contents.encode("utf-8"))
        try:
            os.replace(tmp, p)
        finally:
            tmp.unlink(missing_ok=True)
    if coherent_version(root) != target:
        raise ReleaseError("版本更新后校验失败")


def run(root, args, *, show=False, allowed=(0,), raw=False, extra_env=None, stream=False):
    executable = args[0]
    # gh command outputs are metadata only; no token reads or env printing.
    env = dict(os.environ, GH_PROMPT_DISABLED="1", GH_PAGER="cat", GIT_TERMINAL_PROMPT="0")
    if extra_env:
        env.update(extra_env)
    if stream and not raw:
        from collections import deque
        tail = deque(maxlen=40)
        with subprocess.Popen(
            args, cwd=root, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            encoding="utf-8", errors="replace", bufsize=1,
        ) as proc:
            for line in proc.stdout:
                text = line.rstrip("\r\n")
                tail.append(text)
                if show:
                    print(text, flush=True)
            returncode = proc.wait()
        if returncode not in allowed:
            summary = "\n".join(tail).strip() or str(returncode)
            raise ReleaseError(f"{executable} {' '.join(args[1:4])} 失败：{summary}")
        return ""
    result = subprocess.run(args, cwd=root, env=env, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, encoding="utf-8", errors="replace")
    if show:
        if result.stdout.strip():
            print(result.stdout.rstrip(), flush=True)
        if result.stderr.strip():
            print(result.stderr.rstrip(), flush=True)
    if result.returncode not in allowed:
        raise ReleaseError(f"{executable} {' '.join(args[1:4])} 失败："
                           f"{result.stderr.strip() or result.stdout.strip() or result.returncode}")
    return result if raw else result.stdout.strip()


def git(root, *args, **kwargs):
    return run(root, ["git", *args], **kwargs)


def gh(root, *args, **kwargs):
    return run(root, ["gh", *args], **kwargs)


def json_gh(root, *args):
    return json.loads(gh(root, *args))


def repo_name(remote):
    url = remote.strip()
    m = re.fullmatch(r"(?:https://github\.com/|git@github\.com:|ssh://git@github\.com/)"
                     r"([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+?)(?:\.git)?/?", url, re.I)
    if not m or m.group(1).lower() != PROJECT_REPO.lower():
        raise ReleaseError("origin 必须指向 FileLane 的 GitHub 官方仓库")
    return PROJECT_REPO


def refs_from_text(text):
    refs = {}
    for line in text.splitlines():
        sha, ref = line.split(maxsplit=1)
        if not re.fullmatch("[0-9a-f]{40,64}", sha):
            raise ReleaseError(f"异常 Git ref: {ref}")
        refs[ref] = sha
    return refs


def remote_refs(root):
    return refs_from_text(git(root, "ls-remote", "--heads", "--tags", "origin"))


def tag_sha(refs, tag):
    return refs.get(f"refs/tags/{tag}^{{}}") or refs.get(f"refs/tags/{tag}")


def published_versions(refs):
    return [m[1] for ref in refs if (m := re.fullmatch(rf"refs/tags/v({SEMVER})", ref))]


def release_records(root, repo):
    pages = json_gh(root, "api", "--paginate", "--slurp",
                    f"repos/{repo}/releases?per_page=100")
    return {r["tag_name"]: r for page in pages for r in page}


def release_info(root, repo, tag):
    # A direct API lookup does not mistake denied access for no release.
    result = gh(root, "api", f"repos/{repo}/releases/tags/{tag}", raw=True, allowed=(0, 1))
    if result.returncode == 0:
        return json.loads(result.stdout)
    if "HTTP 404" in result.stderr:
        # get-release-by-tag may omit drafts; the authorized paginated list includes them.
        return release_records(root, repo).get(tag)
    raise ReleaseError(f"无法核对 Release {tag}：{result.stderr.strip()}")


def asset_names(version):
    exe = f"FileLane_{version}_x64-setup.exe"
    return exe, exe + ".sig", "latest.json"


def public_key(root):
    return json.loads((root / "src-tauri/tauri.conf.json").read_text(encoding="utf-8"))["plugins"]["updater"]["pubkey"]


def manifest_data(path, version, repo):
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except (ValueError, OSError) as exc:
        raise ReleaseError(f"latest.json 无法解析：{exc}") from exc
    exe, _, _ = asset_names(version)
    expected = f"https://github.com/{repo}/releases/download/v{version}/{exe}"
    if data.get("version") != version or data.get("url") != expected:
        raise ReleaseError("latest.json 的版本或安装包 URL 与目标发布不一致")
    if not isinstance(data.get("signature"), str) or not data["signature"].strip():
        raise ReleaseError("latest.json 缺少更新签名")
    return data


def verify_signature(root, exe, sig, version):
    # Match updater plugin: decode the base64 transport, verify using the
    # maintained minisign-verify library (same version as Cargo.lock), no secrets.
    try:
        signature = base64.b64decode(sig.read_text(encoding="utf-8").strip(), validate=True)
        pubkey = base64.b64decode(public_key(root).strip(), validate=True)
    except (ValueError, OSError) as exc:
        raise ReleaseError("Tauri 签名或公共密钥格式不正确") from exc
    with tempfile.TemporaryDirectory(prefix="filelane-sig-") as temp:
        p = Path(temp)
        (p / "signature").write_bytes(signature)
        (p / "pubkey").write_bytes(pubkey)
        run(root, ["cargo", "run", "--quiet", "--locked", "--manifest-path",
                   str(root / "scripts/release/verify-signature/Cargo.toml"), "--",
                   str(exe), str(p / "pubkey"), str(p / "signature"), version], show=True)


def verify_bundle(root, directory, version, repo):
    exe, sig, manifest = asset_names(version)
    paths = [directory / n for n in (exe, sig, manifest)]
    if not all(p.is_file() and p.stat().st_size for p in paths):
        raise ReleaseError("正式 Release 缺少完整的 EXE、.sig 或 latest.json")
    data = manifest_data(paths[2], version, repo)
    if data["signature"].strip() != paths[1].read_text(encoding="utf-8").strip():
        raise ReleaseError("安装包 .sig 与更新清单签名不相同")
    verify_signature(root, paths[0], paths[1], version)


def verify_published(root, repo, version, sha):
    tag = f"v{version}"
    refs = remote_refs(root)
    if tag_sha(refs, tag) != sha:
        raise ReleaseError("远端 tag 不指向本次提交")
    release = release_info(root, repo, tag)
    if not release or release.get("draft") or release.get("prerelease"):
        raise ReleaseError(f"{tag} 尚无可用的正式 Release")
    if release.get("tag_name") != tag:
        raise ReleaseError("Release 标签不匹配")
    expected = set(asset_names(version))
    assets = release.get("assets", [])
    if {a.get("name") for a in assets} != expected or any(
        a.get("state") != "uploaded" or not a.get("size") for a in assets
    ):
        raise ReleaseError("正式 Release 的安装包/签名/更新清单资源不完整")
    latest = json_gh(root, "api", f"repos/{repo}/releases/latest")
    if latest.get("tag_name") != tag:
        raise ReleaseError(f"GitHub latest 仍未指向 {tag}，旧客户端可能收不到更新")
    with tempfile.TemporaryDirectory(prefix="filelane-release-check-") as temp:
        directory = Path(temp)
        gh(root, "release", "download", tag, "--repo", repo, "--dir", str(directory), show=True)
        verify_bundle(root, directory, version, repo)
    return release["html_url"]

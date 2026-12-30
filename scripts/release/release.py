"""One entry point: prepare, atomically tag+push, wait for an actual signed release."""
from __future__ import annotations

import argparse
import os
from pathlib import Path
import shutil
import sys
import tempfile
import time
import ci_release
from release_common import (
    FILES, ReleaseError, VERSION, coherent_version, git, gh, json_gh,
    next_patch, published_versions, release_records, remote_refs,
    replace_version, repo_name, run, tag_sha, verify_published, version_tuple,
)

ROOT = Path(__file__).resolve().parents[2]
RUN_FIELDS = "databaseId,headBranch,headSha,event,status,conclusion,url,displayTitle"
DEFAULT_KEY_PATH = Path.home() / ".tauri" / "filelane-release.key"


def resolve_signing_env(key_path=None):
    """Build subprocess-only signing env; never print or log private key contents."""
    env = {}
    target_path = None
    if key_path:
        target_path = Path(key_path).expanduser()
        if not target_path.is_file():
            raise ReleaseError(f"找不到指定的签名私钥文件：{target_path}")
    elif os.environ.get("TAURI_SIGNING_PRIVATE_KEY"):
        pass
    elif os.environ.get("TAURI_SIGNING_PRIVATE_KEY_PATH"):
        target_path = Path(os.environ["TAURI_SIGNING_PRIVATE_KEY_PATH"]).expanduser()
        if not target_path.is_file():
            raise ReleaseError(f"环境变量 TAURI_SIGNING_PRIVATE_KEY_PATH 指向的文件不存在：{target_path}")
    elif DEFAULT_KEY_PATH.is_file():
        target_path = DEFAULT_KEY_PATH
    else:
        raise ReleaseError(
            f"未找到本地签名私钥（{DEFAULT_KEY_PATH}）。请传入 -KeyPath 或设置 "
            "TAURI_SIGNING_PRIVATE_KEY_PATH / TAURI_SIGNING_PRIVATE_KEY，或改用云端 CI 发布"
        )
    if target_path is not None:
        # `tauri build` reads TAURI_SIGNING_PRIVATE_KEY (not *_PATH) when signing updater artifacts.
        content = target_path.read_text(encoding="utf-8").strip()
        if not content:
            raise ReleaseError(f"签名私钥文件为空：{target_path}")
        env["TAURI_SIGNING_PRIVATE_KEY"] = content
    if "TAURI_SIGNING_PRIVATE_KEY_PASSWORD" not in os.environ:
        env["TAURI_SIGNING_PRIVATE_KEY_PASSWORD"] = ""
    return env


def preflight(root, requested, retry=False):
    branch = git(root, "branch", "--show-current")
    if branch != "main":
        raise ReleaseError(f"请在 main 分支发布；当前 {branch or 'detached HEAD'}")
    dirty = git(root, "status", "--porcelain=v1", "--untracked-files=all")
    if dirty:
        raise ReleaseError("存在尚未提交的改动，请先审阅并单独提交；本脚本不会自动暂存它们：\n" + dirty)
    repo = repo_name(git(root, "remote", "get-url", "origin"))
    repo_name(git(root, "remote", "get-url", "--push", "origin"))
    gh(root, "auth", "status", "--hostname", "github.com")
    # All remote operations in preflight are read-only; no fetch/change of refs.
    refs = remote_refs(root)
    remote = refs.get("refs/heads/main")
    if not remote:
        raise ReleaseError("远端 main 不存在")
    head = git(root, "rev-parse", "HEAD")
    result = git(root, "merge-base", "--is-ancestor", remote, head,
                 allowed=(0, 1, 128), raw=True)
    if result.returncode:
        raise ReleaseError("本地 main 不包含远端 main 的最新提交。请先同步并解决冲突；不使用强制推送。")
    version = coherent_version(root)
    local_tag = git(root, "tag", "--list", f"v{version}")
    subject = git(root, "log", "-1", "--format=%s")
    resume = (subject == f"chore(release): v{version}" or
              tag_sha(refs, f"v{version}") == head or
              bool(local_tag and git(root, "rev-list", "-n", "1", local_tag) == head))
    records = release_records(root, repo)
    names = published_versions(refs) + [r[1:] for r in records if r.startswith("v") and VERSION.fullmatch(r[1:])]
    if resume and (requested is None or requested == version):
        candidate = version
    else:
        if retry:
            raise ReleaseError("-Retry 只对当前已准备好的版本使用，不会另外创建版本")
        biggest = max([version, *names], key=version_tuple)
        candidate = requested or next_patch(biggest)
        if version_tuple(candidate) <= version_tuple(biggest):
            raise ReleaseError(f"目标版本必须大于已有版本 {biggest}")
        resume = False
    tag = f"v{candidate}"
    local = git(root, "tag", "--list", tag)
    if local and (not resume or git(root, "rev-list", "-n", "1", tag) != head):
        raise ReleaseError(f"本地 {tag} 已指向另一个提交，绝不移动旧标签")
    existing = tag_sha(refs, tag)
    if existing and (not resume or existing != head):
        raise ReleaseError(f"远端 {tag} 已存在并指向其他提交，绝不重写")
    if tag in records and not resume:
        raise ReleaseError(f"GitHub 已有 {tag} Release 或草稿，请勿覆盖")
    return repo, candidate, head, resume, bool(existing)


def prepare_local(root, version, head, resume):
    tag = f"v{version}"
    if not resume:
        replace_version(root, version)
        git(root, "add", "--", *FILES, show=True)
        staged = git(root, "diff", "--cached", "--name-only").splitlines()
        if set(staged) != set(FILES):
            raise ReleaseError("暂存内容不只是预期的五处版本文件，停止")
        git(root, "commit", "-m", f"chore(release): {tag}", "--", *FILES, show=True)
        head = git(root, "rev-parse", "HEAD")
    if coherent_version(root) != version:
        raise ReleaseError("标记前版本不同步")
    if git(root, "status", "--porcelain=v1", "--untracked-files=all"):
        raise ReleaseError("准备过程中产生了其他改动，停止推送")
    # Detect a local commit/ref change since preflight.
    if git(root, "rev-parse", "HEAD") != head or git(root, "branch", "--show-current") != "main":
        raise ReleaseError("准备过程中 HEAD 或分支改变，停止推送")
    if not git(root, "tag", "--list", tag):
        git(root, "tag", "-a", tag, head, "-m", f"FileLane {version}", show=True)
    if git(root, "rev-list", "-n", "1", tag) != head:
        raise ReleaseError("标签指向与预期提交不一致")
    return head


def push_tag(root, version, head, remote_has_tag):
    tag = f"v{version}"
    if not remote_has_tag:
        # Push branch and matching annotated version tag together or neither.
        # No force, no delete, no broad arbitrary tags.
        git(root, "push", "--atomic", "origin", f"{head}:refs/heads/main",
            f"refs/tags/{tag}:refs/tags/{tag}", show=True)
    refs = remote_refs(root)
    if tag_sha(refs, tag) != head or refs.get("refs/heads/main") != head:
        raise ReleaseError("远端 main/tag 尚未同时指向发布提交；请检查 remote 状态后按版本续跑")
    return head


def prepare_and_push(root, repo, version, head, resume, remote_has_tag):
    head = prepare_local(root, version, head, resume)
    return push_tag(root, version, head, remote_has_tag)


def clean_nsis_bundle(root):
    bundle = root / "src-tauri/target/release/bundle/nsis"
    if not bundle.is_dir():
        return
    for pattern in ("*-setup.exe", "*-setup.exe.sig"):
        for stale in bundle.glob(pattern):
            stale.unlink(missing_ok=True)


def local_build_and_publish(root, repo, version, head, resume, remote_has_tag, signing_env):
    tag = f"v{version}"
    bun = shutil.which("bun")
    if not bun:
        raise ReleaseError("未找到 bun，无法执行本地构建")
    total_started = time.monotonic()
    print(f"[1/4] 准备版本提交与本地标签 {tag} …", flush=True)
    sha = prepare_local(root, version, head, resume)
    started = time.monotonic()
    print(f"[2/4] 开始本地热构建并签名 {tag} …", flush=True)
    clean_nsis_bundle(root)
    build_env = dict(signing_env)
    # Cargo disables incremental builds for release by default; enabling it locally
    # avoids recompiling all of `filelane_lib` on version bumps or small edits.
    build_env.setdefault("CARGO_INCREMENTAL", "1")
    run(root, [bun, "run", "build:app", "--bundles", "nsis"],
        show=True, stream=True, extra_env=build_env)
    print(f"[2/4] 本地构建与签名完成，耗时 {time.monotonic() - started:.1f}s", flush=True)
    with tempfile.TemporaryDirectory(prefix="filelane-local-release-") as temp:
        stage = Path(temp)
        verify_started = time.monotonic()
        print(f"[3/4] 校验本地安装包、.sig 与更新清单 …", flush=True)
        ci_release.prepare_stage(root, repo, tag, version, stage)
        print(f"[3/4] 本地产物校验通过，耗时 {time.monotonic() - verify_started:.1f}s", flush=True)
        # Only push main + tag after the signed local bundle passes verification.
        publish_started = time.monotonic()
        print(f"[4/4] 推送 {tag} 并上传/核验 GitHub Release …", flush=True)
        push_tag(root, version, sha, remote_has_tag)
        url = ci_release.staged_publish(root, repo, tag, version, sha, stage)
        print(f"[4/4] 上传与发布完成，耗时 {time.monotonic() - publish_started:.1f}s"
              f"（总耗时 {time.monotonic() - total_started:.1f}s）", flush=True)
        return url


def candidate_runs(root, repo, tag, sha):
    runs = json_gh(root, "run", "list", "--repo", repo, "--workflow", "release.yml",
                   "--branch", tag, "--commit", sha, "--limit", "100", "--json", RUN_FIELDS)
    return [r for r in runs if r["headBranch"] == tag and r["headSha"] == sha and
            (r["event"] == "push" or (r["event"] == "workflow_dispatch" and
              r.get("displayTitle", "").startswith("Publish "))) ]


def dispatch_ci(root, repo, tag):
    gh(root, "workflow", "run", "release.yml", "--repo", repo, "--ref", tag,
       "--field", "publish=true", show=True)


def format_ci_progress(view, elapsed_s):
    jobs = view.get("jobs") or []
    steps = (jobs[0].get("steps") or []) if jobs else []
    mins, secs = divmod(max(0, int(elapsed_s)), 60)
    clock = f"{mins}m{secs:02d}s" if mins else f"{secs}s"
    if not steps:
        return f"[{clock}] GitHub 正在排队或准备构建环境…"
    total = len(steps)
    done = sum(1 for s in steps if s.get("status") == "completed")
    active = next((s for s in steps if s.get("status") == "in_progress"), None)
    if active:
        idx = steps.index(active) + 1
        return f"[{clock}] GitHub 构建中 [{idx}/{total}] {active.get('name', '运行中')}"
    return f"[{clock}] GitHub 构建中 [{done}/{total}] 等待下一步…"


def watch(root, repo, version, sha, retry, timeout_minutes, dispatch_now=False):
    tag = f"v{version}"
    if dispatch_now:
        dispatch_ci(root, repo, tag)
        retry = False
    # Await eventual Actions indexing after dispatch.
    deadline = time.monotonic() + min(120, timeout_minutes * 60)
    while True:
        runs = candidate_runs(root, repo, tag, sha)
        if runs:
            break
        if time.monotonic() >= deadline:
            if not retry:
                raise ReleaseError("没有找到本次 tag + SHA 的发布运行。稍后重跑同一版本；确认未触发时才用 -Retry")
            dispatch_ci(root, repo, tag)
            # Explicit recovery only; no repeat dispatch if indexing is slow.
            retry = False
            deadline = time.monotonic() + 120
        time.sleep(5)
    run = next((r for r in runs if r["status"] != "completed"), runs[0])
    run_id = str(run["databaseId"])
    print(f"跟踪本次发布：{run['url']} ({sha[:12]})", flush=True)
    if run["status"] == "completed" and run["conclusion"] != "success":
        if not retry:
            raise ReleaseError(f"发布构建未成功：{run['conclusion']}，查看 {run['url']} 后用 -Retry 重试该运行")
        gh(root, "run", "rerun", run_id, "--repo", repo, show=True)
        # Wait until a new attempt is visible, avoiding a false old conclusion.
        for _ in range(24):
            view = json_gh(root, "run", "view", run_id, "--repo", repo,
                           "--json", "attempt,status,conclusion,headSha")
            if view["status"] != "completed" or view.get("conclusion") == "success":
                break
            time.sleep(5)
    watch_started = time.monotonic()
    end = watch_started + timeout_minutes * 60
    while True:
        view = json_gh(root, "run", "view", run_id, "--repo", repo,
                       "--json", "status,conclusion,headSha,url,jobs")
        if view["headSha"] != sha:
            raise ReleaseError("Actions run 的提交 SHA 改变")
        if view["status"] == "completed":
            if view["conclusion"] != "success":
                raise ReleaseError(f"GitHub 发布失败：{view['conclusion']}；{view['url']}")
            break
        if time.monotonic() > end:
            raise ReleaseError(f"等待发布超时但 GitHub 可能仍在运行：{view['url']}。重复脚本仅继续等待。")
        print(format_ci_progress(view, time.monotonic() - watch_started), flush=True)
        time.sleep(15)
    # Success alone is insufficient (for example a skipped publication step).
    return verify_published(root, repo, version, sha)


def main():
    parser = argparse.ArgumentParser(description="FileLane: safe GitHub tag and release")
    parser.add_argument("--version")
    parser.add_argument("--local", action="store_true",
                        help="Build and sign locally (hot target/) and publish directly via gh")
    parser.add_argument("--key-path", help="Optional path to Tauri signing private key for --local")
    parser.add_argument("--retry", action="store_true")
    parser.add_argument("--plan", action="store_true")
    parser.add_argument("--timeout-minutes", type=int, default=90)
    args = parser.parse_args()
    if args.timeout_minutes < 1:
        parser.error("--timeout-minutes must be positive")
    try:
        signing_env = resolve_signing_env(args.key_path) if args.local and not args.plan else None
        repo, version, head, resume, remote_has_tag = preflight(ROOT, args.version, args.retry)
        mode = "本地极速发布" if args.local else "云端 CI 发布"
        print(f"{repo} · v{version} · {mode} · {'恢复已有发布' if resume else '创建下一正式版本'}")
        if args.plan:
            if args.local:
                resolve_signing_env(args.key_path)
                print("已检测到本地签名私钥配置。")
            print("只读计划：不写版本、不提交、不打标签、不推送、不触发 Actions。")
            return 0
        if args.local:
            url = local_build_and_publish(ROOT, repo, version, head, resume, remote_has_tag, signing_env)
        else:
            sha = prepare_and_push(ROOT, repo, version, head, resume, remote_has_tag)
            url = watch(ROOT, repo, version, sha, args.retry, args.timeout_minutes,
                        dispatch_now=not remote_has_tag)
        print(f"正式版本 {version} 发布已验证：{url}")
        return 0
    except (ReleaseError, OSError, ValueError) as exc:
        print(f"发布未完成：{exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())

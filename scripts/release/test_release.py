"""Release-only offline regression tests. All Git mutations target disposable local repos."""
from __future__ import annotations

import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import ci_release
import release
from release_common import (FILES, ReleaseError, asset_names, coherent_version, git, manifest_data,
                            repo_name, replace_version, remote_refs, tag_sha, verify_bundle)


def write_versions(root, version="0.1.3"):
    contents = {
        "README.md": f"当前版本：\x60{version}\x60\n旧示例 0.1.3\n",
        "package.json": f'{{\n  "version": "{version}",\n  "dependencies": {{ "other": "0.1.3" }}\n}}\n',
        "src-tauri/Cargo.toml": f'[package]\nname = "filelane"\nversion = "{version}"\n[dependencies]\nother = "0.1.3"\n',
        "src-tauri/Cargo.lock": f'[[package]]\nname = "dependency"\nversion = "0.1.3"\n\n[[package]]\nname = "filelane"\nversion = "{version}"\n',
        "src-tauri/tauri.conf.json": f'{{\n  "version": "{version}"\n}}\n',
    }
    for name, text in contents.items():
        path = root / name
        path.parent.mkdir(exist_ok=True, parents=True)
        path.write_bytes(text.replace("\n", "\r\n").encode("utf-8"))
    (root / "bun.lock").write_text('{"workspaces":{"":{"name":"filelane"}}}')


class ReleaseFlow(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="filelane-release-test-")
        base = Path(self.temp.name)
        self.root = base / "work"
        self.root.mkdir()
        self.remote = base / "origin.git"
        git(self.root, "init", "--initial-branch=main")
        git(self.root, "config", "user.email", "fixture@invalid.local")
        git(self.root, "config", "user.name", "Release Fixture")
        git(self.root, "config", "commit.gpgsign", "false")
        git(self.root, "config", "tag.gpgsign", "false")
        git(self.root, "config", "core.autocrlf", "false")
        write_versions(self.root)
        git(self.root, "add", ".")
        git(self.root, "commit", "-m", "initial")
        git(self.root, "tag", "v0.1.3")
        git(base, "init", "--bare", "--initial-branch=main", str(self.remote))
        git(self.root, "remote", "add", "origin", str(self.remote))
        git(self.root, "push", "origin", "main", "--tags")
        (self.root / "feature.txt").write_text("feature")
        git(self.root, "add", "feature.txt")
        git(self.root, "commit", "-m", "new feature")

    def tearDown(self):
        self.temp.cleanup()

    def preflight(self, version=None, retry=False):
        with patch("release.repo_name", return_value="sinnyun/FileLane"), \
             patch("release.gh"), patch("release.release_records", return_value={}):
            return release.preflight(self.root, version, retry)

    def test_sync_only_exact_root_versions_preserving_dependencies(self):
        replace_version(self.root, "0.1.4")
        self.assertEqual(coherent_version(self.root), "0.1.4")
        self.assertIn('other = "0.1.3"', (self.root / "src-tauri/Cargo.toml").read_text())
        self.assertIn('name = "dependency"\nversion = "0.1.3"', (self.root / "src-tauri/Cargo.lock").read_text())
        self.assertEqual((self.root / "bun.lock").read_text(), '{"workspaces":{"":{"name":"filelane"}}}')

    def test_mismatch_fails_before_version_files_mutate(self):
        p = self.root / "src-tauri/tauri.conf.json"
        p.write_text('{\n  "version": "0.2.0"\n}')
        before = {name: (self.root / name).read_bytes() for name in FILES}
        with self.assertRaisesRegex(ReleaseError, "版本不同步"):
            replace_version(self.root, "0.2.1")
        self.assertEqual(before, {name: (self.root / name).read_bytes() for name in FILES})

    def test_dirty_tree_never_stages_or_commits(self):
        user = self.root / "untouched-user.txt"
        user.write_text("private work")
        (self.root / "feature.txt").write_text("another edit")
        before = git(self.root, "status", "--porcelain=v1")
        with self.assertRaisesRegex(ReleaseError, "尚未提交"):
            self.preflight()
        self.assertEqual(before, git(self.root, "status", "--porcelain=v1"))
        self.assertEqual(user.read_text(), "private work")

    def test_next_patch_and_atomic_push_one_commit_no_resume_push(self):
        repo, version, head, resume, remote_tag = self.preflight()
        self.assertEqual((version, resume, remote_tag), ("0.1.4", False, False))
        old = tag_sha(remote_refs(self.root), "v0.1.3")
        sha = release.prepare_and_push(self.root, repo, version, head, resume, remote_tag)
        refs = remote_refs(self.root)
        self.assertEqual(refs["refs/heads/main"], sha)
        self.assertEqual(tag_sha(refs, "v0.1.4"), sha)
        self.assertEqual(tag_sha(refs, "v0.1.3"), old)
        self.assertEqual(len(git(self.root, "diff-tree", "--no-commit-id", "--name-only", "-r", sha).splitlines()), 5)
        repo, version, head, resume, remote_tag = self.preflight()
        self.assertEqual((version, resume, remote_tag), ("0.1.4", True, True))
        with patch("release.git", wraps=git) as command:
            self.assertEqual(release.prepare_and_push(self.root, repo, version, head, resume, remote_tag), sha)
        self.assertFalse(any("push" in call.args for call in command.call_args_list))
        self.assertEqual(git(self.root, "status", "--porcelain=v1"), "")

    def test_atomic_refusal_does_not_move_branch_or_push_tag(self):
        repo, version, head, resume, remote_tag = self.preflight()
        old = remote_refs(self.root)["refs/heads/main"]
        hook = self.remote / "hooks/pre-receive"
        hook.write_bytes(b'#!/bin/sh\nexit 1\n')
        hook.chmod(0o755)
        with self.assertRaises(ReleaseError):
            release.prepare_and_push(self.root, repo, version, head, resume, remote_tag)
        refs = remote_refs(self.root)
        self.assertEqual(refs["refs/heads/main"], old)
        self.assertIsNone(tag_sha(refs, "v0.1.4"))
        self.assertTrue(self.preflight()[3])  # local release tag and new version can resume

    def test_old_version_is_not_reused(self):
        with self.assertRaisesRegex(ReleaseError, "大于已有版本"):
            self.preflight("0.1.3")
        self.assertEqual(repo_name("git@github.com:sinnyun/FileLane.git"), "sinnyun/FileLane")
        with self.assertRaises(ReleaseError):
            repo_name("https://github.com/else/FileLane.git")


class Verification(unittest.TestCase):
    def test_exact_run_rejects_wrong_sha_and_build_only(self):
        sha = "f" * 40
        rows = [
            dict(headBranch="v0.1.4", headSha="a" * 40, event="push", databaseId=1),
            dict(headBranch="v0.1.4", headSha=sha, event="workflow_dispatch", displayTitle="Build only v0.1.4", databaseId=2),
            dict(headBranch="main", headSha=sha, event="push", databaseId=3),
            dict(headBranch="v0.1.4", headSha=sha, event="push", databaseId=4),
        ]
        with patch("release.json_gh", return_value=rows):
            self.assertEqual([r["databaseId"] for r in release.candidate_runs(Path("."), "r", "v0.1.4", sha)], [4])

    def test_ci_manual_main_publish_blocked_before_build(self):
        sha = "a" * 40
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            write_versions(root)
            with patch.dict(ci_release.os.environ, {"GITHUB_SHA": sha, "GITHUB_REF": "refs/heads/main", "GITHUB_REPOSITORY": "sinnyun/FileLane"}), \
                 patch("ci_release.git", return_value=sha):
                with self.assertRaisesRegex(ReleaseError, "不能由 main 发布"):
                    ci_release.ci_identity(root, True)
                self.assertEqual(ci_release.ci_identity(root, False)[1], "0.1.3")

    def test_successful_actions_without_required_release_is_failure(self):
        row = dict(status="completed", conclusion="success", databaseId=4, url="https://test/run/4")
        with patch("release.candidate_runs", return_value=[row]), \
             patch("release.json_gh", return_value={**row, "headSha": "sha"}), \
             patch("release.verify_published", side_effect=ReleaseError("没有正式 Release")), \
             patch("release.gh") as gh:
            with self.assertRaisesRegex(ReleaseError, "没有正式"):
                release.watch(Path("."), "r", "0.1.4", "sha", False, 2)
            gh.assert_not_called()

    def test_manifest_wrong_version_url_signature_fails_before_crypto(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            exe, sig, manifest = asset_names("0.1.4")
            (root / exe).write_bytes(b"non-executable fixture")
            (root / sig).write_text("signature")
            data = {"version": "0.1.4", "signature": "wrong", "url": f"https://github.com/sinnyun/FileLane/releases/download/v0.1.4/{exe}"}
            p = root / manifest
            p.write_text(json.dumps(data))
            with patch("release_common.verify_signature") as verify:
                with self.assertRaisesRegex(ReleaseError, "签名不相同"):
                    verify_bundle(root, root, "0.1.4", "sinnyun/FileLane")
                verify.assert_not_called()
            data["signature"] = "signature"
            p.write_text(json.dumps(data))
            with patch("release_common.verify_signature") as verify:
                verify_bundle(root, root, "0.1.4", "sinnyun/FileLane")
                verify.assert_called_once()
            data["version"] = "0.1.3"
            p.write_text(json.dumps(data))
            with self.assertRaisesRegex(ReleaseError, "不一致"):
                manifest_data(p, "0.1.4", "sinnyun/FileLane")

    def test_ci_never_overwrites_published_or_conflicting_draft(self):
        with tempfile.TemporaryDirectory() as td:
            path = Path(td)
            name = asset_names("0.1.4")[0]
            (path / name).write_bytes(b"new nonexecutable")
            draft = {"draft": True, "assets": [{"name": name}]}
            def get_existing(root, *args, **kwargs):
                self.assertEqual(args[:2], ("release", "download"))
                folder = Path(args[args.index("--dir") + 1])
                (folder / name).write_bytes(b"old nonexecutable")
            with patch("ci_release.release_info", return_value=draft), \
                 patch("ci_release.gh", side_effect=get_existing) as gh:
                with self.assertRaisesRegex(ReleaseError, "不同"):
                    ci_release.staged_publish(path, "r", "v0.1.4", "0.1.4", "sha", path)
                self.assertEqual(len(gh.call_args_list), 1)

    def test_ci_stages_and_verifies_all_assets_before_publication(self):
        from types import SimpleNamespace
        version = "0.1.4"
        tag = "v" + version
        sha = "c" * 40
        names = asset_names(version)
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            for name in names:
                (root / name).write_bytes(("fixture:" + name).encode())
            draft = {"tag_name": tag, "draft": True, "assets": []}
            assets = [{"name": name, "size": (root / name).stat().st_size,
                       "state": "uploaded", "id": i+1} for i, name in enumerate(names)]
            sequence = []
            def fake_gh(path, *args, **kwargs):
                sequence.append(args[:2])
                if args[:2] == ("release", "upload"):
                    draft["assets"] = assets
                elif args[:2] == ("release", "download"):
                    folder = Path(args[args.index("--dir") + 1])
                    for name in names:
                        (folder / name).write_bytes((root / name).read_bytes())
                elif args[:2] == ("release", "edit"):
                    self.assertIn(("verify", "bundle"), sequence)
                    draft["draft"] = False
                elif args[0] == "api":
                    return SimpleNamespace(returncode=0, stdout=json.dumps({"tag_name":"v0.1.3" if draft["draft"] else tag}), stderr="")
                else:
                    raise AssertionError(args)
            with patch("ci_release.release_info", side_effect=lambda *a: dict(draft, html_url="https://release")), \
                 patch("ci_release.gh", side_effect=fake_gh), \
                 patch("ci_release.verify_bundle", side_effect=lambda *a: sequence.append(("verify","bundle"))), \
                 patch("ci_release.remote_refs", return_value={f"refs/tags/{tag}":sha}):
                ci_release.staged_publish(root, "r", tag, version, sha, root)
            self.assertEqual(sequence, [("release","upload"),("release","download"),("verify","bundle"),
                                        ("api","repos/r/releases/latest"),("release","edit"),("api","repos/r/releases/latest")])
            self.assertFalse(draft["draft"])

    def test_ci_final_latest_or_asset_change_never_reports_success(self):
        from types import SimpleNamespace
        tag = "v0.1.4"
        name = "asset"
        row = {"name": name, "id": 1, "size": 12, "state": "uploaded"}
        final = {"tag_name":tag, "draft":False, "assets":[row]}
        with patch("ci_release.release_info", return_value=final), patch("ci_release.gh") as gh:
            with self.assertRaisesRegex(ReleaseError, "草稿"):
                ci_release.final_release(Path("."),"r",tag,{name},[dict(row, id=2)])
            gh.assert_not_called()
        with patch("ci_release.release_info", return_value=final), \
             patch("ci_release.gh", return_value=SimpleNamespace(returncode=0,stdout='{"tag_name":"v0.1.3"}',stderr="")), \
             patch("ci_release.time.sleep"):
            with self.assertRaisesRegex(ReleaseError, "latest"):
                ci_release.final_release(Path("."),"r",tag,{name},[row])


if __name__ == "__main__":
    unittest.main()

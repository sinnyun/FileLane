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

    def test_local_signing_env_loads_key_for_tauri_build_only(self):
        with tempfile.TemporaryDirectory() as td:
            key = Path(td) / "test.key"
            key.write_text("dummy-not-a-real-key\n")
            with patch.dict(release.os.environ, {}, clear=True):
                env = release.resolve_signing_env(key)
                self.assertEqual(env["TAURI_SIGNING_PRIVATE_KEY"], "dummy-not-a-real-key")
                self.assertEqual(env["TAURI_SIGNING_PRIVATE_KEY_PASSWORD"], "")
            empty = Path(td) / "empty.key"
            empty.write_text("   \n")
            with patch.dict(release.os.environ, {}, clear=True):
                with self.assertRaisesRegex(ReleaseError, "为空"):
                    release.resolve_signing_env(empty)
            with patch.dict(release.os.environ, {}, clear=True):
                with self.assertRaisesRegex(ReleaseError, "找不到指定的签名私钥"):
                    release.resolve_signing_env(Path(td) / "missing.key")

    def test_local_build_and_publish_verifies_before_push(self):
        repo, version, head, resume, remote_tag = self.preflight()
        old = remote_refs(self.root)["refs/heads/main"]
        nsis = self.root / "src-tauri/target/release/bundle/nsis"
        nsis.mkdir(parents=True)
        (self.root / ".gitignore").write_text("src-tauri/target/\n")
        git(self.root, "add", ".gitignore")
        git(self.root, "commit", "-m", "ignore target")
        head = git(self.root, "rev-parse", "HEAD")
        stale_exe = nsis / "FileLane_0.1.3_x64-setup.exe"
        stale_sig = nsis / "FileLane_0.1.3_x64-setup.exe.sig"
        stale_exe.write_bytes(b"old")
        stale_sig.write_text("old")
        order = []
        seen_env = {}
        def fake_run(*args, **kwargs):
            seen_env.update(kwargs.get("extra_env") or {})
            order.append("build")
        with patch("release.shutil.which", return_value="bun"), \
             patch("release.run", side_effect=fake_run), \
             patch("ci_release.prepare_stage", side_effect=lambda *a: order.append("verify")), \
             patch("release.push_tag", wraps=release.push_tag) as push, \
             patch("ci_release.staged_publish", side_effect=lambda *a: (order.append("publish"), "https://release")[1]):
            url = release.local_build_and_publish(
                self.root, repo, version, head, resume, remote_tag,
                {"TAURI_SIGNING_PRIVATE_KEY_PATH": "fixture.key", "TAURI_SIGNING_PRIVATE_KEY_PASSWORD": ""},
            )
        self.assertEqual(url, "https://release")
        self.assertEqual(order, ["build", "verify", "publish"])
        self.assertEqual(seen_env.get("CARGO_INCREMENTAL"), "1")
        self.assertFalse(stale_exe.exists())
        self.assertFalse(stale_sig.exists())
        push.assert_called_once()
        self.assertNotEqual(remote_refs(self.root)["refs/heads/main"], old)

    def test_local_build_failure_never_pushes_tag(self):
        repo, version, head, resume, remote_tag = self.preflight()
        old = remote_refs(self.root)["refs/heads/main"]
        with patch("release.shutil.which", return_value="bun"), \
             patch("release.run", side_effect=ReleaseError("build failed")), \
             patch("ci_release.staged_publish") as publish:
            with self.assertRaisesRegex(ReleaseError, "build failed"):
                release.local_build_and_publish(self.root, repo, version, head, resume, remote_tag, {})
        publish.assert_not_called()
        refs = remote_refs(self.root)
        self.assertEqual(refs["refs/heads/main"], old)
        self.assertIsNone(tag_sha(refs, "v0.1.4"))

    def test_streaming_run_flushes_live_and_reports_error_tail(self):
        import io
        import sys
        from release_common import run
        buf = io.StringIO()
        with patch.object(sys, "stdout", buf):
            run(self.root, [sys.executable, "-c", "print('line1'); print('line2')"],
                show=True, stream=True)
        self.assertEqual(buf.getvalue().splitlines(), ["line1", "line2"])
        with self.assertRaisesRegex(ReleaseError, "boom"):
            run(self.root, [sys.executable, "-c", "import sys; print('boom', file=sys.stderr); sys.exit(2)"],
                show=False, stream=True)

    def test_format_ci_progress_shows_active_step_and_elapsed(self):
        view = {"jobs": [{"steps": [
            {"name": "Checkout", "status": "completed"},
            {"name": "Build signed Windows installer", "status": "in_progress"},
            {"name": "Publish", "status": "queued"},
        ]}]}
        self.assertEqual(
            release.format_ci_progress(view, 75),
            "[1m15s] GitHub 构建中 [2/3] Build signed Windows installer",
        )
        self.assertIn("排队", release.format_ci_progress({}, 5))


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

    def test_ci_never_overwrites_conflicting_draft(self):
        name = asset_names("0.1.4")[0]
        draft = dict(id=14, tag_name="v0.1.4", draft=True, prerelease=False,
                     assets=[dict(id=7, name=name, state="uploaded", size=3)])
        with tempfile.TemporaryDirectory() as td:
            path = Path(td)
            (path / name).write_bytes(b"new")
            with patch("ci_release.release_info", return_value=draft), \
                 patch("release_draft.read", return_value=draft), \
                 patch("release_draft.download", side_effect=lambda r, repo, a, p: p.write_bytes(b"old")), \
                 patch("release_draft.upload") as upload, patch("release_draft.publish") as publish:
                with self.assertRaisesRegex(ReleaseError, "不同"):
                    ci_release.staged_publish(path, "r", "v0.1.4", "0.1.4", "sha", path)
                upload.assert_not_called()
                publish.assert_not_called()

    def test_ci_complete_pinned_transaction_when_draft_is_invisible_by_tag(self):
        """Invisible on tag/list, GET by ID 404s once, and an asset listing lags."""
        import release_draft
        from types import SimpleNamespace
        version, tag, sha, ident = "0.1.7", "v0.1.7", "c" * 40, 71
        names = asset_names(version)
        repo = "sinnyun/FileLane"
        base = f"repos/{repo}/releases"
        endpoint = f"https://uploads.github.com/{base}/{ident}/assets"
        draft = dict(id=ident, tag_name=tag, draft=True, prerelease=False,
                     assets=[], upload_url=endpoint + "{?name,label}", html_url="https://release")
        state = dict(first_read=True, lag=True, public_lag=True, verified=False, created=0, downloads=[])
        def response(row=None, code=0):
            return SimpleNamespace(returncode=code, stdout=json.dumps(row), stderr="HTTP 404" if code else "")
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            for n in names:
                (root / n).write_bytes(b"\x00\xff" + n.encode() + b"\r\n")
            def mutation(path, *args):
                self.assertEqual(path, root)
                _, _, verb, target, *fields = args
                if verb == "POST" and target == base:
                    self.assertIn("draft=true", fields)
                    self.assertIn("target_commitish=" + sha, fields)
                    state["created"] += 1
                    return dict(draft)
                if verb == "POST" and target.startswith(endpoint + "?name="):
                    n = target.split("=", 1)[1]
                    file = Path(fields[fields.index("--input") + 1])
                    self.assertEqual(file, root / n)
                    self.assertIn("Content-Length: " + str(file.stat().st_size), fields)
                    a = dict(id=100 + len(draft["assets"]), name=n, size=file.stat().st_size, state="uploaded")
                    draft["assets"].append(a)
                    return a
                self.assertEqual((verb, target), ("PATCH", base + "/" + str(ident)))
                self.assertEqual(set(fields), {"-F", "draft=false", "-f", "make_latest=true"})
                self.assertTrue(state["verified"])
                self.assertCountEqual(state["downloads"], names)
                draft["draft"] = False
                return dict(draft)
            def read_id(path, *args, **kwargs):
                self.assertEqual(args[0:2], ("api", base + "/" + str(ident)))
                if state["first_read"]:
                    state["first_read"] = False
                    return response(code=1)
                if state["lag"] and len(draft["assets"]) == 3:
                    state["lag"] = False
                    return response(dict(draft, assets=draft["assets"][:1]))
                return response(draft)
            def lookup(*args):
                if draft["draft"]:
                    return None  # would incorrectly cause an immediate failure on old code
                if state["public_lag"]:
                    state["public_lag"] = False
                    return None
                return dict(draft)
            def binary(command, **kwargs):
                self.assertEqual(command[:2], ["gh", "api"])
                self.assertIn("Accept: application/octet-stream", command)
                a = next(a for a in draft["assets"] if command[2] == base + "/assets/" + str(a["id"]))
                kwargs["stdout"].write((root / a["name"]).read_bytes())
                state["downloads"].append(a["name"])
                return SimpleNamespace(returncode=0, stderr=b"")
            def latest(path, *args, **kwargs):
                self.assertEqual(args, ("api", base + "/latest"))
                return response({"tag_name": "v0.1.4" if draft["draft"] else tag})
            def verify(path, temp, v, r):
                self.assertEqual((v, r), (version, repo))
                for n in names:
                    self.assertEqual((temp / n).read_bytes(), (root / n).read_bytes())
                state["verified"] = True
            with patch("ci_release.release_info", side_effect=lookup) as by_tag, \
                 patch("release_draft.json_gh", side_effect=mutation), \
                 patch("release_draft.gh", side_effect=read_id), \
                 patch("release_draft.subprocess.run", side_effect=binary), \
                 patch("ci_release.gh", side_effect=latest), \
                 patch("ci_release.verify_bundle", side_effect=verify), \
                 patch("ci_release.remote_refs", return_value={f"refs/tags/{tag}":sha}), \
                 patch("release_draft.time.sleep"):
                ci_release.staged_publish(root, repo, tag, version, sha, root)
                self.assertEqual(by_tag.call_count, 3)  # initial discovery, delayed public read, public read
            self.assertEqual(state["created"], 1)
            self.assertFalse(draft["draft"])

    def test_draft_auth_denial_does_not_retry_or_recreate(self):
        from types import SimpleNamespace
        import release_draft
        with patch("release_draft.gh", return_value=SimpleNamespace(returncode=1, stderr="HTTP 403")) as read, \
             patch("release_draft.time.sleep") as sleep:
            with self.assertRaisesRegex(ReleaseError, "HTTP 403"):
                release_draft.read(Path("."), "r", 77, "v1.0.0")
            read.assert_called_once()
            sleep.assert_not_called()

    def test_draft_identity_mismatch_and_id_replacement_fail_closed(self):
        import release_draft
        from types import SimpleNamespace
        tag = "v1.0.0"
        asset = dict(id=2,name="x",size=1,state="uploaded")
        row = dict(id=77,tag_name=tag,draft=True,prerelease=False,assets=[asset])
        for changed, pattern in [(dict(row, tag_name="v2.0.0"), "标签"),
                                 (dict(row, id=78), "身份"), (row, "ID")]:
            with self.subTest(changed=changed), patch("release_draft.gh", return_value=SimpleNamespace(
                    returncode=0, stdout=json.dumps(changed), stderr="")):
                with self.assertRaisesRegex(ReleaseError, pattern):
                    release_draft.read(Path("."), "r", 77, tag, {"x": dict(asset, id=1)})

    def test_draft_create_mutation_is_not_replayed_on_uncertain_result(self):
        with patch("ci_release.release_info", return_value=None), \
             patch("release_draft.json_gh", side_effect=ReleaseError("network response lost")) as create:
            with self.assertRaisesRegex(ReleaseError, "response lost"):
                ci_release.staged_publish(Path("."), "r", "v1.0.0", "1.0.0", "sha", Path("."))
            create.assert_called_once()

    def test_draft_unknown_or_duplicate_assets_are_rejected(self):
        import release_draft
        a = dict(name="ok", id=1, size=5, state="uploaded")
        for records in ([dict(a, name="unrelated")], [a, dict(a,id=2)], [dict(a, state="starter")]):
            with self.subTest(records=records), self.assertRaises(ReleaseError):
                release_draft.index_assets({"assets": records}, {"ok"})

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

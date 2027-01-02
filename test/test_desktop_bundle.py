import json
from pathlib import Path
import tempfile
from threading import Event
import unittest
from unittest.mock import patch
import zipfile

from core import desktop_update_payload, updater
from scripts.desktop_first_run import expand
from desktop_bundle_fixture import release
from web.platform.server import desktop_bundle as fmt


class DesktopBundleTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.first, self.start = release(self.root, fmt.FIRST)
        self.full = self.root / fmt.filename(fmt.FIRST, "full")
        self.app = self.root / "Cowork"
        with zipfile.ZipFile(self.full) as source:
            source.extractall(self.root)
        expand(self.app, lambda *_: None)

    def prepare(self, archive, version=fmt.FIRST):
        return updater.prepare_desktop_local(str(archive), str(self.root / "cache"), version, None, Event(), None,
                                             install_dir=str(self.app))

    def test_bootstrap_resumes_repair_preserves_untracked_files(self):
        self.assertEqual(set(self.start["packages"]), {"full"})
        (self.app / "my-file").write_bytes(b"untracked")
        (self.app / fmt.INVENTORY).unlink()
        expand(self.app, lambda *_: None)
        self.assertEqual(fmt.file_hash(self.app / fmt.DSH), self.first["files"][fmt.DSH][1])
        (self.app / "cowork-app.exe").write_bytes(b"corrupt")
        with self.assertRaisesRegex(ValueError, "空目录"):
            expand(self.app, lambda *_: None)
        (self.app / fmt.INVENTORY).write_bytes(b"invalid")
        result = self.prepare(self.full)
        self.assertEqual(result["package_kind"], "full")
        self.assertEqual(result["package_size"], self.full.stat().st_size)
        self.assertTrue(result["manifest_verified"])
        self.assertEqual(result["change_summary"]["deleted"], 0)
        self.assertEqual((Path(result["staged_app_dir"]) / "cowork-app.exe").read_bytes(), b"runtime")
        self.assertEqual((self.app / "cowork-app.exe").read_bytes(), b"corrupt")

    def test_one_delta_accepts_skipped_and_intermediate_versions_including_reverts(self):
        second, _ = release(self.root, "5.5.2", previous=self.first, edit=True)
        third, metadata = release(self.root, "5.5.3", previous=second)
        delta = self.root / metadata["packages"]["incremental"]["filename"]
        self.assertLess(delta.stat().st_size, self.full.stat().st_size // 4)
        with zipfile.ZipFile(delta) as source:
            update = fmt.Bundle(source)
            self.assertFalse({fmt.DSH, fmt.DSH_META} & update.inventory.keys())
            self.assertFalse(update.index["inner"])
        with self.assertRaisesRegex(updater.UpdaterError, "5.5.1"):
            self.prepare(delta, "5.5.0")
        for version in (fmt.FIRST, "5.5.2"):
            if version != fmt.FIRST:
                with zipfile.ZipFile(self.root / fmt.filename(version, "full")) as archive:
                    archive.extractall(self.root / "middle")
                self.app = self.root / "middle" / "Cowork"
                expand(self.app, lambda *_: None)
            (self.app / fmt.DSH).write_bytes(b"keep the existing offline archive")
            result = self.prepare(delta, version)
            self.assertEqual(result["package_kind"], "incremental")
            self.assertTrue(result["manifest_verified"])
            desktop_update_payload.verify_prepared(str(self.app), result, payload=True)
            stage = Path(result["staged_app_dir"])
            paths = json.loads(Path(result["change_plan_path"]).read_bytes())
            self.assertEqual([op["path"] for op in paths["deleted"]], [] if version == fmt.FIRST else ["removed.txt"])
            self.assertEqual((stage / "version.txt").read_text(), "5.5.3")
            self.assertFalse((stage / fmt.DSH).exists())
            self.assertEqual((self.app / fmt.DSH).read_bytes(), b"keep the existing offline archive")
            if version != fmt.FIRST:
                self.assertEqual(fmt.file_hash(stage / "resources/app.asar"), third["files"]["resources/app.asar"][1])
                self.assertTrue((stage / "original.txt").exists())

    def test_bad_base_or_digest_never_changes_live_files(self):
        _, metadata = release(self.root, "5.5.2", previous=self.first, edit=True)
        delta = self.root / metadata["packages"]["incremental"]["filename"]
        (self.app / "resources/app.asar").write_bytes(b"unexpected")
        with self.assertRaisesRegex(updater.UpdaterError, "完整安装包"):
            self.prepare(delta)
        self.assertEqual((self.app / "version.txt").read_text(), fmt.FIRST)
        self.assertEqual((self.app / "resources/app.asar").read_bytes(), b"unexpected")
        metadata["packages"]["incremental"]["sha256"] = "0" * 64
        (self.root / fmt.MANIFEST).write_bytes(fmt.encode(metadata))
        with self.assertRaisesRegex(updater.UpdaterError, "配套更新清单"):
            self.prepare(delta)

    def test_v2_online_defaults_to_incremental_and_explicit_full_is_independent(self):
        _, metadata = release(self.root, "5.5.2", previous=self.first, edit=True)
        config = dict(public_base_url="https://updates.example", github_releases_url="https://github.example",
                      manifest_schema=2)
        with patch.object(updater, "is_windows", return_value=True), patch.object(updater.requests, "get") as get:
            get.return_value.__enter__.return_value.json.return_value = metadata
            for source, suffix in (("github", fmt.MANIFEST), ("public", "desktop-windows-x64/latest-v2.json")):
                record = updater.fetch_latest_release(layout="electron", source_config=config, source=source)
                self.assertTrue(get.call_args.args[0].endswith(suffix))
                for kind in ("incremental", "full"):
                    item = updater.select_release_asset(record, layout="electron", full=kind == "full")
                    self.assertEqual(item.package_kind, kind)
                    self.assertEqual(item.size, metadata["packages"][kind]["size"])
                    self.assertEqual(item.digest, "sha256:" + metadata["packages"][kind]["sha256"])

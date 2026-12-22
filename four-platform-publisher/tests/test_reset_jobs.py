import hashlib
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import publish_all as jobs


class ResetJobs(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="四平台 重置 ")
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name) / "jobs"
        self.key = "a" * 64
        self.folder = self.root / self.key
        self.summary = self.folder / "summary.json"
        self.archives = self.root.parent / "reset-archive"
        self.all = list(jobs.CHANNELS)

    def reset(self, platforms, **kwargs):
        return jobs.reset_job(self.key, platforms, root=self.root, **kwargs)

    def seed(self):
        self.folder.mkdir(parents=True, exist_ok=True)
        channels = {}
        states = ("clicked", "prepared", "in_progress", "received")
        for p, state in zip(self.all, states):
            receipt = self.folder / (p + "-" + "c" * 32 + ".json")
            channels[p] = dict(state=state, fingerprint="original", receipt=str(receipt), prepare=False)
            if state != "in_progress":
                receipt.write_bytes(b"{}")
        for name in ("tencent-review", "douyin-editor-repair.json", "confirmed-kuaishou",
                     "confirmed-tencent", "tencent-old.json", "bilibili-older.json"):
            (self.folder / name).write_text(name, encoding="utf-8")
        channels["tencent"]["previous_receipt"] = str(self.folder / "tencent-old.json")
        data = dict(schema="social-publish/1", video_sha256=self.key, summary=str(self.summary),
                    channels=channels, received=1, prepared=1, clicked=1)
        self.summary.write_text(json.dumps(data, ensure_ascii=False) + "\n", encoding="utf-8")
        return data

    def snapshot(self):
        return {f.name: f.read_bytes() for f in self.folder.iterdir()}

    def test_subset_resets_only_selected_and_preserves_original_bytes(self):
        seed = self.seed()
        other = self.root / ("b" * 64)
        other.mkdir()
        (other / "confirmed-douyin").touch()
        (self.folder / "douyin-source.mp4").touch()
        before = self.snapshot()
        result = self.reset(["douyin", "kuaishou"], expected_summary=jobs.digest(self.summary))
        self.assertEqual(json.loads(json.dumps(result))["cleared"], ["douyin", "kuaishou"])
        backup = Path(result["archive"])
        self.assertEqual(backup.parent, self.archives)
        names = {"summary.json", "douyin-editor-repair.json", "confirmed-kuaishou"}
        names.update(Path(seed["channels"][p]["receipt"]).name for p in result["cleared"])
        self.assertEqual({f.name: f.read_bytes() for f in backup.iterdir()},
                         {name: before[name] for name in names})
        after = self.snapshot()
        info = json.loads(after.pop("summary.json"))
        self.assertEqual(after, {k: v for k, v in before.items() if k not in names})
        self.assertEqual(info["channels"], {p: seed["channels"][p] for p in ("tencent", "bilibili")})
        self.assertEqual((info["clicked"], info["prepared"], info["received"]), (0, 0, 1))
        self.assertTrue((other / "confirmed-douyin").exists())
        self.assertEqual(self.reset(["douyin"]), {"cleared": [], "archive": None})
        second = self.reset(["tencent"])
        self.assertNotEqual(result["archive"], second["archive"])
        self.assertEqual(set(jobs.inspect_job(self.summary, self.key)["channels"]), {"bilibili"})
        self.assertEqual(jobs.manual_posts(self.folder), {})
        self.assertEqual({f.name for f in Path(second["archive"]).iterdir()},
                         {"summary.json", "tencent-old.json", "tencent-review", "confirmed-tencent"})

    def test_reset_all_and_restore(self):
        self.seed()
        before = self.snapshot()
        result = self.reset(self.all)
        self.assertEqual(result["cleared"], self.all)
        self.assertEqual(set(self.snapshot()), {"summary.json"})
        info = jobs.inspect_job(self.summary, self.key)
        self.assertEqual(info["channels"], {})
        self.assertEqual((info["received"], info["clicked"], info["prepared"]), (0, 0, 0))
        for f in Path(result["archive"]).iterdir():
            f.replace(self.folder / f.name)
        self.assertEqual(self.snapshot(), before)

    def test_missing_empty_and_orphaned(self):
        empty = hashlib.sha256(b"").hexdigest()
        noop = {"cleared": [], "archive": None}
        self.assertEqual(self.reset(self.all, expected_summary=empty), noop)
        self.assertFalse(self.folder.exists())
        self.folder.mkdir()
        self.assertEqual(self.reset(self.all), noop)
        self.assertFalse(self.archives.exists())
        (self.folder / "confirmed-bilibili").touch()
        (self.folder / "douyin-old.json").touch()
        result = self.reset(["bilibili", "douyin", "tencent"], expected_summary=empty)
        self.assertEqual(result["cleared"], ["bilibili", "douyin"])
        self.assertEqual(self.snapshot(), {})
        self.assertEqual({f.name for f in Path(result["archive"]).iterdir()},
                         {"confirmed-bilibili", "douyin-old.json"})

    def test_stale_confirmation_and_busy_lock_do_not_modify_records(self):
        with self.assertRaisesRegex(RuntimeError, "变化"):
            self.reset(self.all, expected_summary="a" * 64)
        self.seed()
        expected = jobs.digest(self.summary)
        self.summary.write_bytes(self.summary.read_bytes() + b" ")
        before = self.snapshot()
        with self.assertRaisesRegex(RuntimeError, "变化"):
            self.reset(self.all, expected_summary=expected)
        with jobs.exclusive(self.root), self.assertRaisesRegex(RuntimeError, "另一个"):
            self.reset(self.all)
        self.assertFalse(self.archives.exists())
        self.assertEqual(self.snapshot(), before)

    def test_invalid_arguments(self):
        for key in ("../" + "a" * 61, "a" * 63, "a" * 64 + "\n", "g" * 64, None):
            with self.assertRaises(ValueError):
                jobs.reset_job(key, self.all, root=self.root)
        for platforms in (None, [], "douyin", ["../"], [[]], ["tencent", "tencent"], ["douyin", "other"]):
            with self.assertRaises(ValueError):
                self.reset(platforms)
        with self.assertRaises(ValueError):
            self.reset(self.all, expected_summary="invalid")
        self.assertFalse(self.root.exists())

    def test_bad_summary_and_cross_platform_pointer(self):
        data = self.seed()
        for invalid in [dict(data, video_sha256="b" * 64), {}, []]:
            jobs.write_json(self.summary, invalid)
            with self.assertRaises(RuntimeError):
                self.reset(self.all)
        for target in (self.folder / ".." / "douyin-outside.json", self.folder / "tencent-old.json"):
            data["channels"]["douyin"]["receipt"] = str(target)
            jobs.write_json(self.summary, data)
            with self.assertRaises(RuntimeError):
                self.reset(["tencent"])
        self.assertFalse(self.archives.exists())

    def test_symlinks_and_hardlinks_are_rejected(self):
        outside = self.root.parent / "outside"
        outside.mkdir()
        self.root.symlink_to(outside, target_is_directory=True)
        with self.assertRaises(RuntimeError):
            self.reset(self.all)
        self.root.unlink()
        self.root.mkdir()
        self.folder.symlink_to(outside, target_is_directory=True)
        with self.assertRaises(RuntimeError):
            self.reset(self.all)
        self.folder.unlink()
        self.seed()
        for path in (self.root / ".chrome.lock", self.summary, self.folder / "confirmed-tencent",
                     self.folder / "douyin-x.json", self.archives):
            original = path.read_bytes() if path.is_file() else None
            path.unlink(missing_ok=True)
            path.symlink_to(outside, target_is_directory=True)
            with self.assertRaises(RuntimeError):
                self.reset(self.all)
            path.unlink()
            if original is not None:
                path.write_bytes(original)
        self.assertEqual(list(outside.iterdir()), [])
        os.link(self.summary, outside / "copy")
        with self.assertRaises(RuntimeError):
            self.reset(self.all)
        self.assertFalse(self.archives.exists())

    def test_commit_failure_rolls_back_receipts_and_markers(self):
        self.seed()
        before = self.snapshot()
        with patch.object(jobs, "write_json", side_effect=OSError("offline test")), self.assertRaises(OSError):
            self.reset(self.all)
        self.assertEqual(self.snapshot(), before)


if __name__ == "__main__":
    unittest.main()

"""Offline manual reconciliation from a synthetic interrupted form and original receipt."""
from contextlib import redirect_stdout, redirect_stderr
from pathlib import Path
import io
import json
import os
import tempfile
import unittest
from unittest.mock import patch

import publish_all as jobs


class ManualSync(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="人工确认 ")
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.root = self.base / "jobs"
        self.video = self.base / "offline.mp4"
        self.video.write_bytes(b"offline video fixture")
        self.key = jobs.digest(self.video)
        self.folder = self.root / self.key
        self.summary = self.folder / "summary.json"
        self.marker = self.folder / "confirmed-kuaishou"
        self.payload = dict(video=str(self.video), sha256=self.key)
        self.calls = []

    def run_job(self, platforms=("kuaishou",), mode="prepare", **patches):
        targets = {p: dict(title="人工确认离线测试", desc="情景短剧", aiGenerated=True, tags=[]) for p in platforms}
        args, commands = jobs.desktop(dict(self.payload, mode=mode, targets=targets))
        def fake(cmd):
            self.calls.append(cmd.platform)
            data = dict(ok=False, submitted=False, err="ai_declaration_unverified",
                        confirmation_required=True, stage="ai_declaration",
                        ai_required=True, fields=dict(video_ready=True, ai_declared=False))
            if cmd.platform != "douyin":
                data.update(receipt_version=2, ai_attempted=True, upload_attempted=True)
            jobs.write_json(cmd.receipt, dict(data, **patches))
        with redirect_stderr(io.StringIO()):
            return jobs.execute(args, commands, fake, root=self.root)

    def confirm(self, platform="kuaishou", status="reviewing", **kwargs):
        kwargs.setdefault("expected_summary", jobs.digest(self.summary))
        return jobs.confirm_manual(self.key, platform, status, root=self.root, **kwargs)

    def snapshot(self):
        return {f.name: f.read_bytes() for f in self.folder.iterdir()}

    def test_published_observation_retained_apart_from_receipt_and_recording_time(self):
        self.run_job()
        before = self.snapshot()
        observed = dict(published_at="2026-12-16T09:36+08:00", duration_seconds=30)
        for invalid in [dict(observed, duration_seconds=True), dict(observed, duration_seconds=0),
                        dict(observed, published_at="2026-12-16T09:36"), dict(observed, work_id="guess")]:
            with self.assertRaises(ValueError):
                self.confirm(status="published", reported=invalid)
        with self.assertRaises(ValueError):
            self.confirm(status="reviewing", reported=observed)
        self.assertEqual(before, self.snapshot())
        saved = self.confirm(status="published", reported=observed)
        self.assertEqual(saved["reported"], observed)
        self.assertEqual(self.run_job()["manual"]["kuaishou"]["reported"], observed)
        self.assertEqual(self.calls, ["kuaishou"])
        self.assertEqual(before, {n: b for n, b in self.snapshot().items() if n != self.marker.name})

    def test_reviewing_retains_automation_receipt_and_no_duplicate(self):
        entry = self.run_job()["channels"]["kuaishou"]
        self.assertTrue(entry["prepare"])
        self.assertEqual(entry["state"], "confirmation_required")
        before = self.snapshot()
        record = self.confirm(expected_receipt=entry["receipt_sha256"])
        self.assertEqual(record, json.loads(self.marker.read_bytes()))
        self.assertEqual(record["receipt"], Path(entry["receipt"]).name)
        self.assertEqual(record["receipt_sha256"], jobs.digest(Path(entry["receipt"])))
        self.assertEqual(record["summary_sha256"], jobs.digest(self.summary))
        self.assertEqual(record["prior_state"], "confirmation_required")
        self.assertEqual(record["status"], "reviewing")
        self.assertNotIn("accepted", record)
        self.assertNotIn("work_id", record)
        self.assertEqual(before, {n: b for n, b in self.snapshot().items() if n != self.marker.name})
        after = self.snapshot()
        with self.assertRaises(RuntimeError):
            self.confirm(status="published")
        for mode in ("prepare", "publish"):
            result = self.run_job(mode=mode)
            self.assertFalse(result["complete"])
            self.assertEqual(result["received"], 0)
            self.assertEqual(result["manual"]["kuaishou"]["status"], "reviewing")
        self.assertEqual(self.calls, ["kuaishou"])
        self.assertEqual(after, self.snapshot())

    def test_status_labels_distinguish_user_from_platform(self):
        self.run_job(["kuaishou", "bilibili"])
        self.run_job(["douyin"], mode="publish")
        for p, status in (("kuaishou", "reviewing"), ("douyin", "published"), ("bilibili", "accepted")):
            self.confirm(p, status)
        self.assertEqual(json.loads(self.summary.read_bytes())["received"], 0)
        with patch.object(jobs, "ROOT", self.root), redirect_stdout(io.StringIO()) as out:
            self.assertEqual(jobs.main(["--status", str(self.video)]), 0)
        result = json.loads(out.getvalue())
        for p, status in (("kuaishou", "reviewing"), ("douyin", "published"), ("bilibili", "accepted")):
            self.assertEqual(result["manual"][p]["source"], "user")
            self.assertEqual(result["manual"][p]["status"], status)
            self.assertIn(jobs.MANUAL_STATUSES[status], result["manual"][p]["detail"])
            self.assertFalse(result["channels"][p]["ai_declared"])

    def test_archive_cannot_unlock_protected_marker_and_other_platform_remains_independent(self):
        self.run_job(["kuaishou", "douyin"])
        self.confirm()
        before = self.snapshot()
        for platforms in (["kuaishou"], list(jobs.CHANNELS)):
            with self.assertRaisesRegex(RuntimeError, "人工确认"):
                jobs.reset_job(self.key, platforms, root=self.root)
            self.assertEqual(before, self.snapshot())
            self.assertFalse((self.base / "reset-archive").exists())
        self.assertEqual(jobs.reset_job(self.key, ["douyin"], root=self.root)["cleared"], ["douyin"])
        self.assertEqual(jobs.manual_posts(self.folder)["kuaishou"]["status"], "reviewing")
        self.run_job(("kuaishou", "tencent"))
        self.assertEqual(self.calls, ["douyin", "kuaishou", "tencent"])
        self.assertEqual(self.marker.read_bytes(), before[self.marker.name])

    def test_tencent_review_cannot_reopen_or_rebind(self):
        self.run_job(["tencent"])
        self.confirm("tencent", "accepted")
        before = self.snapshot()
        with patch.object(jobs.subprocess, "run") as run, self.assertRaisesRegex(ValueError, "人工确认"):
            jobs.review_tencent(self.payload, root=self.root)
        run.assert_not_called()
        self.assertEqual(self.snapshot(), before)

    def test_busy_stale_missing_and_wrong_platform_fail_closed(self):
        entry = self.run_job()["channels"]["kuaishou"]
        before = self.snapshot()
        with jobs.exclusive(self.root), self.assertRaises(RuntimeError):
            self.confirm()
        for kwargs in ({"expected_summary": "0"*64}, {"expected_receipt": "0"*64},
                       {"platform": "bilibili"}, {"platform": "invalid"}, {"expected_summary": None},
                       {"status": "draft"}, {"status": []}):
            with self.assertRaises((ValueError, RuntimeError)):
                self.confirm(**kwargs)
        self.assertEqual(self.snapshot(), before)
        raw = Path(entry["receipt"])
        raw.write_bytes(raw.read_bytes()+b" ")
        with self.assertRaises(RuntimeError):
            self.confirm()
        raw.unlink()
        with self.assertRaises(RuntimeError):
            self.confirm()
        self.assertFalse(self.marker.exists())

    def test_cross_platform_path_links_and_spoofed_receipts_blocked(self):
        entry = self.run_job(["kuaishou", "douyin"])["channels"]
        original = json.loads(self.summary.read_bytes())
        changed = json.loads(self.summary.read_bytes())
        changed["channels"]["kuaishou"]["receipt"] = entry["douyin"]["receipt"]
        jobs.write_json(self.summary, changed)
        with self.assertRaises(RuntimeError):
            self.confirm()
        jobs.write_json(self.summary, original)
        original_path = Path(entry["kuaishou"]["receipt"])
        target = self.base / "original"
        original_path.replace(target)
        original_path.symlink_to(target)
        with self.assertRaises(RuntimeError):
            self.confirm()
        original_path.unlink()
        os.link(target, original_path)
        with self.assertRaises(RuntimeError):
            self.confirm()
        self.assertFalse(self.marker.exists())

    def test_failed_commit_leaves_all_bytes_unchanged(self):
        self.run_job()
        before = self.snapshot()
        with patch.object(jobs.os, "link", side_effect=OSError("fixture")), self.assertRaises(OSError):
            self.confirm()
        self.assertEqual(self.snapshot(), before)

    def test_corrupt_marker_or_changed_evidence_still_protected(self):
        item = self.run_job()["channels"]["kuaishou"]
        record = self.confirm()
        for raw in (b"{", json.dumps(dict(record, video_sha256="f"*64)).encode(),
                    json.dumps(dict(record, platform="tencent")).encode()):
            self.marker.write_bytes(raw)
            self.assertEqual(jobs.manual_posts(self.folder)["kuaishou"]["state"], "uncertain")
            with self.assertRaises(RuntimeError):
                jobs.reset_job(self.key, ["kuaishou"], root=self.root)
        jobs.write_json(self.marker, record)
        original = self.summary.read_bytes()
        changed = json.loads(original)
        changed["channels"]["kuaishou"]["fingerprint"] = "new"
        jobs.write_json(self.summary, changed)
        self.assertEqual(jobs.manual_posts(self.folder)["kuaishou"]["state"], "uncertain")
        self.summary.write_bytes(original)
        Path(item["receipt"]).write_bytes(b"{}")
        self.assertEqual(jobs.manual_posts(self.folder)["kuaishou"]["state"], "uncertain")
        self.run_job()
        self.assertEqual(self.calls, ["kuaishou"])

    def test_preupload_failure_cannot_be_claimed_as_completed_form(self):
        self.run_job(upload_attempted=False, ai_attempted=False, stage="file_control",
                     err="existing_draft", fields=None)
        with self.assertRaises(RuntimeError):
            self.confirm()
        self.assertFalse(self.marker.exists())

    def test_native_without_tool_receipt_protects_original_and_never_counts_automated_success(self):
        self.run_job()
        old = self.snapshot()
        kwargs = dict(title="原生页投稿", expected_summary=jobs.digest(self.summary),
                      expected_receipt="", root=self.root)
        with self.assertRaises(RuntimeError):
            jobs.confirm_native(self.key, "bilibili", "published", **dict(kwargs, expected_summary="0"*64))
        b = jobs.confirm_native(self.key, "bilibili", "published", **kwargs)
        self.assertNotIn("receipt", b)
        self.assertEqual(jobs.manual_posts(self.folder)["bilibili"]["status"], "published")
        self.assertEqual(old, {k:v for k,v in self.snapshot().items() if k in old})
        with self.assertRaises(RuntimeError):
            jobs.reset_job(self.key, list(jobs.CHANNELS), root=self.root)
        self.assertNotIn("bilibili", json.loads(self.summary.read_bytes())["channels"])
        self.assertEqual(self.calls, ["kuaishou"])

    def test_independent_native_post_after_dedup_interruption_and_operator_source(self):
        self.run_job(("tencent",), upload_attempted=False, stage="dedup", err="not_submitted",
                     submitted=False, fields=None, detail="作品编号异常", ai_attempted=False)
        item = json.loads(self.summary.read_bytes())["channels"]["tencent"]
        before = self.snapshot()
        rec = jobs.confirm_native(self.key, "tencent", "listed", title="同源短剧",
                                  expected_summary=jobs.digest(self.summary), root=self.root,
                                  expected_receipt=item["receipt_sha256"])
        self.assertEqual(rec["status"], "listed")
        mark = self.folder / "confirmed-tencent"
        rec.update(source="operator",verified_by="Computer Use")
        mark.write_text(json.dumps(rec))
        actual = jobs.manual_posts(self.folder)["tencent"]
        self.assertEqual(actual["source"], "operator")
        self.assertEqual(actual["status"], "listed")
        self.assertTrue(actual["protected"])
        for mode in ("prepare", "publish"):
            out = self.run_job(("tencent",),mode)
            self.assertEqual(out["received"],0)
            self.assertFalse(out["complete"])
        self.assertEqual(self.calls, ["tencent"])
        self.assertEqual(before, {k:v for k,v in self.snapshot().items() if k in before})
        Path(item["receipt"]).write_bytes(b"{}")
        bad = jobs.manual_posts(self.folder)["tencent"]
        self.assertEqual(bad["state"], "uncertain")
        self.assertTrue(bad["protected"])

    def test_ai_substep_survives_summary_without_unbounded_text(self):
        item = self.run_job(ai_step="readback", ai_reason="控件仍为占位文字",
                            ai_trace=["locate", "open", "choose", "readback", 42])["channels"]["kuaishou"]
        self.assertEqual(item["stage"], "ai_declaration")
        self.assertEqual(item["ai_step"], "readback")
        self.assertEqual(item["ai_reason"], "控件仍为占位文字")
        self.assertEqual(item["ai_trace"], ["locate", "open", "choose", "readback"])
        self.assertEqual(jobs.inspect_job(self.summary, self.key)["channels"]["kuaishou"], item)


if __name__ == "__main__":
    unittest.main()

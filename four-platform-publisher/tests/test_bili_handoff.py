"""Offline desktop → CLI → proof checks for Bilibili handoff and resumability."""
import asyncio
import base64
import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import publish_all as jobs
import sau_cli
from sau_commands.arguments import validate_copy
from uploader import opencli_backend as bridge


# Real 4×3 PNG, locally generated. No user file is read by these tests.
PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAADElEQVR4nGNgIAoAAAAnAAHKRxGqAAAAAElFTkSuQmCC")
NAME = "人工智能"
TITLE = "发票为什么差点付两次？"
TAGS = ["财务风控", "AI落地", "企业AI转型", "人工智能", "发票"]


def bili_image(root):
    file = root / "横封面.png"
    file.write_bytes(PNG)
    return str(file)


def bili_fields():
    return dict(cover_pending=False,
                cover=dict(verified=True, ratio="4:3", sha256=hashlib.sha256(PNG).hexdigest()),
                requested_category=NAME, actual_category=NAME, category_verified=True, tid_verified=False)


class BiliHandoff(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.video = self.root / "离线成片.mp4"
        self.video.write_bytes(b"offline simulated video")
        self.key = jobs.digest(self.video)
        self.image = bili_image(self.root)
        self.target = dict(title=TITLE, tags=TAGS, desc="AI 情景剧，金额和单据均为剧情设定。", aiGenerated=True)
        self.calls = []

    def plan(self, mode="prepare", **values):
        return jobs.desktop(dict(video=str(self.video), sha256=self.key, mode=mode,
                                 targets={"bilibili": dict(self.target, **values)}))

    def dispatch_once(self, result, **values):
        args, commands = self.plan(**values)

        def simulate(argv, **kw):
            self.calls.append(json.loads(Path(argv[2]).read_text()))
            return bridge.subprocess.CompletedProcess(argv, 0, "RESULT:" + json.dumps(result), "")

        with patch.object(bridge, "find_node", return_value="only-a-mock"), \
                patch.object(bridge.subprocess, "run", side_effect=simulate), \
                contextlib.redirect_stderr(io.StringIO()), contextlib.redirect_stdout(io.StringIO()):
            return jobs.execute(args, commands, lambda cmd: asyncio.run(sau_cli.dispatch(cmd)), root=self.root)

    def test_no_default_or_unrelated_environment_cover_and_dry_warnings(self):
        payload = dict(video=str(self.video), sha256=self.key, mode="dry", targets={"bilibili":self.target})
        with patch.dict(os.environ, BILIBILI_THUMBNAIL=self.image, BILIBILI_TID="249"):
            with patch("sys.stdin", io.StringIO(json.dumps(payload))), contextlib.redirect_stdout(io.StringIO()) as out:
                jobs.main(["--desktop-json"])
            data = json.loads(out.getvalue())
            self.assertEqual(len(data["warnings"]), 2)
            self.assertIs(data["submitted"], False)
            for key in ("tid", "category_name", "thumbnail"):
                self.assertNotIn(key, data["channels"]["bilibili"])
            command = self.plan()[1]["bilibili"]
            self.assertIsNone(command.thumbnail)
            self.assertIsNone(command.tid)
            self.assertFalse(hasattr(command, "category_name"))
            with self.assertRaises(ValueError):
                self.plan(mode="publish", categoryName=NAME)
            with self.assertRaises(ValueError):
                self.plan(mode="publish", landscape=self.image)

    def test_five_tags_and_safe_category_name(self):
        command = self.plan("publish", categoryName="  "+NAME+" ", landscape=self.image)[1]["bilibili"]
        self.assertEqual(command.category_name, NAME)
        self.assertEqual(command.tags.split(","), TAGS)
        self.assertIsNone(command.tid)
        self.assertEqual(command.creation_declaration, "含AI生成内容")
        command = self.plan("publish", tid="249", landscape=self.image)[1]["bilibili"]
        self.assertEqual(command.tid, 249)
        self.assertNotIn("category_name", vars(command))
        with contextlib.redirect_stderr(io.StringIO()):
            for extra in (dict(categoryName=NAME, tid="249"), dict(categoryName="249"),
                          dict(categoryName="人工\n智能"), dict(categoryName="人"*41),
                          dict(categoryName="人\u202e能"), dict(tags=TAGS+["超量"]), dict(tags=TAGS+TAGS[:1])):
                with self.assertRaises((ValueError, SystemExit)):
                    self.plan(**extra)
            for platform in ("tencent", "douyin", "kuaishou", None):
                validate_copy("五个话题可用", ",".join(TAGS), allow_exit=False, upload_platform=platform)
                with self.assertRaises(ValueError):
                    validate_copy("六个话题超限", ",".join(TAGS+["超量"]), allow_exit=False, upload_platform=platform)

    def test_manual_frame_handoff_keeps_ai_and_category_evidence_locked(self):
        fields = dict(bili_fields(), title=TITLE, ai_declared=True, ai_label="含AI生成内容", cover_pending=True)
        fields.pop("cover")
        pending = dict(ok=False, receipt_version=2, stage="cover", err="cover_requires_manual", fields=fields,
                       submitted=False, uploaded=True, upload_attempted=True, ai_attempted=True,
                       confirmation_required=True, detail="在原页选择横向视频帧")
        for _ in range(2):
            report = self.dispatch_once(pending, categoryName=NAME)
            item = report["channels"]["bilibili"]
            self.assertFalse(report["complete"])
            self.assertEqual(report["received"], 0)
            self.assertEqual(item["state"], "confirmation_required")
            self.assertEqual(item["stage"], "cover")
            self.assertEqual(item["actual_category"], NAME)
            self.assertTrue(item["ai_declared"] and item["cover_pending"] and item["category_verified"])
        self.assertEqual(len(self.calls), 1)
        payload = self.calls[0]
        self.assertEqual(payload["categoryName"], NAME)
        self.assertNotIn("tid", payload)
        self.assertEqual(payload["tags"], TAGS)
        self.assertEqual(payload["thumbnail"], "")
        self.assertIs(payload["prepareOnly"], True)

    def test_no_positive_result_without_consistent_requested_and_observed_evidence(self):
        fields = dict(bili_fields(), title=TITLE, ai_declared=True, ai_label="含AI生成内容")
        prepared = dict(ok=True, receipt_version=2, prepared_only=True, stage="ready", submitted=False,
                        uploaded=True, upload_attempted=True, ai_attempted=True, fields=fields)
        bv = "BV1abcdefghj"
        sent = dict(prepared, prepared_only=False, stage="received", submitted=True, accepted=True,
                    verified_in_list=True, bvid=bv, submission_response=dict(success=True,
                    kind="success_notice_and_new_bvid", bvid=bv))
        self.assertEqual(jobs.classify("bilibili", prepared, True, ai_required=True), "prepared")
        self.assertEqual(jobs.classify("bilibili", sent, False, ai_required=True), "received")
        for extra in (dict(actual_category="科技"), dict(category_verified=1), dict(requested_category="科技"),
                      dict(cover_pending=True), dict(cover=None), dict(cover=dict(fields["cover"],ratio="3:4")),
                      dict(requested_tid=249)):
            changed = dict(fields, **extra)
            self.assertEqual(jobs.classify("bilibili", dict(prepared, fields=changed), True, ai_required=True),
                             "confirmation_required")
            self.assertEqual(jobs.classify("bilibili", dict(sent, fields=changed), False, ai_required=True),
                             "uncertain")
        spoof = self.dispatch_once(prepared, categoryName="科技", landscape=self.image)
        item = spoof["channels"]["bilibili"]
        self.assertEqual(item["state"], "confirmation_required")
        self.assertEqual(item["stage"], "category")
        self.assertEqual(item["err"], "category_unverified")
        self.assertTrue(item["ai_declared"])
        self.assertEqual(len(self.calls), 1)

    def test_changed_cover_proof_post_click_never_replayed(self):
        fields = dict(bili_fields(), title=TITLE, ai_declared=True, ai_label="含AI生成内容")
        fields["cover"]["sha256"] = "0"*64
        bv = "BV1abcdefghj"
        result = dict(ok=True, receipt_version=2, stage="received", submitted=True, accepted=True,
                      uploaded=True, upload_attempted=True, ai_attempted=True, fields=fields,
                      verified_in_list=True, bvid=bv, submission_response=dict(success=True,
                      kind="success_notice_and_new_bvid", bvid=bv))
        for _ in range(2):
            report = self.dispatch_once(result, mode="publish", categoryName=NAME, landscape=self.image)
            self.assertEqual(report["channels"]["bilibili"]["state"], "uncertain")
            self.assertEqual(report["received"], 0)
        self.assertEqual(len(self.calls), 1)

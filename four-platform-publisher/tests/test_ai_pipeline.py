"""Synthetic files and fake bridge responses. No Chrome, account or site calls."""
import asyncio
from contextlib import redirect_stderr, redirect_stdout
import hashlib
import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

if __package__:
    from .test_bili_handoff import NAME, bili_fields, bili_image
else:
    from test_bili_handoff import NAME, bili_fields, bili_image
import publish_all as jobs
import sau_cli
from uploader import opencli_backend


OPTIONS = {"douyin": "内容由AI生成", "kuaishou": "内容为AI生成",
           "tencent": "含有AI生成内容", "bilibili": "含AI生成内容"}


class AIPipeline(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.video = self.root / "模拟成片.mp4"
        self.video.write_bytes(b"offline placeholder")
        self.key = jobs.digest(self.video)
        self.folder = self.root / self.key
        self.target = dict(title="模拟情景短剧测试", desc="本视频由 AI 生成，演示场景。", tags=["演示"], aiGenerated=True)
        self.calls = []

    def payload(self, mode="prepare", platforms=jobs.CHANNELS):
        return dict(video=str(self.video), sha256=self.key, mode=mode,
                    targets={p:dict(self.target, categoryName=NAME, landscape=bili_image(self.root))
                             if p=="bilibili" else dict(self.target) for p in platforms})

    def run_job(self, payload, reply):
        args, commands = jobs.desktop(payload)

        def bridge(argv, **kw):
            # Capture the JSON *after* the CLI has validated and serialized it.
            platform = Path(argv[1]).name.split("_")[0]
            data = json.loads(Path(argv[2]).read_text())
            self.calls.append((platform, data))
            result = reply(platform)
            if platform == "bilibili" and result.get("ok"):
                result["fields"].update(bili_fields())
            return SimpleNamespace(stdout="RESULT:" + json.dumps(result), stderr="", returncode=0)

        with patch.object(opencli_backend, "find_node", return_value="offline-placeholder"), \
                patch.object(opencli_backend.subprocess, "run", side_effect=bridge), \
                redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
            return jobs.execute(args, commands, lambda c: asyncio.run(sau_cli.dispatch(c)), root=self.root)

    def test_desktop_and_four_serialized_requests(self):
        payload = self.payload()
        for mode in ("dry", "prepare", "publish"):
            args, cmds = jobs.desktop(dict(payload, mode=mode))
            self.assertEqual(args.dry_run, mode == "dry")
            self.assertTrue(all(c.ai_generated for c in cmds.values()))
            self.assertEqual(cmds["bilibili"].creation_declaration, OPTIONS["bilibili"])
        def prepared(p):
            return dict(ok=True, prepared_only=True, submitted=False,
                        fields=dict(ai_declared=True, ai_label=OPTIONS[p]))
        for _ in range(2):
            result = self.run_job(payload, prepared)
            self.assertTrue(result["complete"])
            for p, item in result["channels"].items():
                self.assertTrue(item["ai_required"] and item["ai_declared"])
                self.assertEqual(item["ai_label"], OPTIONS[p])
                self.assertEqual(item["state"], "prepared")
        self.assertEqual([p for p,_ in self.calls], list(jobs.CHANNELS))
        requests = dict(self.calls)
        for data in requests.values():
            self.assertIs(data["aiGenerated"], True)
            self.assertIs(data["prepareOnly"], True)
        for flag in ("autoOriginal", "requireOriginal", "directIfOffered"):
            self.assertFalse(requests["tencent"].get(flag))
        self.assertEqual(requests["bilibili"]["creationDeclaration"], OPTIONS["bilibili"])

    def test_missing_control_locks_existing_editor_for_both_modes(self):
        def blocked(p):
            return dict(ok=False, submitted=False, err="ai_declaration_unverified",
                        confirmation_required=True, stage="ai_declaration", detail="未找到 AI 选项",
                        fields=dict(ai_declared=False, desc=self.target["desc"]))
        for mode in ("publish", "prepare"):
            result = self.run_job(self.payload(mode), blocked)
            self.assertFalse(result["complete"])
            for item in result["channels"].values():
                self.assertEqual(item["state"], "confirmation_required")
                self.assertEqual(item["detail"], "未找到 AI 选项")
                self.assertIs(item["ai_declared"], False)
        self.assertEqual(len(self.calls), 4)
        self.assertTrue(all(not data["prepareOnly"] for _, data in self.calls))

    def test_misleading_receipts_never_override_controls(self):
        for p in jobs.CHANNELS:
            for fields in ({"desc": "内容由AI生成"}, {"ai_label": OPTIONS[p]},
                           {"ai_declared":True, "ai_label":"原创"}, {"ai_declared":1, "ai_label":OPTIONS[p]}):
                unconfirmed = dict(ok=True, prepared_only=True, submitted=False, fields=fields)
                self.assertEqual(jobs.classify(p, unconfirmed, True, ai_required=True), "confirmation_required")
                contradictory = dict(unconfirmed, clicked=True)
                self.assertEqual(jobs.classify(p, contradictory, True, ai_required=True), "uncertain")
        for key in ("original_checked", "original_terms_checked", "original_confirmed", "original_source"):
            fields = dict(ai_declared=True, ai_label=OPTIONS["tencent"])
            fields[key] = True
            response = dict(ok=True, submitted=True, object_id="mock", verified_in_list=True, fields=fields)
            self.assertEqual(jobs.classify("tencent", response, False, ai_required=True), "uncertain")

    def test_click_without_ai_readback_stays_uncertain(self):
        payload = self.payload("publish", ["douyin"])
        for _ in range(2):
            result = self.run_job(payload, lambda _:dict(ok=True, clicked=True, stage="clicked", submitted=None))
            item = result["channels"]["douyin"]
            self.assertEqual(item["state"], "uncertain")
            self.assertFalse(item["ai_declared"])
            self.assertIn("AI", item["detail"])
            self.assertFalse(result["complete"])
        self.assertEqual(len(self.calls), 1)

    def test_publish_evidence_is_platform_specific(self):
        def receipt(p):
            evidence = {
                "douyin": dict(stage="clicked", clicked=True, submitted=None),
                "tencent": dict(submitted=True, verified_in_list=True, object_id="mock"),
                "kuaishou": dict(submitted=True, published=True, submission_response=dict(status=200, result=1)),
                "bilibili": dict(submitted=True, published=True, verified_in_list=True, bvid="mock")
            }
            return dict(ok=True, fields=dict(ai_declared=True, ai_label=OPTIONS[p]), **evidence[p])
        report = self.run_job(self.payload("publish"), receipt)
        self.assertEqual((report["received"], report["clicked"], report["prepared"]), (3, 1, 0))
        self.assertEqual(report["channels"]["douyin"]["state"], "clicked")
        self.assertTrue(all(i["ai_declared"] for i in report["channels"].values()))

    def test_conflicts_rejected_before_editor(self):
        for mode in ("dry", "prepare", "publish"):
            for flag in ("autoOriginal", "requireOriginal", "directIfOffered"):
                payload = self.payload(mode, ["tencent"])
                payload["targets"]["tencent"][flag] = True
                with self.assertRaises(ValueError):
                    jobs.desktop(payload)
            with self.assertRaises(ValueError):
                jobs.desktop(dict(self.payload(mode, ["tencent"]),retryToken="stale"))
        with self.assertRaises(SystemExit), redirect_stderr(io.StringIO()):
            jobs.options(["--ai-generated","--auto-original","--",str(self.video), "已选自动原创", ""])
        with self.assertRaises(SystemExit), redirect_stderr(io.StringIO()):
            jobs.options(["--ai-generated","--creation-declaration", "内容无需标注",
                          "--",str(self.video),"错误声明", ""])
        for bad in (False, "true", 1, None):
            payload = self.payload(platforms=["douyin", "tencent"])
            payload["targets"]["douyin"]["aiGenerated"] = bad
            with self.assertRaises(ValueError):
                jobs.desktop(payload)

    def test_original_fingerprints_and_recovery(self):
        payload = self.payload("publish")
        _, ai = jobs.desktop(payload)
        for t in payload["targets"].values():
            t.pop("aiGenerated")
        payload["targets"]["bilibili"]["declaration"] = OPTIONS["bilibili"]
        _, previous = jobs.desktop(payload)
        for p, command in previous.items():
            self.assertNotIn("ai_generated", vars(command))
            old = {k: jobs.digest(v) if isinstance(v,Path) else v for k,v in vars(command).items()
                   if k not in ("session","receipt","prepare_only")}
            expected = hashlib.sha256(json.dumps(old, sort_keys=True).encode()).hexdigest()
            self.assertEqual(jobs.fingerprint(command,{}), expected)
            self.assertNotEqual(jobs.fingerprint(ai[p],{}), expected)

    def test_untrusted_summary_cannot_reopen_draft_or_fake_ai_confirmation(self):
        payload = self.payload("publish", ["douyin"])
        result = self.run_job(payload, lambda _:dict(ok=False, submitted=False, err="not_logged_in"))
        summary = self.folder / "summary.json"
        item = result["channels"]["douyin"]
        for bad in ({"clicked": True}, {"state": "received", "ai_declared": True, "ai_label": "原创"}):
            jobs.write_json(summary, dict(result, channels={"douyin": {**item, **bad}}))
            recovered = self.run_job(payload, lambda _:{})
            self.assertEqual(recovered["channels"]["douyin"]["state"], "uncertain")
            self.assertFalse(recovered["complete"])
        self.assertEqual(len(self.calls), 1)

    def test_missing_or_linked_stop_receipt_cannot_unlock_post(self):
        payload = self.payload("publish", ["tencent"])
        result = self.run_job(payload, lambda _:dict(ok=False, submitted=False, err="not_logged_in"))
        path = Path(result["channels"]["tencent"]["receipt"])
        moved = path.rename(self.root / "unrelated.json")
        for linked in (False, True):
            if linked:
                path.symlink_to(moved)
            jobs.write_json(self.folder / "summary.json", result)
            recovered = self.run_job(payload, lambda _:{})
            self.assertEqual(recovered["channels"]["tencent"]["state"], "uncertain")
        self.assertEqual(len(self.calls), 1)

    def test_non_ai_and_ai_never_repost_each_other(self):
        payload = self.payload("publish", ["douyin"])
        payload["targets"]["douyin"].pop("aiGenerated")
        self.run_job(payload, lambda _:dict(ok=True, clicked=True, stage="clicked", submitted=None))
        self.assertNotIn("aiGenerated", self.calls[0][1])
        blocked = self.run_job(self.payload("publish", ["douyin"]), lambda _:{})
        self.assertEqual(blocked["conflicts"], ["douyin"])
        self.assertEqual(len(self.calls), 1)

    def test_stale_failure_never_reopens_ambiguous_or_uploaded_draft(self):
        payload = self.payload("publish", ["douyin"])
        result = self.run_job(payload, lambda p:dict(ok=False, submitted=False, err="not_logged_in"))
        item = result["channels"]["douyin"]
        self.assertEqual(item["state"], "not_submitted")
        for extra, state in [({"fields":{"title":"已填"}}, "confirmation_required"),
                             ({"err":"composer_timeout"}, "confirmation_required"),
                             ({"clicked":True}, "uncertain"), ({"submitted":None}, "uncertain")]:
            jobs.write_json(Path(item["receipt"]), {"ok":False, "submitted":False, **extra})
            jobs.write_json(self.folder/"summary.json",result)
            recovered = self.run_job(payload, lambda p:{})
            self.assertEqual(recovered["channels"]["douyin"]["state"],state)
        self.assertEqual(len(self.calls), 1)
